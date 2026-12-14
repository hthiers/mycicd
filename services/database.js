const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

// SQLite file location. Override with DB_PATH (e.g. a desktop wrapper can point
// this at its per-user data directory). Relative paths resolve from the project root.
const DB_PATH = path.resolve(
  __dirname,
  '..',
  process.env.DB_PATH || path.join('data', 'mycicd.db')
);

// ISO-8601 UTC with milliseconds (e.g. 2026-12-14T19:28:43.123Z), so the
// frontend's `new Date(createdAt)` parses it unambiguously as UTC, matching
// how mysql2 Date objects used to serialize to JSON.
const NOW_ISO = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

let db;

async function initializeDatabase() {
  try {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');

    createTables();

    console.log(`Database initialized successfully (${DB_PATH})`);
  } catch (error) {
    console.error('Database initialization failed:', error);
    throw error;
  }
}

function createTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      config TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT ${NOW_ISO},
      updated_at TEXT NOT NULL DEFAULT ${NOW_ISO}
    );
    CREATE INDEX IF NOT EXISTS idx_projects_name ON projects (name);

    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      status TEXT NOT NULL,
      logs TEXT,
      config TEXT,
      created_at TEXT NOT NULL DEFAULT ${NOW_ISO}
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs (status);
    CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs (created_at);

    CREATE TABLE IF NOT EXISTS image_tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      image_key TEXT NOT NULL,
      tag TEXT NOT NULL,
      job_id INTEGER,
      created_at TEXT NOT NULL DEFAULT ${NOW_ISO},
      UNIQUE (image_key, tag, created_at)
    );
    CREATE INDEX IF NOT EXISTS idx_image_tags_key ON image_tags (image_key);
    CREATE INDEX IF NOT EXISTS idx_image_tags_tag ON image_tags (tag);

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      dek_salt TEXT NOT NULL,
      dek_iv TEXT NOT NULL,
      dek_tag TEXT NOT NULL,
      dek_encrypted TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT ${NOW_ISO}
    );
  `);

  console.log('Database tables created/verified');
}

// Project operations
async function createProject(name, config) {
  const result = db
    .prepare('INSERT INTO projects (name, config) VALUES (?, ?)')
    .run(name, JSON.stringify(config));
  return Number(result.lastInsertRowid);
}

async function updateProject(id, name, config) {
  db.prepare(
    `UPDATE projects SET name = ?, config = ?, updated_at = ${NOW_ISO} WHERE id = ?`
  ).run(name, JSON.stringify(config), id);
}

async function getProject(id) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  if (!project) return null;

  return {
    id: project.id,
    name: project.name,
    config: JSON.parse(project.config),
    createdAt: project.created_at,
    updatedAt: project.updated_at
  };
}

async function getAllProjects() {
  const rows = db
    .prepare('SELECT id, name, created_at, updated_at FROM projects ORDER BY updated_at DESC, id DESC')
    .all();
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
}

async function deleteProject(id) {
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
}

// Job operations
async function createJob(config) {
  const result = db
    .prepare('INSERT INTO jobs (status, logs, config) VALUES (?, ?, ?)')
    .run('pending', '', JSON.stringify(config));
  return Number(result.lastInsertRowid);
}

async function updateJob(id, status, logs) {
  // Store logs as plain string (joined by newlines) instead of JSON array
  const logsString = Array.isArray(logs) ? logs.join('\n') : logs;
  db.prepare('UPDATE jobs SET status = ?, logs = ? WHERE id = ?').run(status, logsString, id);
}

function mapJob(row) {
  return {
    id: row.id,
    status: row.status,
    // Parse logs: split string by newlines, filter empty lines
    logs: row.logs ? row.logs.split('\n').filter(line => line.trim() !== '') : [],
    config: JSON.parse(row.config),
    createdAt: row.created_at
  };
}

async function getJob(id) {
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  return row ? mapJob(row) : null;
}

async function getAllJobs() {
  const rows = db.prepare('SELECT * FROM jobs ORDER BY created_at DESC, id DESC LIMIT 3').all();
  return rows.map(mapJob);
}

// Image tag operations
async function addImageTag(imageKey, tag, jobId) {
  try {
    db.prepare('INSERT INTO image_tags (image_key, tag, job_id) VALUES (?, ?, ?)').run(imageKey, tag, jobId);
  } catch (error) {
    // Ignore duplicate entries
    if (error.code !== 'SQLITE_CONSTRAINT_UNIQUE') {
      throw error;
    }
  }
}

async function getImageTags(imageKey) {
  const rows = db
    .prepare('SELECT tag, job_id, created_at FROM image_tags WHERE image_key = ? ORDER BY created_at DESC, id DESC')
    .all(imageKey);
  return rows.map(row => ({
    tag: row.tag,
    jobId: row.job_id,
    createdAt: row.created_at
  }));
}

async function tagExists(imageKey, tag) {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM image_tags WHERE image_key = ? AND tag = ?')
    .get(imageKey, tag);
  return row.count > 0;
}

// User operations (single admin account)
async function createUser(username, passwordHash, dek) {
  const result = db
    .prepare('INSERT INTO users (username, password_hash, dek_salt, dek_iv, dek_tag, dek_encrypted) VALUES (?, ?, ?, ?, ?, ?)')
    .run(username, passwordHash, dek.salt, dek.iv, dek.tag, dek.encrypted);
  return Number(result.lastInsertRowid);
}

async function getUserByUsername(username) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username) || null;
}

async function anyUserExists() {
  const row = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  return row.count > 0;
}

module.exports = {
  DB_PATH,
  initializeDatabase,
  createProject,
  updateProject,
  getProject,
  getAllProjects,
  deleteProject,
  createJob,
  updateJob,
  getJob,
  getAllJobs,
  addImageTag,
  getImageTags,
  tagExists,
  createUser,
  getUserByUsername,
  anyUserExists
};
