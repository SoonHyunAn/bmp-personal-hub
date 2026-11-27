/* ─── .ics(iCalendar) 읽기 ───
 * 구글 캘린더(설정 → 가져오기/내보내기 → 내보내기: zip 안의 .ics), 네이버 캘린더(환경설정 → 캘린더 내보내기: .ics),
 * 애플·아웃룩 캘린더가 내보내는 공통 형식.
 * 지원: 종일·시간 일정, 여러 날 일정, TZID·UTC 시각(→ 이 기기 시간대), 반복 FREQ=DAILY/WEEKLY/MONTHLY/YEARLY (INTERVAL=1, UNTIL·COUNT)
 * 단순화: 그 밖의 반복 규칙(격주·여러 요일 등)은 첫 일정만, 반복 중 고친 회차(RECURRENCE-ID)·뺀 날(EXDATE)은 무시 → 개수를 알려 준다 */

import type { Recurrence, Reminder } from "./calendar";
export type { Recurrence };

export interface ParsedEvent {
  source_id: string;
  title: string;
  start_date: string;
  end_date: string;
  start_time: string | null;
  end_time: string | null;
  location: string | null;
  description: string | null;
  recurrence: Recurrence | null;
  recur_until: string | null;
}

export interface ParseResult {
  calendarName: string | null;
  events: ParsedEvent[];
  /** 반복 규칙을 다 못 옮기고 첫 일정만 넣은 수 */
  simplified: number;
  /** 넣지 않은 것: 취소된 일정 · 반복 중 고친 회차 · 날짜 없는 것 */
  skipped: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** 줄 접기 풀기: 공백·탭으로 시작하는 줄은 앞 줄에 이어 붙인다 */
function unfold(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
}

function unescapeText(v: string): string {
  return v
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function parseLine(line: string): Prop | null {
  // 이름;파라미터=값;...:값  (파라미터 값의 따옴표 안 콜론은 건너뜀)
  let i = 0;
  let quoted = false;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ":" && !quoted) break;
  }
  if (i >= line.length) return null;
  const [name, ...rawParams] = line.slice(0, i).split(";");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
}

/** 그 시간대의 벽시계 시각 → UTC 밀리초 */
function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(guess)).map((p) => [p.type, p.value]),
    );
    const asTz = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
    );
    return guess - (asTz - guess);
  } catch {
    // 모르는 시간대면 벽시계 시각 그대로 (이 기기 시각으로 본다 — UTC 로 보면 한국에선 9시간 밀렸다)
    return new Date(y, mo - 1, d, h, mi).getTime();
  }
}

/** DTSTART/DTEND → 이 기기 기준 날짜·시각. 종일이면 time = null */
function readDate(p: Prop): { date: string; time: string | null } | null {
  const v = p.value.trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, hh, mi, , z] = m;
  // 20260231 같은 없는 날짜는 일정 전체를 건너뛴다 (DB 저장에서 묶음째 실패했다)
  const real = new Date(Date.UTC(+y, +mo - 1, +d));
  if (real.getUTCMonth() !== +mo - 1 || real.getUTCDate() !== +d) return null;
  if (hh && (+hh > 23 || +mi > 59)) return null;
  if (!hh || p.params.VALUE === "DATE") return { date: `${y}-${mo}-${d}`, time: null };
  const tz = p.params.TZID;
  if (!z && !tz) return { date: `${y}-${mo}-${d}`, time: `${hh}:${mi}` }; // 떠 있는 시각 = 그대로
  const utc = z ? Date.UTC(+y, +mo - 1, +d, +hh, +mi) : zonedToUtc(+y, +mo, +d, +hh, +mi, tz!);
  const local = new Date(utc);
  return {
    date: `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`,
    time: `${pad(local.getHours())}:${pad(local.getMinutes())}`,
  };
}

const FREQ: Record<string, Recurrence> = {
  DAILY: "daily",
  WEEKLY: "weekly",
  MONTHLY: "monthly",
  YEARLY: "yearly",
};

/** COUNT 회 반복의 마지막 날 */
function untilFromCount(start: string, rec: Recurrence, count: number): string {
  const n = Math.max(0, count - 1);
  if (rec === "daily") return addDays(start, n);
  if (rec === "weekly") return addDays(start, n * 7);
  const [y, m, d] = start.split("-").map(Number);
  const months = rec === "monthly" ? n : n * 12;
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}

