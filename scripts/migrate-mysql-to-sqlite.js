#!/usr/bin/env node
// One-off migration: copies every row from the old MySQL database into the
// SQLite file used by services/database.js. Encrypted fields are copied as-is
// (same DEK, same ciphertext), so the existing login password keeps working.
//
// Usage: npm run migrate:mysql   (reads DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME
//                                 and DB_PATH from .env)
// Refuses to run if the SQLite database already contains data.

require('dotenv').config();
const mysql = require('mysql2/promise');
const db = require('../services/database');
const Database = require('better-sqlite3');

const TABLES = {
  users: ['id', 'username', 'password_hash', 'dek_salt', 'dek_iv', 'dek_tag', 'dek_encrypted', 'created_at'],
  projects: ['id', 'name', 'config', 'created_at', 'updated_at'],
  jobs: ['id', 'status', 'logs', 'config', 'created_at'],
  image_tags: ['id', 'image_key', 'tag', 'job_id', 'created_at']
};

function toSqliteValue(value) {
  if (value instanceof Date) return value.toISOString();
  if (value === undefined) return null;
  return value;
}

async function main() {
  await db.initializeDatabase(); // creates file + schema if missing
  const sqlite = new Database(db.DB_PATH);

  for (const table of Object.keys(TABLES)) {
    const { count } = sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get();
    if (count > 0) {
      throw new Error(`SQLite table "${table}" already has ${count} rows in ${db.DB_PATH}. Aborting to avoid duplicates.`);
    }
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'root',
    database: process.env.DB_NAME || 'cicd_tool_v2',
    charset: 'utf8mb4',
    timezone: 'Z' // read TIMESTAMP columns as UTC
  });

  try {
    const data = {};
    for (const [table, cols] of Object.entries(TABLES)) {
      const [rows] = await conn.query(`SELECT ${cols.join(', ')} FROM ${table} ORDER BY id`);
      data[table] = rows;
    }

    const copyAll = sqlite.transaction(() => {
      for (const [table, cols] of Object.entries(TABLES)) {
        const stmt = sqlite.prepare(
          `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
        );
        for (const row of data[table]) {
          stmt.run(cols.map(c => toSqliteValue(row[c])));
        }
      }
    });
    copyAll();

    for (const table of Object.keys(TABLES)) {
      const { count } = sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get();
      console.log(`${table}: ${data[table].length} read from MySQL, ${count} in SQLite`);
      if (count !== data[table].length) throw new Error(`Row count mismatch in ${table}`);
    }
    console.log(`Migration complete -> ${db.DB_PATH}`);
  } finally {
    await conn.end();
    sqlite.close();
  }
}

main().catch(err => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
