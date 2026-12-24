#!/usr/bin/env bash
# ============================================================
# AI 智能客服系统 - Mode A (SaaS 多租户) 一键部署脚本
# 适用：Ubuntu 22.04+ / Debian 12+，root 或 sudo 用户
# 用法：
#   1. 把整个 ai-customer-service 目录上传到服务器 /opt/acs
#      (scp -r ai-customer-service root@SERVER_IP:/opt/acs)
#   2. cd /opt/acs && sudo bash deploy-mode-a.sh kefu.yourdomain.com
#   3. 脚本会自动生成强密码并打印一次（请立即保存！）
# 之后：sudo certbot --nginx -d kefu.yourdomain.com 完成 HTTPS
# ============================================================
set -euo pipefail

DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then
  echo "用法: sudo bash deploy-mode-a.sh <域名，如 kefu.example.com>"
  exit 1
fi

echo "==> [1/7] 系统更新与依赖"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl nginx ufw

echo "==> [2/7] 安装 Node.js 20"
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 18 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  apt-get install -y nodejs
fi
node -v

echo "==> [3/7] 配置 .env（自动生成强密码，请记下输出）"
if [ ! -f .env ]; then
  ADMIN_PASS=$(openssl rand -base64 18)
  TENANT_PASS=$(openssl rand -base64 18)
  cat > .env <<EOF
SILICONFLOW_KEY=sk-your-key-here   # TODO: 部署后填入硅基流动 API Key
ACS_HOST=0.0.0.0
ACS_PORT=8790
ACS_ADMIN_USER=admin
ACS_ADMIN_PASS=${ADMIN_PASS}
ACS_TENANT_USER=tenant
ACS_TENANT_PASS=${TENANT_PASS}
ACS_BACKUP_INTERVAL_HOURS=24
ACS_BACKUP_RETENTION_DAYS=7
EOF
  echo "------------------------------------------------------------"
  echo "管理员账号: admin / ${ADMIN_PASS}"
  echo "租户账号  : tenant / ${TENANT_PASS}"
  echo "（以上密码仅显示这一次，请立即保存到安全位置）"
  echo "------------------------------------------------------------"
else
  echo ".env 已存在，跳过生成（如需重置请先删除 .env）"
fi
chmod 600 .env

echo "==> [4/7] 前台试运行"
node server.js &
SERVER_PID=$!
sleep 3
if curl -sf http://127.0.0.1:8790/health >/dev/null; then
  echo "服务健康检查通过"
else
  echo "健康检查失败，查看日志：$PWD/acs-test.log"; kill $SERVER_PID || true; exit 1
fi
kill $SERVER_PID || true

echo "==> [5/7] 配置 systemd 开机自启"
tee /etc/systemd/system/acs.service >/dev/null <<EOF
[Unit]
Description=AI Customer Service (SaaS multi-tenant)
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/acs
EnvironmentFile=/opt/acs/.env
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5
StandardOutput=append:/var/log/acs.log
StandardError=append:/var/log/acs.log

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable acs
systemctl restart acs
sleep 2
systemctl is-active acs

echo "==> [6/7] 配置 Nginx 反向代理"
tee /etc/nginx/sites-available/acs >/dev/null <<EOF
server {
    listen 80;
    server_name ${DOMAIN};

    location / {
        proxy_pass http://127.0.0.1:8790;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
}
EOF
ln -sf /etc/nginx/sites-available/acs /etc/nginx/sites-enabled/acs
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx

echo "==> [7/7] 防火墙放行"
ufw allow OpenSSH >/dev/null 2>&1 || true
ufw allow 'Nginx Full' >/dev/null 2>&1 || true
ufw --force enable >/dev/null 2>&1 || true

echo ""
echo "============================================================"
echo "✅ 部署完成！"
echo "   管理后台: http://${DOMAIN}/panel   (admin)"
echo "   聊天组件: http://${DOMAIN}/chat"
echo "   健康检查: curl http://${DOMAIN}/health"
echo ""
echo "⚠️  还差两步："
echo "   1. 编辑 /opt/acs/.env 填入 SILICONFLOW_KEY（硅基流动免费 Key）"
echo "      然后 sudo systemctl restart acs"
echo "   2. HTTPS：sudo apt install -y certbot python3-certbot-nginx"
echo "      sudo certbot --nginx -d ${DOMAIN} -d www.${DOMAIN}"
echo "============================================================"
