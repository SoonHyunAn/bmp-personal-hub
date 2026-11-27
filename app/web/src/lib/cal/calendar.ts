// 캘린더 일정 계산 (앱과 Edge Function 공용): 반복 펼치기 · 알림 시각
// 앱은 src/lib/calendar-events.ts 에서 다시 내보내 쓰고, event-reminders 함수는 알림 보낼 때 쓴다

export type Recurrence = "daily" | "weekly" | "monthly" | "yearly";

/** 알림: 시작(또는 끝) 몇 분 전. 종일 일정의 시작은 그날 오전 9시, 끝은 끝나는 날 다음 날 0시로 본다 */
export interface Reminder {
  anchor: "start" | "end";
  minutes: number;
}

export interface EventTiming {
  id: string;
  title: string;
  start_date: string;
  end_date: string;
  start_time: string | null;
  end_time: string | null;
  recurrence: Recurrence | null;
  recur_until: string | null;
  reminders?: Reminder[] | null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const toUTC = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return Date.UTC(y, m - 1, day);
};
const fromUTC = (t: number) => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const DAY = 86_400_000;
export const addDays = (date: string, n: number) => fromUTC(toUTC(date) + n * DAY);
export const daysBetween = (a: string, b: string) => Math.round((toUTC(b) - toUTC(a)) / DAY);

