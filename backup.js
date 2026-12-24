'use strict';

/**
 * 数据备份模块（零依赖）
 * 将 data/ 目录完整快照到 data/backups/<时间戳>/，支持定时调度与过期清理
 *
 * 备份内容：admin.json、tenants.json、tenants/（全部租户数据）
 * 排除：backups/ 目录自身、*.tmp 临时文件
 */

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const store = require('./store');

const DATA_DIR = store.DATA_DIR;
const BACKUP_DIR = process.env.ACS_BACKUP_DIR || path.join(DATA_DIR, 'backups');
const INTERVAL_HOURS = parseInt(process.env.ACS_BACKUP_INTERVAL_HOURS || '24', 10);
const RETENTION_DAYS = parseInt(process.env.ACS_BACKUP_RETENTION_DAYS || '7', 10);

let schedulerTimer = null;

/**
 * 创建一次备份
 * @returns {{ ok: boolean, path?: string, error?: string, backups?: Array }}
 */
function createBackup() {
  let pending;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      return { ok: false, error: '数据目录不存在' };
    }
    const stamp = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `backup_${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}_${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}_${randomUUID()}`;
    const dest = path.join(BACKUP_DIR, name);
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    pending = fs.mkdtempSync(path.join(BACKUP_DIR, '.pending-'));

    // 逐项复制数据目录内容（排除 backups 自身与临时文件）
    // 不用 cpSync(DATA_DIR, dest) 整体复制，因为 dest 在 DATA_DIR 内部会触发「不能复制到自身的子目录」
    for (const entry of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
      if (entry.name === 'backups') continue;
      if (entry.name.endsWith('.tmp')) continue;
      const srcPath = path.join(DATA_DIR, entry.name);
      const dstPath = path.join(pending, entry.name);
      fs.cpSync(srcPath, dstPath, {
        recursive: true,
        filter: source => {
          const relative = path.relative(path.resolve(BACKUP_DIR), path.resolve(source));
          const inBackupDir = relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
          return !inBackupDir && !path.basename(source).endsWith('.tmp');
        },
      });
    }

    // 只有完整复制成功后才发布，唯一名称不覆盖既有快照。
    fs.renameSync(pending, dest);
    pending = null;

    // 清理过期备份
    cleanupOldBackups();

    return { ok: true, path: dest, backups: listBackups() };
  } catch (err) {
    if (pending) {
      try { fs.rmSync(pending, { recursive: true, force: true }); } catch { /* 残留pending不会被列为成功备份 */ }
    }
    return { ok: false, error: err.message };
  }
}

/**
 * 列出所有备份（按时间倒序）
 * @returns {Array<{name: string, path: string, size: number, mtime: number}>}
 */
function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  const entries = fs.readdirSync(BACKUP_DIR, { withFileTypes: true });
  const backups = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('backup_')) continue;
    const full = path.join(BACKUP_DIR, entry.name);
    try {
      const stat = fs.statSync(full);
      backups.push({
        name: entry.name,
        path: full,
        size: stat.size,
        mtime: stat.mtimeMs,
      });
    } catch {
      // 忽略读取失败的目录
    }
  }
  backups.sort((a, b) => b.mtime - a.mtime);
  return backups;
}

/**
 * 清理超过保留期的备份
 */
function cleanupOldBackups() {
  if (RETENTION_DAYS <= 0) return;
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  for (const b of listBackups()) {
    if (b.mtime < cutoff) {
      try {
        fs.rmSync(b.path, { recursive: true, force: true });
      } catch {
        // 忽略清理失败
      }
    }
  }
}

/**
 * 获取备份状态
 */
function getBackupStatus() {
  const backups = listBackups();
  const last = backups[0] || null;
  return {
    backupDir: BACKUP_DIR,
    intervalHours: INTERVAL_HOURS,
    retentionDays: RETENTION_DAYS,
    lastBackup: last ? {
      name: last.name,
      time: last.mtime,
      size: last.size,
    } : null,
    backupCount: backups.length,
  };
}

/**
 * 启动定时备份调度器
 * 每 10 分钟检查一次，距上次备份超过间隔则执行
 */
function startScheduler() {
  if (schedulerTimer) return;
  const intervalMs = Math.max(1, INTERVAL_HOURS) * 3600 * 1000;
  schedulerTimer = setInterval(() => {
    try {
      const status = getBackupStatus();
      if (!status.lastBackup || Date.now() - status.lastBackup.time > intervalMs) {
        const result = createBackup();
        if (result.ok) {
          console.log(`[备份] 自动备份完成：${result.path}`);
        } else {
          console.error('[备份] 自动备份失败：', result.error);
        }
      }
    } catch (err) {
      console.error('[备份] 定时备份异常：', err.message);
    }
  }, 10 * 60 * 1000);

  // 启动时若尚无备份或距上次备份超时，立即执行一次基线备份
  const status = getBackupStatus();
  if (!status.lastBackup || Date.now() - status.lastBackup.time > intervalMs) {
    setTimeout(() => {
      const result = createBackup();
      if (result.ok) {
        console.log(`[备份] 启动基线备份完成：${result.path}`);
      } else {
        console.error('[备份] 启动基线备份失败：', result.error);
      }
    }, 2000);
  }

  console.log(`[备份] 定时备份已启用：每 ${INTERVAL_HOURS} 小时，保留 ${RETENTION_DAYS} 天，目录 ${BACKUP_DIR}`);
}

function stopScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

module.exports = {
  createBackup,
  listBackups,
  cleanupOldBackups,
  getBackupStatus,
  startScheduler,
  stopScheduler,
  BACKUP_DIR,
};
