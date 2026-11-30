# 学到底智慧教育平台 · 本地 MySQL 版

> 本项目原为「纯前端 + 云端 BaaS（WorkBuddy Cloud）」架构。本版本已完成**数据库对接**：将云端账号库、用户资料及全部业务数据迁移到**你本机的 MySQL**，并配套开发了后端业务接口服务。所有数据真实落在本机，不再依赖任何云端服务。

---

## 一、目录结构

```
学到底智慧教育平台/
├─ xuedaodao-site/
│   └─ index.html              ← 最终单文件页面（已内联本地适配器，直接由后端托管）
├─ _site_src/                  ← 前端源码（可修改后重新构建）
│   ├─ index.html / style.css / script.js
│   ├─ cloud-adapter.js        ← 本地后端适配器（替换原云端 SDK）
│   └─ (原 cloud-sdk.js 保留作参考)
├─ backend/
│   ├─ app.py                  ← 业务接口服务（Python 标准库，零框架依赖）
│   ├─ seed.py                 ← 演示数据灌入脚本
│   ├─ extract_data.js         ← 从前端提取演示数据
│   ├─ extracted_data.json     ← 提取出的完整数据
│   ├─ vendor/pymysql/         ← 内置 MySQL 驱动（无需 pip install）
│   └─ data/                   ← 运行时目录
├─ database/
│   ├─ schema.sql              ← 建库建表脚本（19 张表）
│   └─ reset_db.bat            ← 一键重建数据库
├─ docs/
│   ├─ 系统架构设计.md
│   ├─ 业务接口文档.md
│   └─ 本地MySQL版-部署与运行说明.md（本文件）
├─ _inline_build.js            ← 单文件构建脚本
├─ 启动平台.bat                ← 一键启动（启动后端+打开浏览器）
└─ 项目二.docx / 设计稿.pdf
```

---

## 二、运行环境

| 组件 | 版本 | 说明 |
|---|---|---|
| 本机 MySQL | 8.0.46 | 服务名 MySQL80，库 `xuedaodao_edu` |
| Python | 3.13.x | 后端基于标准库，无需安装 Web 框架 |
| PyMySQL | 1.2.4 | 已内置于 `backend/vendor`，无需联网安装 |
| 浏览器 | 现代浏览器 | 需支持 Web Crypto（HTTPS 或 localhost） |

数据库账号：`root` / 密码见 `backend/app.py` 的 `DB_PASS` 环境变量（默认 `CHANGE_ME`，可用环境变量覆盖，避免硬编码）。

---

## 三、一键运行

1. 双击 **`启动平台.bat`**（会自动启动后端并打开浏览器）。
2. 浏览器访问：**http://127.0.0.1:8000**
3. 演示账号（密码统一为 **`demo123`**）：
   - `demo`（王小明，含完整个人数据）
   - `student`（学员）
   - `admin`（管理员）

> 页面上的「本地数据库同步」用邮箱验证码完成会话连接；本地无邮件服务，验证码会**直接显示在提示中**，输入即可完成连接，资料随后真实写入 MySQL。

手动启动（可选）：
```bat
cd backend
python app.py
```

---

## 四、数据库重建

若要恢复到初始演示数据：

```bat
database\reset_db.bat
```

该脚本会：删库重建 → 建表 → 灌入演示数据（等价于 schema.sql + seed.py）。

---

## 五、验证数据已落库

```sql
USE xuedaodao_edu;
SHOW TABLES;                     -- 应看到 19 张表
SELECT COUNT(*) FROM courses;    -- 9
SELECT COUNT(*) FROM jobs;       -- 4
SELECT COUNT(*) FROM user_accounts; -- 3
SELECT * FROM audit_logs;        -- 操作审计
```

在页面上收藏课程、保存资料、取消订单后再查对应表，可看到数据真实变化。

---

## 六、从云端迁移了什么

| 原云端能力 | 迁移后实现 |
|---|---|
| 云端账号库 + PBKDF2 哈希 | 本地 `user_accounts` 表 + 相同 PBKDF2 算法（哈希值兼容） |
| `cloud.database.rpc` 账号函数 | `/api/account/*` 六个接口 |
| `cloud.auth` 邮箱 OTP 会话 | `/api/auth/*` + 本地 `email_otp` 表（验证码页内显示） |
| `user_profiles` 资料表 | 本地 `user_profiles` 表 + `/api/profile` |
| 课程/职位/订单/投递等静态数据 | 本地 9 张业务表 + `/api/bootstrap` 与 CRUD 接口 |
| 云端 AI / 通知 / 审计 | 本地 `ai_*` / `notifications` / `audit_logs` 表 + 接口 |

前端业务代码（`script.js` 的渲染与交互）基本未改动，仅通过 `cloud-adapter.js` 把云端 SDK 调用透明替换为本地 REST API，并新增启动时从数据库拉取数据。

---

## 七、四类业务记录（全部真实存入本地 MySQL）

所有数据按当前登录用户隔离，刷新页面后从数据库自动恢复。

| 功能 | 前端入口 | 数据库表 | 说明 |
|---|---|---|---|
| **订阅课程** | 课程详情页「订阅课程」按钮；个人中心「我的订阅」 | `course_subscriptions` | 用户订阅过的每门课程，记录课程ID、名称、订阅时间 |
| **简历投递** | 个人中心「简历投递」→ 新增 / 查看 / 删除 | `resume_applications` | 每次投递的目标职位、姓名、联系方式、简历正文、状态 |
| **上传视频** | 个人中心「我的视频」→ 上传 | `video_uploads` | **视频文件以 LONGBLOB 二进制直接存入数据库**，可在线播放/下载 |
| **后台登记课程** | 管理后台 → 课程管理 → 「登记新课程」 | `courses`（含 `created_by` 登记人字段） | 管理员录入的新课程及登记人、登记时间均入库 |

### 直接查库验证

```sql
USE xuedaodao_edu;
SELECT * FROM course_subscriptions;  -- 订阅记录
SELECT * FROM resume_applications;   -- 简历投递记录
SELECT id,title,created_by FROM courses; -- created_by 为登记人
SELECT id,title,file_name,file_size,LENGTH(video_data) AS bytes_in_db FROM video_uploads; -- 视频真身大小
```

> 视频下载接口：`GET /api/videos/{id}/file`，直接返回数据库中存储的二进制内容。
> 提示：MySQL 单条记录默认上限受 `max_allowed_packet` 限制（通常 64MB），单个视频建议不超过该值；如需更大视频，可在 MySQL 配置中调大该参数。
