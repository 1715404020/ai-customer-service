# AI 智能客服系统

[![CI](https://github.com/1715404020/ai-customer-service/actions/workflows/ci.yml/badge.svg)](https://github.com/1715404020/ai-customer-service/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-18%20%7C%2020%20%7C%2022-brightgreen)](https://nodejs.org)

> 基于大模型的智能客服系统，零依赖、开箱即用。支持知识库问答、多轮对话、自动转人工、嵌入式聊天组件、Web 管理面板。

**在线演示**：<http://172.197.248.131/>（首页）· <http://172.197.248.131/chat>（在线体验，预置电商 FAQ 可直接试问）

## 界面预览

| 产品官网与套餐 | 在线聊天与知识引用 | 管理后台：知识库与批量导入导出 |
|---|---|---|
| ![产品首页](screenshot-landing.png) | ![在线聊天：知识库检索引用与回答](screenshot-chat.png) | ![管理后台：知识库与批量导入导出](screenshot-kb.png) |

详细体验动线与功能说明见 [DEMO.md](./DEMO.md)。

## 它能做什么

**核心场景：** 电商卖家、中小企业的客服场景。用户咨询产品信息、售后政策、物流问题，系统自动用大模型回复，省掉人工客服的重复劳动。

**核心功能：**

| 模块 | 功能 | 说明 |
|------|------|------|
| 知识库 | 问答知识管理 | 录入产品信息、FAQ、售后政策；支持 CSV / JSON 批量导入导出（先全量校验再原子写入，带 UTF-8 BOM） |
| 对话引擎 | 多轮对话 | 结合上下文和知识库，大模型生成自然、准确的回复 |
| 自动转人工 | 关键词触发 | 检测到"投诉/退款/律师"等关键词自动转人工，不丢单、不激化矛盾 |
| 嵌入式组件 | 网页聊天框 | 一行 iframe 嵌入买家网站，访客直接对话 |
| 管理面板 | 全功能后台 | 知识库/话术/会话/统计/设置，可视化操作 |
| 数据统计 | 运营概览 | 会话量、转人工率、热门问题，辅助运营决策 |

## 为什么好卖（卖点）

1. **解决真实痛点**：每个电商/中小企业都有客服，人工客服成本高、夜间无人值守、回复不统一。本系统直接降本。
2. **免部署 SaaS 模式**：我们帮买家部署、维护、更新，买家只管用。买的是服务，不是代码。
3. **开箱即用**：零依赖，Node.js 18+ 即可运行，不需要数据库、不需要 Docker。
4. **可嵌入**：聊天组件直接嵌到买家现有网站，不用改网站架构。
5. **数据自控**：知识库、对话记录全部本地存储，买家可随时查看导出。

## 快速开始

### 环境要求

- Node.js 18 及以上（[下载](https://nodejs.org/)）
- 一个免费大模型 API Key（推荐 [硅基流动 SiliconFlow](https://cloud.siliconflow.cn)，注册即送免费额度，`Qwen/Qwen3-8B` 等模型完全免费、国内直连）

### 三步启动

```bash
# 1. 安装
# 无需 npm install，零依赖，直接运行

# 2. 配置
cp .env.example .env
# 编辑 .env，填入你的 SILICONFLOW_KEY（硅基流动免费 Key）

# 3. 启动
node server.js
```

或使用一键启动脚本：
- Windows：双击 `一键启动.bat`
- Linux/macOS：`bash 一键启动.sh`

### 访问地址

| 功能 | 地址 |
|------|------|
| 管理面板 | http://127.0.0.1:8790/panel |
| 聊天组件（预览） | http://127.0.0.1:8790/chat |
| 对话接口 | POST http://127.0.0.1:8790/api/chat |
| 健康检查 | http://127.0.0.1:8790/health |
| 租户管理 | http://127.0.0.1:8790/panel → 租户管理（管理员） |

### 登录管理后台

首次访问 `/panel` 会弹出登录框。未配置环境变量时默认账号 **admin / admin123**（仅首次启动生效），登录后请在右上角「改密」立即修改。

如需自定义初始管理员，在 `.env` 中设置（仅首次启动生效）：

```bash
ACS_ADMIN_USER=admin
ACS_ADMIN_PASS=你的强密码
```

登录后令牌有效期 24 小时，过期需重新登录。

## 知识检索与批量导入导出

### 中文检索

内置中文二元词组（Bigram）+ 英文词元混合分词与标题 / 标签 / 正文分级加权排序，自动剥离“请问、怎么”等疑问虚词；即使没有向量数据库，也能从中文长句正文中准确召回“退货 / 换货 / 运费”等语义相关条目。

### 批量导入导出接口（需登录，按租户隔离）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/knowledge/export?format=csv` | 导出 CSV（带 UTF-8 BOM，Excel 直接打开不乱码）；`format=json` 导出 JSON 数组 |
| POST | `/api/knowledge/import` | 请求体支持 `{ "items": [...] }` 或 `{ "format": "csv"\|"json", "data": "..." }`；单次最多 500 条 |

导入先对全部条目做字段、长度与格式校验，任一条不合法整批返回 `400` 且不写入任何数据；全部通过后才一次性原子写盘。CSV 表头兼容 `title,content,category,tags` 与中文表头 `标题,内容,分类,标签`。

### 多租户模式（SaaS 卖多买家）

系统内置多租户隔离，每个买家一个独立租户，数据完全隔离：

- **超级管理员**（admin）：在「租户管理」页新建租户、切换查看任意租户数据、重置租户密码、删除租户
- **租户账号**：登录后只能看到和管理自己租户的知识库、话术、会话、设置，无法越权访问其他租户
- **聊天组件绑定租户**：通过 `?t=<租户Key>` 参数指定租户，不同买家的聊天窗口数据互不干扰

**默认租户：** 首次启动自动创建默认租户（账号 `tenant / tenant123`），旧数据自动迁移进去，不丢数据。

**为买家创建租户：** 管理员登录 → 「租户管理」→ 「新建租户」→ 填写名称和登录用户名 → 系统生成租户 Key 和初始密码。将租户 Key 给买家用于嵌入聊天组件：

```html
<iframe src="http://你的域名/chat?api=http://你的域名&t=t_买家的租户Key" ...></iframe>
```

**配额与限流（保护共享 LLM 额度）：** 每个租户按套餐限制月度会话量与每分钟消息数，防止单个买家耗尽免费模型额度影响其他租户：

| 套餐 | 月会话上限 | 每分钟消息上限 |
|------|-----------|---------------|
| 免费版 | 100 | 30 |
| 专业版 | 5000 | 120 |
| 团队版 | 不限 | 600 |

超限返回 429 并提示升级。管理员可在「租户管理」中为每个租户改套餐，用量（月会话数/消息数）实时可见。

**租户自定义凭据：** 在 `.env` 中设置默认租户的初始账号（仅首次启动生效）：

```bash
ACS_TENANT_USER=tenant
ACS_TENANT_PASS=你的强密码
```

## 使用流程

### 1. 配置大模型

打开管理面板 → **设置** → 填入 API Base URL、API Key 环境变量名、模型名称，保存。

### 2. 录入知识库

**知识库** → 点击"新增知识" → 填写标题、内容、分类、标签。

例如：
- 标题：退款政策
- 内容：商品签收后7天内可申请退款，退款将原路返回支付账户
- 分类：售后
- 标签：退款,售后,政策

### 3. 配置话术（可选）

**话术库** → 管理欢迎语、营销话术、常用回复模板。

### 4. 配置转人工

**设置** → 开启自动转人工，设置关键词（人工、投诉、退款、律师等）。

### 5. 嵌入网站

将聊天组件嵌入买家网站：

```html
<iframe src="http://你的域名/chat?api=http://你的域名" 
        width="380" height="560" 
        style="border:none;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.15)" 
        frameborder="0"></iframe>
```

或通过 JS 动态注入浮动按钮。

### 6. 查看数据

**概览** → 查看会话量、转人工率、热门问题。
**对话记录** → 查看每条会话的完整对话，监控服务质量。

## 对话接口

### 发送消息

```
POST /api/chat
Content-Type: application/json

{
  "message": "你们的发货时间是多久？",
  "customerName": "访客A",
  "channel": "web"
}
```

**响应：**
```json
{
  "conversationId": "conv_123_abc",
  "reply": "订单确认后24小时内发货...",
  "transferred": false,
  "knowledge": [{"id": "kb_1", "title": "发货时间"}],
  "error": null
}
```

**参数说明：**
- `message`：用户消息（必填）
- `conversationId`：会话ID（多轮对话时传入，首次对话不传）
- `customerName`：访客昵称（可选）
- `channel`：渠道标识 web/wechat 等（可选）

**响应字段：**
- `conversationId`：会话ID，后续对话需传入
- `reply`：客服回复内容
- `transferred`：是否已触发转人工
- `knowledge`：本次回复参考的知识条目
- `error`：错误信息（无错误时为 null）

### 获取会话详情

```
GET /api/chat/{conversationId}
```

返回会话完整消息历史。

## 管理 API

| 接口 | 方法 | 说明 |
|------|------|------|
| `/api/knowledge` | GET/POST | 知识库列表/新增 |
| `/api/knowledge/{id}` | PUT/DELETE | 更新/删除知识 |
| `/api/scripts` | GET/POST | 话术列表/新增 |
| `/api/scripts/{id}` | PUT/DELETE | 更新/删除话术 |
| `/api/conversations` | GET | 会话列表（摘要） |
| `/api/chat/{id}` | GET | 会话详情（含消息） |
| `/api/stats` | GET | 统计数据 |
| `/api/settings` | GET/PUT | 读取/更新设置 |
| `/api/info` | GET | 系统信息 |
| `/api/auth/login` | POST | 管理员登录（公开） |
| `/api/auth/logout` | POST | 登出 |
| `/api/auth/password` | POST | 修改密码 |
| `/api/welcome` | GET | 欢迎语（公开，供聊天组件） |

## 项目结构

```
ai-customer-service/
ai-customer-service/
├── server.js              # 主服务（HTTP 路由、对话接口、管理 API）
├── engine.js              # 对话引擎（知识检索、系统提示、转人工检测）
├── knowledge-io.js        # 知识库 CSV/JSON 导入解析与原子导出
├── llm.js                 # LLM 客户端（OpenAI 兼容接口，默认硅基流动）
├── store.js               # 数据持久化（多租户 JSON 原子写存储）
├── auth.js                # 管理员与租户登录鉴权（scrypt）
├── login-limit.js         # 登录失败频率限制
├── request-body.js        # 请求体大小限制与 JSON 解析
├── backup.js              # 定时原子快照备份与过期清理
├── seed-faq.js            # 预置电商 FAQ 种子脚本（幂等）
├── demo-knowledge.js      # 初始演示知识数据
├── package.json
├── config.example.json    # 配置模板
├── .env.example           # 环境变量模板
├── 一键启动.bat / .sh     # Windows / Linux / macOS 一键启动
├── DEMO.md / DEPLOYMENT.md / TROUBLESHOOTING.md  # 演示 / 部署 / 排障文档
├── public/
│   ├── index.html         # 管理面板（知识库/话术/会话/统计/设置/租户）
│   ├── chat.html          # 嵌入式聊天组件（支持全屏工作台与 iframe）
│   └── landing.html       # 产品官网首页（线上 `/` 路由）
├── test/
│   ├── smoke-test.js      # HTTP 接口冒烟测试（137 项断言）
│   └── *.test.js          # Node 内置 test runner 单元测试（7 个文件，42 项单测）
├── sales/                 # 销售话术（SALES-SCRIPT.md）与案例（USE-CASES.md）
└── data/                  # 运行时数据（自动生成，已加入 .gitignore）
```

## 技术特点

- **零依赖**：仅使用 Node.js 内置模块，无需 `npm install`
- **零配置数据库**：数据以 JSON 文件存储，开箱即用
- **跨平台**：Windows / Linux / macOS 均可运行
- **可嵌入**：聊天组件是纯 HTML+JS，可嵌入任何网站
- **可扩展**：对话引擎与渠道解耦，可扩展微信、APP 等渠道
- **自动备份**：内置定时备份（默认每 24 小时），快照全部租户数据，自动清理过期备份，无需外部 cron

## 测试

```bash
npm test          # 运行全部测试：42 项单元测试 + 137 项接口断言
```

- 单元测试（Node 内置 test runner，7 个测试文件）：认证安全、请求体限制、LLM 超时与断流治理、登录限流、备份可靠性、存储原子写、中文检索与知识库导入导出。
- 接口冒烟测试（`node test/smoke-test.js`，137 项断言）：健康检查、知识库 CRUD、批量导入导出（CSV/JSON/原子校验）、话术 CRUD、设置、统计、对话接口、多轮对话、自动转人工、多租户隔离与配额、会话列表、面板路由。

GitHub Actions CI 在 Node.js 18 / 20 / 22 三个版本上自动运行全量测试。

## 许可证

MIT License，详见 [LICENSE](LICENSE)。