function readRule(
  rule: string,
  start: string,
): { recurrence: Recurrence | null; until: string | null; simplified: boolean } {
  const parts = Object.fromEntries(rule.split(";").map((kv) => kv.split("=") as [string, string]));
  const rec = FREQ[(parts.FREQ ?? "").toUpperCase()];
  if (!rec) return { recurrence: null, until: null, simplified: true };
  const interval = Number(parts.INTERVAL ?? 1);
  // 여러 요일·여러 날·n번째 요일 같은 규칙은 그대로 옮기지 못한다 (주간 반복의 BYDAY 한 요일은 시작 요일과 같으면 그대로)
  const extra = Object.keys(parts).filter(
    (k) =>
      !["FREQ", "INTERVAL", "UNTIL", "COUNT", "WKST", "BYDAY", "BYMONTHDAY", "BYMONTH"].includes(k),
  );
  const byDayMany = parts.BYDAY && (rec !== "weekly" || parts.BYDAY.includes(","));
  const byMonthDayMany = parts.BYMONTHDAY && parts.BYMONTHDAY.includes(",");
  // BYMONTHDAY 가 시작일과 다르면(말일 -1 등) 매월 같은 날 반복으로 옮길 수 없다
  const startDay = Number(start.slice(8, 10));
  const byMonthDayOther = parts.BYMONTHDAY && Number(parts.BYMONTHDAY) !== startDay;
  const count = parts.COUNT !== undefined ? Number(parts.COUNT) : null;
  const badCount = count !== null && (!Number.isInteger(count) || count < 1);
  if (interval !== 1 || extra.length || byDayMany || byMonthDayMany || byMonthDayOther || badCount)
    return { recurrence: null, until: null, simplified: true };
  let until: string | null = null;
  if (parts.UNTIL) {
    const u = parts.UNTIL.match(/^(\d{4})(\d{2})(\d{2})/);
    if (u) until = `${u[1]}-${u[2]}-${u[3]}`;
  } else if (count !== null) until = untilFromCount(start, rec, count);
  return { recurrence: rec, until, simplified: false };
}

export function parseIcs(text: string): ParseResult {
  const lines = unfold(text);
  let calendarName: string | null = null;
  const events: ParsedEvent[] = [];
  let simplified = 0;
  let skipped = 0;
  let cur: Prop[] | null = null;
  let depth = 0; // VEVENT 안의 VALARM 같은 하위 블록 건너뛰기

  for (const line of lines) {
    if (!line.trim()) continue;
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === "BEGIN" && p.value.toUpperCase() === "VEVENT") {
      cur = [];
      depth = 0;
      continue;
    }
    if (cur && p.name === "BEGIN") {
      depth++;
      continue;
    }
    if (cur && p.name === "END" && p.value.toUpperCase() !== "VEVENT") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (cur && p.name === "END") {
      const got = (n: string) => cur!.find((x) => x.name === n);
      const start = got("DTSTART") ? readDate(got("DTSTART")!) : null;
      if (
        !start ||
        got("RECURRENCE-ID") ||
        (got("STATUS")?.value ?? "").toUpperCase() === "CANCELLED"
      ) {
        skipped++;
        cur = null;
        continue;
      }
      const endProp = got("DTEND");
      const end = endProp ? readDate(endProp) : null;
      let endDate = start.date;
      let endTime: string | null = null;
      if (end) {
        // 종일 일정의 DTEND 는 다음 날(포함 안 함)
        if (!start.time && !end.time)
          endDate = addDays(end.date, -1) < start.date ? start.date : addDays(end.date, -1);
        else {
          endDate = end.date < start.date ? start.date : end.date;
          endTime = end.time;
          // 자정에 끝나는 시간 일정은 전날까지
          if (end.time === "00:00" && end.date > start.date) {
            endDate = addDays(end.date, -1);
            endTime = null;
          }
        }
      }
      const rule = got("RRULE")
        ? readRule(got("RRULE")!.value, start.date)
        : { recurrence: null, until: null, simplified: false };
      if (rule.simplified) simplified++;
      if (got("EXDATE")) simplified++;
      const title = unescapeText(got("SUMMARY")?.value ?? "") || "(제목 없음)";
      const uid = got("UID")?.value.trim() || `${title}@${start.date}${start.time ?? ""}`;
      events.push({
        source_id: uid,
        title: title.slice(0, 200),
        start_date: start.date,
        end_date: endDate,
        start_time: start.time,
        end_time: start.time ? endTime : null,
        location: unescapeText(got("LOCATION")?.value ?? "") || null,
        description: unescapeText(got("DESCRIPTION")?.value ?? "").slice(0, 2000) || null,
        recurrence: rule.recurrence,
        recur_until: rule.until,
      });
      cur = null;
      continue;
    }
    if (cur) {
      if (depth === 0) cur.push(p);
    } else if (p.name === "X-WR-CALNAME") calendarName = unescapeText(p.value) || null;
  }
  return { calendarName, events, simplified, skipped };
}

