/**
 * 캘린더·메모 저장소 — 서버(이 PC 의 SQLite) /api/lg/memos · /api/lg/calendar. 가계부 앱 연동은 공개판에서 뺐다.
 */
import { api } from "../../api";
import { expandOccurrences as expandShared, type Recurrence } from "./calendar";
import type { ParsedEvent } from "./ics";

// ───────── 메모
export type MemoColor = "yellow" | "green" | "blue" | "pink" | "gray";
export interface Memo { id: string; title: string; body: string; pinned: boolean; color: MemoColor; version: number; deleted_at: string | null; created_at: string; updated_at: string }
export type MemoDraft = Pick<Memo, "title" | "body" | "pinned" | "color">;

export const memoTitle = (m: Pick<Memo, "title" | "body">) => m.title.trim() || m.body.trim().split("\n")[0].slice(0, 40) || "빈 메모";
/** 고정한 메모 먼저, 그다음 최근 수정 순 */
export const sortMemos = <T extends Pick<Memo, "pinned" | "updated_at">>(list: T[]) => [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at));
/** 제목·본문에 검색어가 모두 들어 있는 메모(띄어쓰기로 여러 단어) */
export function searchMemos<T extends Pick<Memo, "title" | "body">>(list: T[], query: string): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? list.filter((m) => words.every((w) => `${m.title}\n${m.body}`.toLowerCase().includes(w))) : list;
}
const stamp = (iso: string) => new Date(iso).toLocaleString("ko-KR");
export const memosToMarkdown = (list: Memo[]) => list.map((m) => `## ${memoTitle(m)}\n_작성 ${stamp(m.created_at)}${m.updated_at !== m.created_at ? ` · 수정 ${stamp(m.updated_at)}` : ""}_\n\n${m.body.trim()}`).join("\n\n---\n\n");

export const loadMemos = () => api.get<Memo[]>("/api/lg/memos");
export const loadTrash = () => api.get<Memo[]>("/api/lg/memos?trash=1");
export const createMemo = (d: MemoDraft) => api.send<Memo>("POST", "/api/lg/memos", d);
/** 읽었을 때의 version 을 같이 보낸다 — 그새 다른 곳에서 고쳤으면 서버가 409 로 알려 준다 */
export const updateMemo = (base: Memo, d: MemoDraft) => api.send<Memo>("PATCH", `/api/lg/memos/${base.id}`, { ...d, version: base.version });
export const restoreMemo = (m: Memo) => api.send<Memo>("PATCH", `/api/lg/memos/${m.id}`, { restore: true, version: m.version });
export const trashMemo = (id: string) => api.send("DELETE", `/api/lg/memos/${id}`);
export const purgeMemo = (id: string) => api.send("DELETE", `/api/lg/memos/${id}?forever=1`);

// ───────── 일정
export interface CalendarEvent { id: string; title: string; start_date: string; end_date: string; start_time: string | null; end_time: string | null; location: string | null; description: string | null; recurrence: Recurrence | null; recur_until: string | null; source_name?: string | null; created_at: string }
export interface NewEvent { title: string; start_date: string; end_date?: string; start_time?: string | null; end_time?: string | null; recurrence?: Recurrence | null; location?: string | null; description?: string | null }
/** 캘린더 화면에 같이 보이는 BMP 할 일(기한 있는 것) */
export type BmpItem = { kind: string; id: number; title: string; date: string };

export const expandOccurrences = (events: CalendarEvent[], from: string, to: string) => expandShared(events, from, to);
export const loadCalendar = (from: string, to: string) => api.get<{ events: CalendarEvent[]; bmp: BmpItem[] }>(`/api/lg/calendar?from=${from}&to=${to}`);
const body = (e: NewEvent) => ({ ...e, end_date: e.end_date || e.start_date });
export const addEvent = (e: NewEvent) => api.send<CalendarEvent>("POST", "/api/lg/calendar", body(e));
export const updateEvent = (id: string, e: NewEvent) => api.send<CalendarEvent>("PATCH", `/api/lg/calendar/${id}`, body(e));
export const deleteEvent = (id: string) => api.send("DELETE", `/api/lg/calendar/${id}`);
export const todoToCalendar = (todoId: number) => api.send("POST", `/api/lg/calendar/from-todo/${todoId}`);
/** .ics 에서 읽은 일정을 하나씩 넣는다(같은 파일을 두 번 가져오면 두 번 들어간다) */
export async function importEvents(events: ParsedEvent[]) {
  let added = 0;
  for (const e of new Map(events.map((x) => [x.source_id, x])).values()) { await api.send("POST", "/api/lg/calendar", e); added++; }
  return added;
}
