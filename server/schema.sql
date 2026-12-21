CREATE TABLE IF NOT EXISTS operations (
  id VARCHAR(32) PRIMARY KEY,
  draft_id CHAR(36) NULL,
  date DATE NULL,
  time TIME NULL,
  queue_no INT NULL,
  department VARCHAR(16) NOT NULL DEFAULT 'dept1',
  patient VARCHAR(255) NOT NULL,
  birth_date DATE NULL,
  patient_age INT NULL,
  blood_group VARCHAR(64) NULL,
  diagnosis TEXT NULL,
  `procedure` TEXT NULL,
  team_members JSON NOT NULL,
  anesthesiologists JSON NOT NULL,
  infections JSON NULL,
  patient_flags JSON NULL,
  status VARCHAR(64) NOT NULL DEFAULT '',
  notes TEXT NULL,
  is_example TINYINT(1) NOT NULL DEFAULT 0,
  archived_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  INDEX idx_operations_archived_at (archived_at),
  INDEX idx_operations_date (date),
  INDEX idx_operations_dept_date (department, date, queue_no),
  UNIQUE KEY uq_operations_draft_id (draft_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS attachments (
  id CHAR(36) PRIMARY KEY,
  operation_id VARCHAR(32) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(128) NOT NULL,
  size_bytes BIGINT NOT NULL,
  storage_path VARCHAR(512) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  CONSTRAINT fk_attachments_operation
    FOREIGN KEY (operation_id) REFERENCES operations(id) ON DELETE CASCADE,
  INDEX idx_attachments_operation (operation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff (
  id INT AUTO_INCREMENT PRIMARY KEY,
  type ENUM('team', 'anesthesiologists') NOT NULL,
  name VARCHAR(255) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_staff_type_name (type, name),
  INDEX idx_staff_type_order (type, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token CHAR(64) PRIMARY KEY,
  user_id CHAR(36) NULL,
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(512) NULL,
  created_at DATETIME(3) NOT NULL,
  last_seen_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  INDEX idx_sessions_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id CHAR(36) PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  name VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NULL,
  google_sub VARCHAR(255) NULL,
  role ENUM('admin', 'doctor', 'anesthesiologist', 'subadmin') NOT NULL DEFAULT 'doctor',
  status ENUM('active', 'disabled') NOT NULL DEFAULT 'active',
  must_change_password TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_google_sub (google_sub),
  INDEX idx_users_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS access_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event VARCHAR(64) NOT NULL,
  ip VARCHAR(64) NULL,
  geo VARCHAR(255) NULL,
  user_agent VARCHAR(512) NULL,
  details JSON NULL,
  created_at DATETIME(3) NOT NULL,
  INDEX idx_access_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS change_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  entity_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(64) NULL,
  action VARCHAR(32) NOT NULL,
  summary VARCHAR(512) NOT NULL,
  details TEXT NULL,
  changed_fields JSON NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  actor_user_id CHAR(36) NULL,
  actor_name VARCHAR(255) NULL,
  actor_email VARCHAR(255) NULL,
  ip VARCHAR(64) NULL,
  geo VARCHAR(255) NULL,
  user_agent VARCHAR(512) NULL,
  created_at DATETIME(3) NOT NULL,
  INDEX idx_change_created (created_at),
  INDEX idx_change_entity (entity_type, entity_id),
  INDEX idx_change_actor (actor_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS error_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  level VARCHAR(16) NOT NULL DEFAULT 'error',
  method VARCHAR(10) NULL,
  path VARCHAR(512) NULL,
  status SMALLINT NULL,
  message TEXT NOT NULL,
  stack TEXT NULL,
  user_id CHAR(36) NULL,
  user_name VARCHAR(255) NULL,
  user_email VARCHAR(255) NULL,
  user_role VARCHAR(32) NULL,
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(512) NULL,
  created_at DATETIME(3) NOT NULL,
  INDEX idx_error_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
