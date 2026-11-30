-- ============================================================
-- 学到底智慧教育平台 · 本地 MySQL 数据库
-- 库名：xuedaodao_edu
-- 字符集：utf8mb4 / utf8mb4_unicode_ci
-- 说明：替换原云端 BaaS，所有业务数据落到本机 MySQL
-- ============================================================

DROP DATABASE IF EXISTS xuedaodao_edu;
CREATE DATABASE xuedaodao_edu DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE xuedaodao_edu;

-- ---------- 1. 账号表（密码 PBKDF2 哈希 + 每账号独立盐值） ----------
CREATE TABLE user_accounts (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NOT NULL COMMENT '用户名/登录名',
  display_name VARCHAR(64) NOT NULL DEFAULT '',
  password_hash VARCHAR(128) NOT NULL COMMENT 'PBKDF2-SHA256 256bit 十六进制, 120000 次',
  salt VARCHAR(64) NOT NULL COMMENT '每账号独立随机盐(16字节十六进制)',
  status VARCHAR(16) NOT NULL DEFAULT 'active' COMMENT 'active/disabled',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_username (username)
) ENGINE=InnoDB COMMENT='平台账号';

-- ---------- 2. 用户资料表 ----------
CREATE TABLE user_profiles (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL COMMENT '所属账号',
  display_name VARCHAR(64) DEFAULT NULL,
  phone VARCHAR(32) DEFAULT NULL,
  email VARCHAR(128) DEFAULT NULL,
  gender VARCHAR(8) DEFAULT NULL,
  city VARCHAR(64) DEFAULT NULL,
  bio VARCHAR(300) DEFAULT NULL,
  joined_at VARCHAR(32) DEFAULT NULL,
  level VARCHAR(16) DEFAULT NULL,
  vip VARCHAR(32) DEFAULT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_owner (owner_username),
  CONSTRAINT fk_profile_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='用户个人资料(按账号隔离)';

-- ---------- 3. 邮箱验证码表（替代云端 OTP） ----------
CREATE TABLE email_otp (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(128) NOT NULL,
  code VARCHAR(8) NOT NULL,
  verification_id VARCHAR(64) NOT NULL,
  is_existing_user TINYINT NOT NULL DEFAULT 0,
  consumed TINYINT NOT NULL DEFAULT 0,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_email (email), KEY idx_vid (verification_id)
) ENGINE=InnoDB COMMENT='邮箱验证码(本地模拟, 无真实邮件发送)';

-- ---------- 4. 课程表 ----------
CREATE TABLE courses (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(128) NOT NULL,
  teacher VARCHAR(64) NOT NULL,
  direction VARCHAR(32) NOT NULL,
  level VARCHAR(16) NOT NULL,
  is_free TINYINT NOT NULL DEFAULT 0,
  price DECIMAL(10,2) NOT NULL DEFAULT 0,
  old_price DECIMAL(10,2) NOT NULL DEFAULT 0,
  students INT NOT NULL DEFAULT 0,
  rating DECIMAL(2,1) NOT NULL DEFAULT 0,
  pub_date VARCHAR(32) DEFAULT NULL,
  tag VARCHAR(64) DEFAULT NULL,
  subtitle VARCHAR(200) DEFAULT NULL,
  hours VARCHAR(32) DEFAULT NULL,
  lesson_count INT NOT NULL DEFAULT 0,
  intro TEXT,
  learn_points TEXT COMMENT 'JSON数组: 学习目标',
  catalog TEXT COMMENT 'JSON: 课程目录',
  status VARCHAR(16) NOT NULL DEFAULT 'on',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_direction (direction), KEY idx_level (level), KEY idx_title (title)
) ENGINE=InnoDB COMMENT='课程';

-- ---------- 5. 讲师表 ----------
CREATE TABLE lecturers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  title VARCHAR(64) DEFAULT NULL,
  course_count INT NOT NULL DEFAULT 0,
  students VARCHAR(32) DEFAULT NULL,
  status VARCHAR(16) NOT NULL DEFAULT '在职'
) ENGINE=InnoDB COMMENT='讲师';