/** n번째 반복의 시작일 (그 달에 없는 날이면 null — 31일 매월 반복은 30일까지인 달을 건너뜀) */
function nthStart(start: string, rec: Recurrence, n: number): string | null {
  if (rec === "daily") return addDays(start, n);
  if (rec === "weekly") return addDays(start, n * 7);
  const [y, m, d] = start.split("-").map(Number);
  const months = rec === "monthly" ? n : n * 12;
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  if (d > last) return null;
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(d)}`;
}

/** 회차 사이 최대 일수 (앞부분 건너뛸 때 필요한 회차를 빠뜨리지 않게 큰 쪽으로) */
const STEP_DAYS: Record<Recurrence, number> = { daily: 1, weekly: 7, monthly: 31, yearly: 366 };

export interface Occurrence<E> {
  event: E;
  start: string;
  end: string;
}

/** from~to 와 겹치는 일정 회차 (반복은 펼침) */
export function expandOccurrences<E extends EventTiming>(
  events: E[],
  from: string,
  to: string,
): Occurrence<E>[] {
  const out: Occurrence<E>[] = [];
  for (const e of events) {
    const span = Math.max(0, daysBetween(e.start_date, e.end_date));
    if (!e.recurrence) {
      if (e.start_date <= to && e.end_date >= from)
        out.push({ event: e, start: e.start_date, end: e.end_date });
      continue;
    }
    const skip = Math.max(
      0,
      Math.floor((daysBetween(e.start_date, from) - span) / STEP_DAYS[e.recurrence]) - 1,
    );
    for (let n = skip; n < skip + 400; n++) {
      const s = nthStart(e.start_date, e.recurrence, n);
      if (s === null) continue;
      if (s > to || (e.recur_until && s > e.recur_until)) break;
      const end = addDays(s, span);
      if (end >= from) out.push({ event: e, start: s, end });
    }
  }
  return out.sort(
    (a, b) =>
      a.start.localeCompare(b.start) ||
      daysBetween(b.start, b.end) - daysBetween(a.start, a.end) ||
      (a.event.start_time ?? "").localeCompare(b.event.start_time ?? ""),
  );
}

/* ─── 알림 ─── */

/** 고를 수 있는 알림 (종일 일정은 시간 단위 알림 대신 날 단위만) */
export const REMINDER_PRESETS: { reminder: Reminder; timedOnly?: boolean }[] = [
  { reminder: { anchor: "start", minutes: 7 * 1440 } },
  { reminder: { anchor: "start", minutes: 3 * 1440 } },
  { reminder: { anchor: "start", minutes: 1440 } },
  { reminder: { anchor: "start", minutes: 0 } },
  { reminder: { anchor: "start", minutes: 180 }, timedOnly: true },
  { reminder: { anchor: "start", minutes: 60 }, timedOnly: true },
  { reminder: { anchor: "start", minutes: 30 }, timedOnly: true },
  { reminder: { anchor: "start", minutes: 10 }, timedOnly: true },
  { reminder: { anchor: "end", minutes: 60 }, timedOnly: true },
];

/** 알림 최대 몇 분 전까지 (30일) */
export const REMINDER_MAX_MINUTES = 30 * 1440;

export const sameReminder = (a: Reminder, b: Reminder) =>
  a.anchor === b.anchor && a.minutes === b.minutes;

const amountText = (m: number) =>
  m % 10080 === 0
    ? `${m / 10080}주일`
    : m % 1440 === 0
      ? `${m / 1440}일`
      : m % 60 === 0
        ? `${m / 60}시간`
        : `${m}분`;

/** 알림 이름: "1주일 전", "하루 전", "3시간 전", "끝나기 1시간 전", 종일 일정은 "전날 아침 9시"처럼 */
export function reminderLabel(r: Reminder, allDay: boolean): string {
  if (r.anchor === "end") return r.minutes === 0 ? "끝날 때" : `끝나기 ${amountText(r.minutes)} 전`;
  if (r.minutes === 0) return allDay ? "당일 아침 9시" : "시작할 때";
  if (r.minutes === 1440) return allDay ? "전날 아침 9시" : "하루 전";
  const base = `${amountText(r.minutes)} 전`;
  return allDay && r.minutes % 1440 === 0 ? `${base} 아침 9시` : base;
}

export function sortReminders(list: Reminder[]): Reminder[] {
  return [...list].sort((a, b) =>
    a.anchor === b.anchor ? b.minutes - a.minutes : a.anchor === "start" ? -1 : 1,
  );
}

const KST_OFFSET = 9 * 60 * 60 * 1000;
/** 한국 시각 YYYY-MM-DD HH:MM → UTC 밀리초 */
function kstMs(date: string, time: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mi] = time.split(":").map(Number);
  return Date.UTC(y, m - 1, d, hh, mi) - KST_OFFSET;
}

/** 그 회차에서 알림이 울릴 시각 (UTC 밀리초) */
export function reminderFireAt(
  e: EventTiming,
  occ: { start: string; end: string },
  r: Reminder,
): number {
  let anchor: number;
  if (r.anchor === "start") anchor = kstMs(occ.start, e.start_time ?? "09:00");
  else if (e.start_time) anchor = kstMs(occ.end, e.end_time ?? e.start_time);
  else anchor = kstMs(addDays(occ.end, 1), "00:00");
  return anchor - r.minutes * 60_000;
}

export interface DueReminder<E> {
  event: E;
  start: string;
  end: string;
  reminder: Reminder;
  fireAt: number;
  /** 같은 알림을 두 번 보내지 않기 위한 열쇠 */
  key: string;
}

/** 지금 울려야 하는 알림: (now - lookbackMs, now] 사이에 울릴 시각이 든 것 */
export function dueReminders<E extends EventTiming>(
  events: E[],
  nowMs: number,
  lookbackMs: number,
): DueReminder<E>[] {
  const today = fromUTC(nowMs + KST_OFFSET);
  const occs = expandOccurrences(
    events.filter((e) => e.reminders && e.reminders.length > 0),
    addDays(today, -2),
    addDays(today, 31),
  );
  const out: DueReminder<E>[] = [];
  for (const o of occs) {
    for (const r of o.event.reminders ?? []) {
      const fireAt = reminderFireAt(o.event, o, r);
      if (fireAt > nowMs - lookbackMs && fireAt <= nowMs) {
        out.push({
          ...o,
          reminder: r,
          fireAt,
          key: `${o.event.id}|${o.start}|${r.anchor}|${r.minutes}`,
        });
      }
    }
  }
  return out;
}

/** 알림 내용: "오늘 15:00 회의", "내일 제주 여행 (10/23~10/25)" */
export function reminderMessage(
  d: { event: EventTiming; start: string; end: string; reminder: Reminder },
  nowMs: number,
): { title: string; body: string } {
  const today = fromUTC(nowMs + KST_OFFSET);
  const diff = daysBetween(today, d.start);
  const when =
    diff === 0
      ? "오늘"
      : diff === 1
        ? "내일"
        : diff === 2
          ? "모레"
          : diff > 0
            ? `${diff}일 뒤`
            : `${Number(d.start.slice(5, 7))}/${Number(d.start.slice(8, 10))}`;
  const time = d.event.start_time ? ` ${d.event.start_time}` : "";
  const range =
    d.start !== d.end
      ? ` (${Number(d.start.slice(5, 7))}/${Number(d.start.slice(8, 10))}~${Number(d.end.slice(5, 7))}/${Number(d.end.slice(8, 10))})`
      : "";
  if (d.reminder.anchor === "end")
    return {
      title: `⏰ ${d.event.title}`,
      body: `${d.event.end_time ? `${d.event.end_time}에 ` : ""}끝나요${range}`,
    };
  return { title: `📅 ${d.event.title}`, body: `${when}${time}${range}` };
}
