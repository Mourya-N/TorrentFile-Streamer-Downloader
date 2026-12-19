import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../logger.js';

export function initDatabase(dbPath: string): Database.Database {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  runMigrations(db);
  logger.info({ dbPath }, 'SQLite database initialized (WAL mode)');
  return db;
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS torrents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      magnet_uri TEXT,
      torrent_file_path TEXT,
      total_size INTEGER NOT NULL DEFAULT 0,
      file_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'fetching_metadata',
      progress REAL NOT NULL DEFAULT 0,
      save_path TEXT NOT NULL,
      is_saved INTEGER NOT NULL DEFAULT 0,
      added_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_error TEXT
    );

    CREATE TABLE IF NOT EXISTS torrent_files (
      id TEXT PRIMARY KEY,
      torrent_id TEXT NOT NULL REFERENCES torrents(id) ON DELETE CASCADE,
      file_index INTEGER NOT NULL,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      size INTEGER NOT NULL,
      mime_type TEXT NOT NULL,
      media_type TEXT NOT NULL,
      is_selected INTEGER NOT NULL DEFAULT 1,
      downloaded_bytes INTEGER NOT NULL DEFAULT 0,
      UNIQUE(torrent_id, file_index)
    );

    CREATE TABLE IF NOT EXISTS watch_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      torrent_id TEXT NOT NULL,
      file_index INTEGER NOT NULL,
      file_name TEXT NOT NULL,
      torrent_name TEXT NOT NULL,
      position_seconds REAL NOT NULL DEFAULT 0,
      duration_seconds REAL NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      last_watched_at INTEGER NOT NULL,
      UNIQUE(torrent_id, file_index)
    );

    CREATE TABLE IF NOT EXISTS library_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      torrent_id TEXT NOT NULL,
      file_index INTEGER NOT NULL,
      title TEXT NOT NULL,
      media_type TEXT NOT NULL,
      is_favorite INTEGER NOT NULL DEFAULT 0,
      added_at INTEGER NOT NULL,
      UNIQUE(torrent_id, file_index)
    );

    CREATE TABLE IF NOT EXISTS downloads (
      id TEXT PRIMARY KEY,
      torrent_id TEXT NOT NULL,
      file_index INTEGER,
      file_name TEXT NOT NULL,
      destination_path TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      bytes_transferred INTEGER NOT NULL DEFAULT 0,
      total_bytes INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      completed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_watch_history_recent ON watch_history(last_watched_at DESC);
    CREATE INDEX IF NOT EXISTS idx_torrent_files_tid ON torrent_files(torrent_id);
  `);
}
