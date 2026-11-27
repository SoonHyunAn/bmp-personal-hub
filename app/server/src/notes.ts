/**
 * 메모장·캘린더(이 PC 의 SQLite) — 공개판에서 가계부(Supabase) 연동을 뺀 대신 같은 주소(/api/lg/memos·/api/lg/calendar)를 로컬로 둔다.
 * 화면 계약은 원본과 같다: 메모 version 이 맞을 때만 고침(409), 지우기는 휴지통(deleted_at), 일정 반복은 daily·weekly·monthly·yearly.
 */
import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { db, now } from "./db.js";
import { HttpError } from "./fsguard.js";
import { whoOf } from "./profiles.js";

db.exec(`
CREATE TABLE IF NOT EXISTS memos (
  id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT 'yellow',
  pinned INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL, start_time TEXT, end_time TEXT,
  location TEXT, description TEXT, recurrence TEXT, recur_until TEXT, created_at TEXT NOT NULL);
`);

const D = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const COLORS = ["yellow", "green", "blue", "pink", "gray"];
type Memo = { id: string; title: string; body: string; color: string; pinned: number | boolean; version: number; created_at: string; updated_at: string; deleted_at: string | null };
const memoOut = (m: Memo | undefined) => (m ? { ...m, pinned: !!m.pinned } : m);
const getMemo = (id: string) => db.prepare("SELECT * FROM memos WHERE id = ?").get(id) as Memo | undefined;

type Ev = { id?: string; title: string; start_date: string; end_date: string; start_time?: string | null; end_time?: string | null; location?: string | null; description?: string | null; recurrence?: string | null; recur_until?: string | null };
const getEv = (id: string) => db.prepare("SELECT * FROM calendar_events WHERE id = ?").get(id) as Ev | undefined;
const checkEv = (b: Ev) => {
  if (!b.title?.trim()) throw new HttpError(400, "일정 이름을 적어 주세요.");
  if (!D.test(b.start_date) || !D.test(b.end_date || b.start_date)) throw new HttpError(400, "날짜가 올바르지 않습니다.");
  const t = (v?: string | null) => (v && /^\d{2}:\d{2}$/.test(v) ? v : null);
  return { title: b.title.trim(), start_date: b.start_date, end_date: b.end_date && b.end_date >= b.start_date ? b.end_date : b.start_date, start_time: t(b.start_time), end_time: t(b.end_time), location: b.location?.trim() || null, description: b.description?.trim() || null, recurrence: ["daily", "weekly", "monthly", "yearly"].includes(b.recurrence ?? "") ? b.recurrence! : null, recur_until: b.recur_until && D.test(b.recur_until) ? b.recur_until : null };
};
/** 기간에 걸친 일정 + 반복 일정(펼치기는 화면이 한다 — 원본과 같음) */
const eventsIn = (from: string, to: string) => db.prepare("SELECT * FROM calendar_events WHERE (start_date <= ? AND end_date >= ?) OR recurrence IS NOT NULL ORDER BY start_date").all(to, from) as Ev[];

/** 오늘 일정(브리핑) — 반복 일정은 빼고 기간에 걸친 것만 */
export function todayEvents() {
  const t = ymd(new Date());
  return db.prepare("SELECT id, title, start_time FROM calendar_events WHERE start_date <= ? AND end_date >= ? ORDER BY start_time IS NOT NULL, start_time").all(t, t) as { id: string; title: string; start_time: string | null }[];
}

function insertEv(e: ReturnType<typeof checkEv>) {
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO calendar_events (id, title, start_date, end_date, start_time, end_time, location, description, recurrence, recur_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, e.title, e.start_date, e.end_date, e.start_time, e.end_time, e.location, e.description, e.recurrence, e.recur_until, now());
  return getEv(id);
}

