#!/bin/bash
# AI 智能客服系统 - Linux/macOS 一键启动

cd "$(dirname "$0")"

echo "============================================"
echo "  AI 智能客服系统 - 启动"
echo "============================================"
echo

# 检查 Node.js
if ! command -v node &> /dev/null; then
    echo "[错误] 未检测到 Node.js，请先安装 Node.js 18+"
    echo "下载地址：https://nodejs.org/"
    exit 1
fi

# 检查 .env 文件
if [ ! -f ".env" ]; then
    echo "[提示] 未找到 .env 文件，正在从模板复制..."
    cp .env.example .env
    echo "[警告] 请编辑 .env 文件，填入您的 API Key 后重新启动"
    exit 1
fi

# 加载环境变量
export $(grep -v '^#' .env | xargs)

echo "正在启动服务..."
echo
echo "  管理面板: http://127.0.0.1:8790/panel"
echo "  聊天组件: http://127.0.0.1:8790/chat"
echo
echo "按 Ctrl+C 可停止服务"
echo "============================================"
echo

node server.js
