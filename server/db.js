import { autoLinkUsers } from "./staff-link.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mysql from "mysql2/promise";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".avi": "video/x-msvideo",
  ".mkv": "video/x-matroska",
  ".3gp": "video/3gpp",
  ".mpeg": "video/mpeg",
  ".mpg": "video/mpeg",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
};

export function decodeOriginalName(name) {
  const raw = String(name || "").trim();
  if (!raw) return "file";
  if (/[А-Яа-яІіЇїЄєҐґЁё]/.test(raw)) return raw;
  try {
    const decoded = Buffer.from(raw, "latin1").toString("utf8");
    if (decoded.includes("\uFFFD")) return raw;
    if (/[А-Яа-яІіЇїЄєҐґЁё]/.test(decoded)) return decoded;
  } catch {
    // keep original
  }
  return raw;
}

export function guessMime(name, fallback = "application/octet-stream") {
  const ext = path.extname(decodeOriginalName(name)).toLowerCase();
  const fromName = MIME_BY_EXT[ext];
  const type = String(fallback || "").toLowerCase();
  if (fromName && (!type || type === "application/octet-stream" || type === "binary/octet-stream")) {
    return fromName;
  }
  if (type.startsWith("video/") || type.startsWith("image/")) return type;
  return fromName || fallback || "application/octet-stream";
}

export function createPool() {
  return mysql.createPool({
    host: process.env.MYSQL_HOST || "127.0.0.1",
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD || "",
    database: process.env.MYSQL_DATABASE || "surgion_schedule",
    waitForConnections: true,
    connectionLimit: 10,
    namedPlaceholders: true,
    dateStrings: true,
  });
}

async function columnExists(pool, table, column) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS count
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = :table
       AND COLUMN_NAME = :column`,
    { table, column },
  );
  return Number(rows[0]?.count || 0) > 0;
}

async function indexExists(pool, table, indexName) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS count
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = :table
       AND INDEX_NAME = :indexName`,
    { table, indexName },
  );
  return Number(rows[0]?.count || 0) > 0;
}

async function columnIsNullable(pool, table, column) {
  const [rows] = await pool.query(
    `SELECT IS_NULLABLE AS is_nullable
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = :table
       AND COLUMN_NAME = :column
     LIMIT 1`,
    { table, column },
  );
  return String(rows[0]?.is_nullable || "").toUpperCase() === "YES";
}

async function columnDefault(pool, table, column) {
  const [rows] = await pool.query(
    `SELECT COLUMN_DEFAULT AS column_default
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = :table
       AND COLUMN_NAME = :column
     LIMIT 1`,
    { table, column },
  );
  return rows[0]?.column_default;
}

export async function waitForDatabase(pool, {
  attempts = 30,
  delayMs = 2000,
} = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await pool.query("SELECT 1");
      if (attempt > 1) {
        console.log(`MySQL ready after ${attempt} attempt(s)`);
      }
      return;
    } catch (error) {
      lastError = error;
      console.error(
        `MySQL not ready (attempt ${attempt}/${attempts}): ${error.message}`,
      );
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError || new Error("MySQL is not reachable");
}