export function registerNotes(app: FastifyInstance) {
  // ── 메모장
  app.get<{ Querystring: { q?: string; trash?: string } }>("/api/lg/memos", async (req) => {
    const rows = (db.prepare(`SELECT * FROM memos WHERE deleted_at IS ${req.query.trash ? "NOT NULL" : "NULL"} ORDER BY pinned DESC, updated_at DESC LIMIT 500`).all() as Memo[]).map((m) => memoOut(m)!);
    const q = req.query.q?.trim();
    return q ? rows.filter((r) => `${r.title} ${r.body}`.includes(q)) : rows;
  });
  app.post<{ Body: { title?: string; body: string; color?: string; pinned?: boolean } }>("/api/lg/memos", async (req) => {
    if (!req.body.body?.trim() && !req.body.title?.trim()) throw new HttpError(400, "내용을 적어 주세요.");
    const id = crypto.randomUUID(), t = now();
    db.prepare("INSERT INTO memos (id, title, body, color, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, req.body.title?.trim() ?? "", req.body.body ?? "", COLORS.includes(req.body.color ?? "") ? req.body.color! : "yellow", req.body.pinned ? 1 : 0, t, t);
    return memoOut(getMemo(id));
  });
  app.patch<{ Params: { id: string }; Body: { title?: string; body?: string; color?: string; pinned?: boolean; version: number; restore?: boolean } }>("/api/lg/memos/:id", async (req) => {
    const cur = getMemo(req.params.id);
    // 읽었을 때의 version 이 그대로일 때만(다른 기기에서 그새 고쳤으면 알려 줌)
    if (!cur || cur.version !== Number(req.body.version)) throw new HttpError(409, "다른 곳에서 이 메모를 그새 고쳤습니다. 다시 열어 주세요.");
    const b = req.body;
    db.prepare("UPDATE memos SET title = ?, body = ?, pinned = ?, color = ?, deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?").run(
      b.title ?? cur.title, b.body ?? cur.body, b.pinned === undefined ? (cur.pinned ? 1 : 0) : b.pinned ? 1 : 0,
      b.color && COLORS.includes(b.color) ? b.color : cur.color, b.restore ? null : cur.deleted_at, now(), cur.id);
    return memoOut(getMemo(cur.id));
  });
  app.delete<{ Params: { id: string }; Querystring: { forever?: string } }>("/api/lg/memos/:id", async (req) => {
    if (req.query.forever) db.prepare("DELETE FROM memos WHERE id = ? AND deleted_at IS NOT NULL").run(req.params.id);
    else db.prepare("UPDATE memos SET deleted_at = ? WHERE id = ?").run(now(), req.params.id);
    return { ok: true };
  });

  // ── 캘린더 (+ BMP 할 일 기한을 같은 달력에)
  app.get<{ Querystring: { from: string; to: string } }>("/api/lg/calendar", async (req) => {
    const { from, to } = req.query;
    if (!D.test(from ?? "") || !D.test(to ?? "")) throw new HttpError(400, "기간이 올바르지 않습니다.");
    const todos = db.prepare("SELECT id, text, due FROM todos WHERE owner = ? AND done_at IS NULL AND due IS NOT NULL AND substr(due, 1, 10) BETWEEN ? AND ?").all(whoOf(req), from, to) as { id: number; text: string; due: string }[];
    return { events: eventsIn(from, to), spend: {}, bmp: todos.map((t) => ({ kind: "todo", id: t.id, title: t.text, date: t.due.slice(0, 10) })) };
  });
  app.post<{ Body: Ev }>("/api/lg/calendar", async (req) => insertEv(checkEv(req.body)));
  app.patch<{ Params: { id: string }; Body: Ev }>("/api/lg/calendar/:id", async (req) => {
    if (!getEv(req.params.id)) throw new HttpError(404, "일정을 찾을 수 없습니다.");
    const e = checkEv(req.body);
    db.prepare("UPDATE calendar_events SET title = ?, start_date = ?, end_date = ?, start_time = ?, end_time = ?, location = ?, description = ?, recurrence = ?, recur_until = ? WHERE id = ?")
      .run(e.title, e.start_date, e.end_date, e.start_time, e.end_time, e.location, e.description, e.recurrence, e.recur_until, req.params.id);
    return getEv(req.params.id);
  });
  app.delete<{ Params: { id: string } }>("/api/lg/calendar/:id", async (req) => { db.prepare("DELETE FROM calendar_events WHERE id = ?").run(req.params.id); return { ok: true }; });
  /** 할 일 → 캘린더 일정 */
  app.post<{ Params: { id: string } }>("/api/lg/calendar/from-todo/:id", async (req) => {
    const t = db.prepare("SELECT text, due FROM todos WHERE id = ? AND owner = ?").get(Number(req.params.id), whoOf(req)) as { text: string; due: string | null } | undefined;
    if (!t) throw new HttpError(404, "할 일을 찾을 수 없습니다.");
    const day = (t.due ?? ymd(new Date())).slice(0, 10);
    return insertEv({ title: t.text.slice(0, 200), start_date: day, end_date: day, start_time: null, end_time: null, location: null, description: "BMP 할 일에서", recurrence: null, recur_until: null });
  });
}