-- ---------- 6. 职位表 ----------
CREATE TABLE jobs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(128) NOT NULL,
  company VARCHAR(64) NOT NULL,
  salary VARCHAR(32) DEFAULT NULL,
  city VARCHAR(32) DEFAULT NULL,
  exp VARCHAR(32) DEFAULT NULL,
  tags VARCHAR(255) DEFAULT NULL COMMENT 'JSON数组',
  color VARCHAR(16) DEFAULT NULL,
  description TEXT,
  requirements TEXT COMMENT 'JSON数组',
  status VARCHAR(16) NOT NULL DEFAULT 'on',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_city (city), KEY idx_title (title)
) ENGINE=InnoDB COMMENT='职位';

-- ---------- 7. 订单表 ----------
CREATE TABLE orders (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_no VARCHAR(32) NOT NULL,
  owner_username VARCHAR(64) NOT NULL,
  course_id INT UNSIGNED DEFAULT NULL COMMENT '课程ID; 认证/实训报考订单可为空',
  course_title VARCHAR(128) DEFAULT NULL,
  amount VARCHAR(32) DEFAULT NULL,
  order_date VARCHAR(32) DEFAULT NULL,
  status VARCHAR(16) NOT NULL DEFAULT '处理中',
  pay_method VARCHAR(32) DEFAULT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_order_no (order_no),
  KEY idx_owner (owner_username),
  CONSTRAINT fk_order_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE,
  CONSTRAINT fk_order_course FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE RESTRICT
) ENGINE=InnoDB COMMENT='课程订单';

-- ---------- 8. 职位投递表 ----------
CREATE TABLE job_applications (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL,
  job_id INT UNSIGNED NOT NULL,
  title VARCHAR(128) DEFAULT NULL,
  company VARCHAR(64) DEFAULT NULL,
  salary VARCHAR(32) DEFAULT NULL,
  city VARCHAR(32) DEFAULT NULL,
  apply_date VARCHAR(32) DEFAULT NULL,
  status VARCHAR(16) NOT NULL DEFAULT '已投递',
  color VARCHAR(16) DEFAULT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_owner (owner_username),
  CONSTRAINT fk_app_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE,
  CONSTRAINT fk_app_job FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE RESTRICT
) ENGINE=InnoDB COMMENT='职位投递';

-- ---------- 9. 收藏表 ----------
CREATE TABLE favorites (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL,
  course_id INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_owner_course (owner_username, course_id),
  CONSTRAINT fk_fav_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE,
  CONSTRAINT fk_fav_course FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='课程收藏';

-- ---------- 10. 学习记录表 ----------
CREATE TABLE learning_history (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL,
  course_id INT UNSIGNED NOT NULL,
  chapter VARCHAR(128) DEFAULT NULL,
  learn_time VARCHAR(32) DEFAULT NULL,
  duration VARCHAR(32) DEFAULT NULL,
  progress INT NOT NULL DEFAULT 0,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_owner_course (owner_username, course_id),
  CONSTRAINT fk_hist_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE,
  CONSTRAINT fk_hist_course FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='学习记录/进度';

-- ---------- 11. 通知表 ----------
CREATE TABLE notifications (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) DEFAULT NULL COMMENT 'NULL=全员通知',
  title VARCHAR(128) NOT NULL,
  content TEXT,
  kind VARCHAR(32) DEFAULT NULL,
  is_read TINYINT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_owner (owner_username)
) ENGINE=InnoDB COMMENT='站内通知';

-- ---------- 12. AI 会话表 ----------
CREATE TABLE ai_conversations (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL,
  title VARCHAR(128) DEFAULT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_owner (owner_username),
  CONSTRAINT fk_ai_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='AI助手会话';

CREATE TABLE ai_messages (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  conversation_id BIGINT UNSIGNED NOT NULL,
  role VARCHAR(16) NOT NULL COMMENT 'user/assistant',
  content TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_conv (conversation_id),
  CONSTRAINT fk_msg_conv FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='AI会话消息';

-- ---------- 13. 操作审计日志 ----------
CREATE TABLE audit_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) DEFAULT NULL,
  action VARCHAR(64) NOT NULL,
  detail TEXT,
  ip VARCHAR(64) DEFAULT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_action (action)
) ENGINE=InnoDB COMMENT='操作审计日志';

-- 认证报考 / 实训报名记录（前端报考状态持久化）
CREATE TABLE IF NOT EXISTS enrollments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL,
  kind VARCHAR(16) NOT NULL COMMENT 'cert=认证报考 training=实训报名',
  item_id INT UNSIGNED NOT NULL COMMENT '认证或实训的项目ID',
  item_name VARCHAR(128) DEFAULT NULL,
  amount VARCHAR(32) DEFAULT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_enroll (owner_username, kind, item_id),
  CONSTRAINT fk_enroll_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='认证报考与实训报名记录';

-- ============================================================
-- 四类业务记录：课程订阅 / 简历投递 / 上传视频 / 后台登记课程
-- ============================================================

-- 1) 课程订阅（每个用户订阅过的课程）
CREATE TABLE IF NOT EXISTS course_subscriptions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL,
  course_id INT UNSIGNED NOT NULL,
  course_title VARCHAR(128) DEFAULT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_sub (owner_username, course_id),
  KEY idx_sub_owner (owner_username),
  CONSTRAINT fk_sub_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='用户订阅课程记录';

