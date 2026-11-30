# 学到底智慧教育平台（本地 MySQL 版）

一个可在本机完整运行的智慧教育平台：Python 标准库后端 + 原生 JS 前端 + 本地 MySQL。
后端单文件实现 REST API 并同时托管前端页面，AI 助手接入本机 Ollama 的 DeepSeek，支持联网检索与对话历史持久化。

## 功能
- 账号注册/登录（OTP 验证码）、按账号隔离的业务数据
- 课程、职位、讲师、报考、订单、收藏、订阅、学习记录、简历、视频、评论
- AI 学习助手：本地 DeepSeek（deepseek-r1:1.5b）+ 可选联网检索（Bing）+ 对话历史留存
- 管理端统计接口

## 技术栈
- 后端：Python 3（仅标准库 + PyMySQL），`http.server` 单文件实现约 50 个 REST 接口
- 前端：原生 HTML/CSS/JS 单页应用，`cloud-adapter.js` 作本地适配层
- 数据库：MySQL 8，19 张表
- AI：Ollama（本地大模型）+ Bing 网页检索（无需 API Key）

## 本地运行

### 1. 准备数据库
安装 MySQL 8，创建数据库并导入表结构：

```bash
mysql -u root -p < database/schema.sql
python backend/seed.py        # 灌入演示数据（可选）
```

### 2. 配置数据库密码（重要）
出于安全，**仓库里不含真实密码**。请通过环境变量提供 MySQL root 密码：

Windows PowerShell：
```powershell
$env:DB_PASS="你的MySQL密码"
```

Windows 命令行：
```cmd
set DB_PASS=你的MySQL密码
```

> 后端默认读取 `DB_PASS` 环境变量；未设置时使用占位值 `CHANGE_ME`，需要先按上式设置才能连上数据库。

### 3. 安装依赖
```bash
pip install -r requirements.txt
```

### 4. 启动
双击 `启动平台.bat`，或命令行：

```bash
python backend/app.py
```

浏览器打开 http://127.0.0.1:8000

### 5. AI 助手（可选）
安装 Ollama 并拉取模型：
```bash
ollama pull deepseek-r1:1.5b
```
保持 Ollama 运行。AI 助手页面勾选"联网搜索"即可先检索再回答；对话记录自动存入 `ai_conversations` / `ai_messages` 表。

可通过环境变量调整：
- `OLLAMA_MODEL`：模型名（默认 deepseek-r1:1.5b）
- `OLLAMA_HOST`：Ollama 地址（默认 http://127.0.0.1:11434）

## 演示账号
`demo` / `student` / `admin`，密码 `demo123`（运行 `backend/seed.py` 后生成）

## 目录结构
- `backend/app.py` — 后端全部逻辑（路由、数据库、AI、静态托管）
- `backend/seed.py` — 演示数据
- `database/schema.sql` — 19 张表结构
- `_site_src/` — 前端源码（index.html / style.css / script.js / cloud-adapter.js）
- `xuedaodao-site/` — 发布页（由 `_inline_build.js` 从 `_site_src` 内联生成）
- `docs/` — 需求分析、系统架构、接口文档、部署说明

## 说明
- 本项目为本地运行版本，所有业务数据存于本机 MySQL，不依赖任何云服务。
- `xuedaodao-site/index.html` 为构建产物，可用 `node _inline_build.js _site_src xuedaodao-site` 重新生成。
