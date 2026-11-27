import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";

export const db = new DatabaseSync(path.join(config.dataDir, "bmp.sqlite"));
// busy_timeout: 메일 동기화·기록 읽기·수집이 동시에 쓰면 바로 "database is locked" 로 실패하던 것을 최대 10초 기다리게 한다.
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 10000;");

const SCHEMA_VERSION = 2;

const migrations: Record<number, string> = {
  1: `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE project_meta (
    name TEXT PRIMARY KEY, status TEXT, hidden INTEGER NOT NULL DEFAULT 0,
    sort INTEGER, tags TEXT, docs_root TEXT);
  CREATE TABLE deployments (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, env TEXT NOT NULL,
    url TEXT, host TEXT, version TEXT, deployed_at TEXT, note TEXT);
  CREATE TABLE discussions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, title TEXT NOT NULL, body TEXT,
    author TEXT NOT NULL DEFAULT 'me', status TEXT NOT NULL DEFAULT 'open', decision TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE discussion_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    discussion_id INTEGER NOT NULL REFERENCES discussions(id) ON DELETE CASCADE,
    author TEXT NOT NULL DEFAULT 'me', body TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT,
    link TEXT, dedupe TEXT UNIQUE, read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
  CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, link TEXT);
  CREATE TABLE file_ops (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, op TEXT NOT NULL, detail TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE mail_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, address TEXT NOT NULL, color TEXT,
    imap_host TEXT NOT NULL, imap_port INTEGER NOT NULL, imap_secure INTEGER NOT NULL,
    smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL, smtp_secure INTEGER NOT NULL,
    username TEXT NOT NULL, secret_enc TEXT NOT NULL, signature TEXT,
    sync_enabled INTEGER NOT NULL DEFAULT 1, last_sync TEXT, last_error TEXT);
  CREATE TABLE mail_folders (
    account_id INTEGER NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
    path TEXT NOT NULL, name TEXT NOT NULL, special_use TEXT, unread INTEGER, total INTEGER,
    PRIMARY KEY (account_id, path));
  CREATE TABLE mail_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
    folder TEXT NOT NULL, uid INTEGER NOT NULL, message_id TEXT, in_reply_to TEXT,
    from_name TEXT, from_addr TEXT, to_addrs TEXT, subject TEXT, snippet TEXT, date TEXT,
    seen INTEGER NOT NULL DEFAULT 0, flagged INTEGER NOT NULL DEFAULT 0, has_attach INTEGER NOT NULL DEFAULT 0,
    body_text TEXT, project TEXT, rule_checked INTEGER NOT NULL DEFAULT 0,
    UNIQUE (account_id, folder, uid));
  CREATE INDEX mail_messages_date ON mail_messages(date DESC);
  CREATE TABLE mail_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT, natural_text TEXT NOT NULL, condition TEXT NOT NULL,
    action TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, applied_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL);
  CREATE TABLE collector_runs (
    name TEXT PRIMARY KEY, last_run TEXT, last_ok TEXT, last_error TEXT, interval_min INTEGER, paused INTEGER NOT NULL DEFAULT 0);
  `,
  // 2: 원본(개발자판) 프로젝트 표 열 — 공개판에서는 안 쓰지만 스키마 버전을 맞추려고 남김(빈 표, 무해)
  2: `
  ALTER TABLE project_meta ADD COLUMN display_name TEXT;
  ALTER TABLE project_meta ADD COLUMN description TEXT;
  ALTER TABLE project_meta ADD COLUMN stack TEXT;
  ALTER TABLE project_meta ADD COLUMN agents TEXT;
  ALTER TABLE project_meta ADD COLUMN char_name TEXT;
  ALTER TABLE project_meta ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
  `,
};

function migrate() {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)");
  const row = db.prepare("SELECT v FROM schema_version").get() as { v: number } | undefined;
  let v = row?.v ?? 0;
  while (v < SCHEMA_VERSION) {
    v += 1;
    db.exec("BEGIN");
    try {
      db.exec(migrations[v]);
      db.exec("DELETE FROM schema_version");
      db.prepare("INSERT INTO schema_version (v) VALUES (?)").run(v);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}
migrate();

export const now = () => new Date().toISOString();

export function getSetting<T>(key: string, fallback: T): T {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : fallback;
}

export function setSetting(key: string, value: unknown) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, JSON.stringify(value));
}