/* ─── .ics 쓰기 (이 캘린더 → 구글·네이버 캘린더로 가져가기) ─── */

export interface ExportEvent {
  id: string;
  title: string;
  start_date: string;
  end_date: string;
  start_time: string | null;
  end_time: string | null;
  location: string | null;
  description: string | null;
  recurrence: Recurrence | null;
  recur_until: string | null;
  reminders?: Reminder[] | null;
}

const escapeText = (v: string) =>
  v.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const compact = (date: string) => date.replace(/-/g, "");

/** 75바이트가 넘는 줄은 접는다 (RFC 5545) */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const b = new TextEncoder().encode(ch).length;
    if (bytes + b > 73) {
      out.push(cur);
      cur = " ";
      bytes = 1;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join("\r\n");
}

const RRULE: Record<Recurrence, string> = {
  daily: "DAILY",
  weekly: "WEEKLY",
  monthly: "MONTHLY",
  yearly: "YEARLY",
};

/** 일정 → .ics 글자. 시각은 한국 시간(TZID=Asia/Seoul), 종일 일정의 끝(DTEND)은 다음 날, 알림은 VALARM 으로 */
export function toIcs(events: ExportEvent[], calendarName: string, now = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//very-simple-ledger//calendar//KO",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escapeText(calendarName)}`,
    "X-WR-TIMEZONE:Asia/Seoul",
  ];
  const nextDay = (d: string) => {
    const [y, m, day] = d.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1, day + 1));
    return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, "0")}${String(t.getUTCDate()).padStart(2, "0")}`;
  };
  for (const e of events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${e.id}@very-simple-ledger`,
      `DTSTAMP:${stamp}`,
      `SUMMARY:${escapeText(e.title)}`,
    );
    if (e.start_time) {
      lines.push(
        `DTSTART;TZID=Asia/Seoul:${compact(e.start_date)}T${e.start_time.replace(":", "")}00`,
      );
      lines.push(
        `DTEND;TZID=Asia/Seoul:${compact(e.end_date)}T${(e.end_time ?? e.start_time).replace(":", "")}00`,
      );
    } else {
      lines.push(
        `DTSTART;VALUE=DATE:${compact(e.start_date)}`,
        `DTEND;VALUE=DATE:${nextDay(e.end_date)}`,
      );
    }
    // UNTIL 은 DTSTART 와 같은 형식이어야 한다 (RFC 5545): 시간 일정은 UTC 시각 — 한국 시간 그날 23:59:59 = 14:59:59Z
    const until = e.recur_until
      ? e.start_time
        ? `${compact(e.recur_until)}T145959Z`
        : compact(e.recur_until)
      : "";
    if (e.recurrence)
      lines.push(`RRULE:FREQ=${RRULE[e.recurrence]}${until ? `;UNTIL=${until}` : ""}`);
    if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`);
    if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
    for (const r of e.reminders ?? []) {
      // 종일 일정 시작 알림은 그날 오전 9시 기준 → 0시 기준으로 9시간 당김
      const minutes = !e.start_time && r.anchor === "start" ? r.minutes - 540 : r.minutes;
      const sign = minutes >= 0 ? "-" : "";
      lines.push(
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        `DESCRIPTION:${escapeText(e.title)}`,
        `TRIGGER${r.anchor === "end" ? ";RELATED=END" : ""}:${sign}PT${Math.abs(minutes)}M`,
        "END:VALARM",
      );
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
