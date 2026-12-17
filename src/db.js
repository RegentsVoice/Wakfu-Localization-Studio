'use strict';
const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const dir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dir, { recursive: true });
const db = new Database(path.join(dir, 'localization.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS projects (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, source_locale TEXT NOT NULL DEFAULT 'en', target_locale TEXT NOT NULL DEFAULT 'ru', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS source_versions (
 id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), filename TEXT NOT NULL, sha256 TEXT NOT NULL, imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, entry_count INTEGER NOT NULL DEFAULT 0, parent_version_id INTEGER REFERENCES source_versions(id), notes TEXT, game_version TEXT
);
CREATE TABLE IF NOT EXISTS source_lines (
 version_id INTEGER NOT NULL REFERENCES source_versions(id) ON DELETE CASCADE, line_number INTEGER NOT NULL, raw_line TEXT NOT NULL, entry_key TEXT, PRIMARY KEY(version_id,line_number)
);
CREATE TABLE IF NOT EXISTS source_entries (
 version_id INTEGER NOT NULL REFERENCES source_versions(id) ON DELETE CASCADE, key TEXT NOT NULL, source_value TEXT NOT NULL, raw_line TEXT NOT NULL, line_number INTEGER NOT NULL, value_hash TEXT NOT NULL, PRIMARY KEY(version_id,key)
);
CREATE INDEX IF NOT EXISTS idx_source_key ON source_entries(key);
CREATE TABLE IF NOT EXISTS translations (
 project_id INTEGER NOT NULL REFERENCES projects(id), locale TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'untranslated', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(project_id,locale,key)
);
CREATE TABLE IF NOT EXISTS glossary (
 id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), source_term TEXT NOT NULL, target_term TEXT NOT NULL, note TEXT DEFAULT '', UNIQUE(project_id,source_term)
);
CREATE TABLE IF NOT EXISTS activity (
 id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), action TEXT NOT NULL, details TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS app_settings (
 key TEXT PRIMARY KEY, value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS translation_history (
 id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), locale TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_translation_history ON translation_history(project_id,locale,key,id DESC);
`);
// Миграция существующих баз: добавляем версию игры без потери данных.
const versionColumns = db.prepare('PRAGMA table_info(source_versions)').all().map(c => c.name);
if (!versionColumns.includes('game_version')) db.exec('ALTER TABLE source_versions ADD COLUMN game_version TEXT');
module.exports = db;
