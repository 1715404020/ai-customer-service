@echo off
chcp 65001 >nul
title AI 智能客服系统

cd /d "%~dp0"

echo ============================================
echo   AI 智能客服系统 - 启动
echo ============================================
echo.

REM 检查 Node.js
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [错误] 未检测到 Node.js，请先安装 Node.js 18+
    echo 下载地址：https://nodejs.org/
    pause
    exit /b 1
)

REM 检查 .env 文件
if not exist ".env" (
    echo [提示] 未找到 .env 文件，正在从模板复制...
    copy .env.example .env >nul
    echo [警告] 请编辑 .env 文件，填入您的 API Key 后重新启动
    pause
    exit /b 1
)

REM 加载环境变量
for /f "usebackq tokens=*" %%i in (".env") do (
    set "%%i"
)

echo 正在启动服务...
echo.
echo   管理面板: http://127.0.0.1:8790/panel
echo   聊天组件: http://127.0.0.1:8790/chat
echo.
echo 按 Ctrl+C 可停止服务
echo ============================================
echo.

node server.js

pause