-- 2) 简历投递（每个用户申请过的简历/职位）
CREATE TABLE IF NOT EXISTS resume_applications (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL,
  job_id INT UNSIGNED DEFAULT NULL,
  target_role VARCHAR(128) DEFAULT NULL COMMENT '目标职位',
  applicant_name VARCHAR(64) DEFAULT NULL COMMENT '简历姓名',
  contact VARCHAR(64) DEFAULT NULL COMMENT '联系方式',
  summary TEXT DEFAULT NULL COMMENT '简历简介',
  resume_text TEXT DEFAULT NULL COMMENT '简历正文内容',
  status VARCHAR(16) NOT NULL DEFAULT '已投递',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_resume_owner (owner_username),
  CONSTRAINT fk_resume_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='简历投递记录';

-- 5) 课程评分评论（评论区公开可见，发表时记录所属账号）
CREATE TABLE IF NOT EXISTS course_reviews (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL COMMENT '所属账号',
  course_id INT UNSIGNED NOT NULL COMMENT '课程ID',
  rating TINYINT NOT NULL DEFAULT 5 COMMENT '星级1-5',
  content TEXT NOT NULL COMMENT '评论内容',
  nick_name VARCHAR(64) DEFAULT NULL COMMENT '显示昵称',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_course (course_id),
  KEY idx_owner (owner_username),
  KEY idx_own_course (owner_username, course_id),
  CONSTRAINT fk_review_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='课程评分评论(按账号隔离)';

-- 3) 上传视频（视频文件以 LONGBLOB 存入数据库）
CREATE TABLE IF NOT EXISTS video_uploads (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_username VARCHAR(64) NOT NULL,
  title VARCHAR(128) NOT NULL,
  description TEXT DEFAULT NULL,
  file_name VARCHAR(255) DEFAULT NULL,
  mime_type VARCHAR(128) DEFAULT NULL,
  file_size INT UNSIGNED NOT NULL DEFAULT 0,
  video_data LONGBLOB NOT NULL COMMENT '视频文件二进制内容',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_video_owner (owner_username),
  CONSTRAINT fk_video_owner FOREIGN KEY (owner_username) REFERENCES user_accounts(username) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='用户上传的视频（文件存于数据库）';

-- 4) 后台登记课程：记录是谁登记/录入的
ALTER TABLE courses ADD COLUMN created_by VARCHAR(64) DEFAULT NULL COMMENT '登记人' AFTER created_at;

-- ============================================================
-- 初始化演示数据
-- 密码说明：demo123 的 PBKDF2-SHA256 哈希由后端在首次登录校验时按盐计算，
--          此处先插入由 Python 生成的固定哈希（见 seed 数据由后端脚本写入）。
--          因此本脚本仅建表 + 基础字典，账号由 backend/seed.py 灌入。
-- ============================================================
