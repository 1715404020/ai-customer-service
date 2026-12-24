# AI 智能客服系统 - 部署指南

> 本文档面向**部署方（我们）**。买家无需阅读此文档——我们负责部署，买家只管用。

## 一、部署模式

### 模式 A：SaaS 多租户（推荐）

一个服务器承载多个买家，通过子域名或端口隔离。买家无感知，统一使用我们提供的访问地址。

**架构：**
```
[买家网站] --iframe--> [聊天组件 /chat] --API--> [客服服务 :8790]
                                     |
                              [数据目录 data/]
```

**部署步骤：**

1. **准备服务器**
   - 最低配置：2核 CPU，4GB 内存，40GB 硬盘
   - 操作系统：Linux（Ubuntu 22.04+ 推荐）/ Windows Server
   - 网络：公网 IP 或反向代理

2. **安装 Node.js**
   ```bash
   # Ubuntu
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt-get install -y nodejs

   # 验证
   node --version   # 需要 18+
   ```

3. **上传代码**
   ```bash
   rsync -avz ai-customer-service/ /opt/acs/
   cd /opt/acs
   ```

4. **配置环境变量**
   ```bash
   cp .env.example .env
   # 编辑 .env，填入真实的 SILICONFLOW_KEY（硅基流动免费 Key）
   ```

5. **配置反向代理（Nginx）**
   ```nginx
   server {
       listen 80;
       server_name kefu.yourdomain.com;

       location / {
           proxy_pass http://127.0.0.1:8790;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_read_timeout 120s;
       }
   }
   ```

6. **启动服务（前台测试）**
   ```bash
   node server.js
   ```

7. **配置开机自启（systemd）**
   ```bash
   sudo tee /etc/systemd/system/acs.service <<'EOF'
   [Unit]
   Description=AI Customer Service
   After=network.target

   [Service]
   Type=simple
   User=www-data
   WorkingDirectory=/opt/acs
   ExecStart=/usr/bin/node server.js
   Restart=always
   RestartSec=5
   StandardOutput=append:/var/log/acs.log
   StandardError=append:/var/log/acs.log

   [Install]
   WantedBy=multi-user.target
   EOF

   sudo systemctl daemon-reload
   sudo systemctl enable acs
   sudo systemctl start acs
   ```

8. **验证**
   ```bash
   curl http://127.0.0.1:8790/health
   # 应返回 {"status":"ok",...}
   ```

### 模式 B：源码部署（买家自部署）

面向需要数据自控的买家，提供源码 + 部署协助。

1. 将 `ai-customer-service` 整个目录发送给买家
2. 买家按上述步骤 1-6 操作
3. 提供 30 天部署协助（远程协助或文档指导）

### 模式 C：私有化部署（内网）

面向数据合规要求严格的行业。

1. 在买家内网服务器部署，完全离线运行
2. 需要 LLM API 时，可配置买家自己的大模型 API（需内网可达或代理）
3. 定制开发按需求另议

## 二、数据持久化

所有数据存储在 `data/` 目录，以 JSON 文件形式保存：

| 文件 | 内容 | 说明 |
|------|------|------|
| `knowledge.json` | 知识库 | 问答知识、产品信息 |
| `scripts.json` | 话术库 | 欢迎语、营销话术 |
| `conversations.json` | 会话记录 | 所有对话历史 |
| `settings.json` | 系统设置 | LLM 配置、转人工规则等 |

**备份策略：**
- 建议每日定时备份 `data/` 目录
- 会话记录最多保留 2000 条，自动轮转

## 三、数据备份

系统内置定时备份，无需外部 cron，开箱即用。

### 备份机制

- **自动备份**：服务启动后每 24 小时自动快照 `data/` 目录（含全部租户数据、租户注册表、管理员凭据）到 `data/backups/<时间戳>/`
- **启动基线**：首次启动或距上次备份超时，立即执行一次基线备份
- **过期清理**：自动删除超过保留期的备份（默认 7 天）
- **手动备份**：管理员可在管理面板 → 设置 → 数据备份 → 「立即备份」手动触发

### 备份配置（.env）

```bash
# 备份间隔（小时，默认 24）
# ACS_BACKUP_INTERVAL_HOURS=24

# 备份保留天数（默认 7，0 表示不清理）
# ACS_BACKUP_RETENTION_DAYS=7

# 备份目录（默认 data/backups）
# ACS_BACKUP_DIR=
```

### 恢复数据

1. 停止服务
2. 将备份目录中的文件复制回 `data/`（覆盖现有文件）
3. 重新启动服务

> 建议将 `data/backups/` 纳入整体磁盘备份策略，实现异地容灾。

## 四、安全配置

1. **API Key 保护**
   - API Key 通过环境变量传入，不写入代码或配置文件
   - 不要将真实 Key 提交到代码仓库

2. **访问控制**
   - 管理面板 `/panel` 建议加反向代理鉴权（如 Basic Auth）
   - 对话接口 `/api/chat` 可按需限制来源域名（CORS）

3. **数据隔离（多租户，已内置）**
   - 系统已内置多租户隔离：每个租户独立数据目录（`data/tenants/<租户ID>/`），知识库/话术/会话/设置完全隔离
   - 租户账号只能访问自己的数据，管理员可在面板「租户管理」中切换查看
   - 聊天组件通过 `?t=<租户Key>` 绑定租户，实现多买家数据隔离

4. **HTTPS**
   - 生产环境必须使用 HTTPS（通过 Nginx/Caddy 反向代理 + Let's Encrypt）

## 五、性能与扩展

| 指标 | 默认值 | 说明 |
|------|--------|------|
| 并发对话 | 约 50 | 2核4G 单机，单次 LLM 请求约 2-5 秒 |
| 数据存储 | 2000 会话 | 可配置轮转，避免无限增长 |
| 请求体上限 | 10MB | 防止超大请求攻击 |

**扩展建议：**
- 并发量增大时，可多实例 + 负载均衡
- 会话量极大时，可将 conversations 存储迁移到 SQLite/MySQL
- LLM 延迟高时，可切换到更快的模型或本地部署模型

## 六、更新升级

1. **代码更新**
   ```bash
   cd /opt/acs
   # 备份旧代码
   cp -r . /opt/acs-backup-$(date +%Y%m%d)
   # 上传新代码
   rsync -avz --exclude=data --exclude=node_modules new-code/ /opt/acs/
   # 重启服务
   sudo systemctl restart acs
   ```

2. **数据兼容性**
   - `data/` 目录结构保持兼容，更新代码不影响现有数据
   - 新增字段采用可选默认值，向后兼容

## 七、一键启动脚本使用说明

- **Windows**：双击 `一键启动.bat`，自动检测 Node.js、加载 `.env`、启动服务
- **Linux/macOS**：`chmod +x 一键启动.sh && ./一键启动.sh`

脚本仅用于快速体验和测试，生产环境推荐使用 systemd 管理。