export async function migrate(pool) {
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  const statements = schema
    .split(/;\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);

  for (const statement of statements) {
    await pool.query(statement);
  }

  if (!(await columnExists(pool, "operations", "draft_id"))) {
    await pool.query(`ALTER TABLE operations ADD COLUMN draft_id CHAR(36) NULL AFTER id`);
  }
  if (!(await indexExists(pool, "operations", "uq_operations_draft_id"))) {
    await pool.query(
      `ALTER TABLE operations ADD UNIQUE KEY uq_operations_draft_id (draft_id)`,
    );
  }
  if (!(await columnExists(pool, "operations", "archived_at"))) {
    await pool.query(
      `ALTER TABLE operations ADD COLUMN archived_at DATETIME(3) NULL AFTER is_example`,
    );
  }
  if (!(await indexExists(pool, "operations", "idx_operations_archived_at"))) {
    await pool.query(
      `ALTER TABLE operations ADD INDEX idx_operations_archived_at (archived_at)`,
    );
  }
  if (!(await indexExists(pool, "operations", "idx_operations_date"))) {
    await pool.query(`ALTER TABLE operations ADD INDEX idx_operations_date (date)`);
  }
  if (!(await columnExists(pool, "operations", "department"))) {
    await pool.query(
      `ALTER TABLE operations ADD COLUMN department VARCHAR(16) NOT NULL DEFAULT 'dept1' AFTER time`,
    );
  }
  if (!(await columnExists(pool, "operations", "queue_no"))) {
    await pool.query(
      `ALTER TABLE operations ADD COLUMN queue_no INT NULL AFTER time`,
    );
  } else if (!(await columnIsNullable(pool, "operations", "queue_no"))) {
    // Only alter when still NOT NULL — avoid locking ALTER on every boot.
    await pool.query(`ALTER TABLE operations MODIFY COLUMN queue_no INT NULL`);
  }
  if (!(await columnExists(pool, "operations", "patient_age"))) {
    await pool.query(
      `ALTER TABLE operations ADD COLUMN patient_age INT NULL AFTER birth_date`,
    );
  }
  if (!(await columnExists(pool, "operations", "infections"))) {
    await pool.query(
      `ALTER TABLE operations ADD COLUMN infections JSON NULL AFTER anesthesiologists`,
    );
  }
  if (!(await columnExists(pool, "operations", "patient_flags"))) {
    await pool.query(
      `ALTER TABLE operations ADD COLUMN patient_flags JSON NULL AFTER infections`,
    );
  }
  if (!(await indexExists(pool, "operations", "idx_operations_dept_date"))) {
    await pool.query(
      `ALTER TABLE operations ADD INDEX idx_operations_dept_date (department, date, queue_no)`,
    );
  }
  // Clearance status: empty until a doctor sets ОК / Потребує дообстеження / Відміна.
  const statusDefault = await columnDefault(pool, "operations", "status");
  if (String(statusDefault ?? "") === "Заплановано") {
    await pool.query(`ALTER TABLE operations MODIFY COLUMN status VARCHAR(64) NOT NULL DEFAULT ''`);
    await pool.query(
      `UPDATE operations
       SET status = ''
       WHERE status NOT IN ('ОК', 'Потребує дообстеження', 'Відміна')`,
    );
  }
  if (!(await columnExists(pool, "access_logs", "geo"))) {
    await pool.query(`ALTER TABLE access_logs ADD COLUMN geo VARCHAR(255) NULL AFTER ip`);
  }
  if (!(await columnExists(pool, "change_logs", "details"))) {
    await pool.query(`ALTER TABLE change_logs ADD COLUMN details TEXT NULL AFTER summary`);
  }
  if (!(await columnExists(pool, "change_logs", "geo"))) {
    await pool.query(`ALTER TABLE change_logs ADD COLUMN geo VARCHAR(255) NULL AFTER ip`);
  }
  if (!(await columnExists(pool, "change_logs", "actor_user_id"))) {
    await pool.query(
      `ALTER TABLE change_logs ADD COLUMN actor_user_id CHAR(36) NULL AFTER after_json`,
    );
  }
  if (!(await columnExists(pool, "change_logs", "actor_name"))) {
    await pool.query(
      `ALTER TABLE change_logs ADD COLUMN actor_name VARCHAR(255) NULL AFTER actor_user_id`,
    );
  }
  if (!(await columnExists(pool, "change_logs", "actor_email"))) {
    await pool.query(
      `ALTER TABLE change_logs ADD COLUMN actor_email VARCHAR(255) NULL AFTER actor_name`,
    );
  }
  if (!(await indexExists(pool, "change_logs", "idx_change_actor"))) {
    await pool.query(`ALTER TABLE change_logs ADD INDEX idx_change_actor (actor_user_id)`);
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id CHAR(36) PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      name VARCHAR(255) NOT NULL,
      password_hash VARCHAR(255) NULL,
      google_sub VARCHAR(255) NULL,
      role ENUM('admin', 'doctor', 'anesthesiologist', 'subadmin') NOT NULL DEFAULT 'doctor',
      status ENUM('active', 'disabled') NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uq_users_email (email),
      UNIQUE KEY uq_users_google_sub (google_sub),
      INDEX idx_users_role (role)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  if (!(await columnExists(pool, "sessions", "user_id"))) {
    await pool.query(
      `ALTER TABLE sessions ADD COLUMN user_id CHAR(36) NULL AFTER token`,
    );
  }
  if (!(await indexExists(pool, "sessions", "idx_sessions_user"))) {
    await pool.query(`ALTER TABLE sessions ADD INDEX idx_sessions_user (user_id)`);
  }
  if (!(await columnExists(pool, "users", "must_change_password"))) {
    await pool.query(
      `ALTER TABLE users ADD COLUMN must_change_password TINYINT(1) NOT NULL DEFAULT 0 AFTER status`,
    );
  }

  const [roleRows] = await pool.query(
    `SELECT COLUMN_TYPE AS columnType
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'users'
       AND COLUMN_NAME = 'role'
     LIMIT 1`,
  );
  const roleType = String(roleRows[0]?.columnType || "");
  if (roleType && !roleType.includes("subadmin")) {
    await pool.query(
      `ALTER TABLE users MODIFY COLUMN role ENUM('admin', 'doctor', 'anesthesiologist', 'subadmin') NOT NULL DEFAULT 'doctor'`,
    );
  }

  if (!(await columnExists(pool, "users", "staff_type"))) {
    await pool.query(`ALTER TABLE users ADD COLUMN staff_type VARCHAR(32) NULL AFTER role`);
    await pool.query(`ALTER TABLE users ADD COLUMN staff_name VARCHAR(255) NULL AFTER staff_type`);
    await pool.query(`ALTER TABLE users ADD INDEX idx_users_staff (staff_type, staff_name)`);
    // One-time: link existing accounts to the staff list by name.
    const linked = await autoLinkUsers(pool);
    console.log(`Staff links: linked ${linked.length} existing accounts by name`);
  }
}

export async function seedStaff(pool) {
  const [rows] = await pool.query("SELECT COUNT(*) AS count FROM staff");
  if (rows[0].count > 0) return;

  const now = new Date();
  const team = [
    "Ковальчук Олександр Петрович",
    "Мельник Ірина Вікторівна",
    "Бондаренко Андрій Сергійович",
    "Шевченко Наталія Олегівна",
    "Ткаченко Дмитро Ігорович",
  ];
  const anesthesiologists = [
    "Петренко Олена Володимирівна",
    "Савчук Роман Олександрович",
    "Лисенко Марія Ігорівна",
  ];

  for (const [index, name] of team.entries()) {
    await pool.query(
      `INSERT INTO staff (type, name, sort_order, created_at, updated_at)
       VALUES ('team', :name, :sort_order, :created_at, :updated_at)`,
      { name, sort_order: index, created_at: now, updated_at: now },
    );
  }
  for (const [index, name] of anesthesiologists.entries()) {
    await pool.query(
      `INSERT INTO staff (type, name, sort_order, created_at, updated_at)
       VALUES ('anesthesiologists', :name, :sort_order, :created_at, :updated_at)`,
      { name, sort_order: index, created_at: now, updated_at: now },
    );
  }
}

export function parseJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function mapOperation(row, attachments = []) {
  const infections = parseJson(row.infections, []);
  const flags = parseJson(row.patient_flags, []);
  return {
    id: row.id,
    date: row.date || "",
    time: row.time ? String(row.time).slice(0, 5) : "",
    queueNo: row.queue_no == null || row.queue_no === "" ? null : Number(row.queue_no),
    department: row.department === "dept2" ? "dept2" : "dept1",
    patient: row.patient,
    birthDate: row.birth_date || "",
    patientAge: row.patient_age == null || row.patient_age === "" ? "" : Number(row.patient_age),
    bloodGroup: row.blood_group || "",
    diagnosis: row.diagnosis || "",
    procedure: row.procedure || "",
    teamMembers: parseJson(row.team_members, []),
    anesthesiologists: parseJson(row.anesthesiologists, []),
    infections: Array.isArray(infections) ? infections : [],
    patientFlags: Array.isArray(flags) ? flags : [],
    status: ["ОК", "Потребує дообстеження", "Відміна"].includes(String(row.status || "").trim())
      ? String(row.status).trim()
      : "",
    notes: row.notes || "",
    isExample: Boolean(row.is_example),
    archivedAt: row.archived_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    attachments: attachments.map((file) => ({
      id: file.id,
      name: decodeOriginalName(file.original_name),
      type: guessMime(file.original_name, file.mime_type),
      size: Number(file.size_bytes),
    })),
  };
}
