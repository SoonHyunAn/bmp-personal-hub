import type { Recurrence } from "./ics";

/* ─── 일정 빠른 입력: 제목에 적은 날짜 · 시간 · 기간 · 반복 · @장소를 알아서 뽑는다 (구글 캘린더처럼) ───
 * 예: "내일 오후 3시 치과 @강남역" → 내일 15:00~16:00, 장소 강남역, 제목 "치과"
 *     "금요일 7시~9시 저녁 약속" → 이번 금요일 19:00~21:00
 *     "11/20~11/22 제주 여행" → 11/20~11/22 종일
 *     "매주 월요일 9시 운동 1시간 반" → 다음 월요일 09:00~10:30, 매주
 * 알아본 글자는 제목에서 빼고, 무엇을 알아봤는지 parts 로 돌려준다 (화면에서 칩으로 보여 주고 하나씩 끌 수 있게) */

export type QuickKind = "date" | "time" | "repeat" | "place";

export interface QuickPart {
  kind: QuickKind;
  /** 제목에서 알아본 글자 */
  text: string;
}

export interface QuickParse {
  /** 알아본 글자를 뺀 제목 */
  title: string;
  startDate?: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  recurrence?: Recurrence;
  location?: string;
  parts: QuickPart[];
}

const DOW = "일월화수목금토";
const pad = (n: number) => String(n).padStart(2, "0");

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dow = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

function ymd(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** 연도 없는 날짜: 올해, 이미 지났으면 내년 */
function upcoming(today: string, m: number, d: number): string | null {
  const y = Number(today.slice(0, 4));
  const v = ymd(y, m, d);
  if (!v) return null;
  return v < today ? ymd(y + 1, m, d) : v;
}

/** 이번 주(월요일 시작)의 그 요일 / week = 1 다음 주 */
function weekday(today: string, target: number, week: number): string {
  const monday = addDays(today, -((dow(today) + 6) % 7));
  return addDays(monday, ((target + 6) % 7) + week * 7);
}

/** 요일만: 오늘 포함 다가오는 그 요일 */
function nextWeekday(today: string, target: number): string {
  return addDays(today, (target - dow(today) + 7) % 7);
}

/** "09:30" + 90분 → "11:00" (하루를 넘기면 23:59) */
export function addMinutes(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(":").map(Number);
  const t = Math.min(23 * 60 + 59, h * 60 + m + minutes);
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

const MERIDIEM = "(오전|오후|아침|점심|저녁|밤|새벽|낮)";
const HOUR = "(\\d{1,2})\\s*시(?:\\s*(\\d{1,2})\\s*분|\\s*(반))?";
const CLOCK = "(\\d{1,2}):(\\d{2})";

/** 오전/오후 없이 쓴 시각: 1~7시는 오후로 (예: "3시 회의" = 15시), 8~11시는 오전 */
function toHour(h: number, mer: string | undefined, fallbackPm?: boolean): number {
  if (mer === "오전" || mer === "아침" || mer === "새벽") return h === 12 ? 0 : h;
  if (mer === "오후" || mer === "저녁" || mer === "밤" || mer === "낮" || mer === "점심")
    return h < 12 ? h + 12 : h;
  if (fallbackPm !== undefined) return fallbackPm && h < 12 ? h + 12 : h;
  return h >= 1 && h <= 7 ? h + 12 : h;
}

interface Hit {
  index: number;
  text: string;
}

/** text 에서 re 가 처음 맞는 곳 (이미 쓴 자리 · 알아보지 말라고 한 자리는 건너뜀) */
function find(text: string, re: RegExp, used: boolean[]): (RegExpExecArray & Hit) | null {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  for (let m = g.exec(text); m; m = g.exec(text)) {
    const s = m.index;
    const e = s + m[0].length;
    if (m[0].trim() && !used.slice(s, e).some(Boolean)) return Object.assign(m, { text: m[0] });
    if (!m[0]) g.lastIndex++;
  }
  return null;
}

/** 낱말 경계: 앞은 시작·공백, 뒤는 공백·끝·조사 */
const B = "(?<=^|\\s)";
const E = "(?:에|에서|부터|까지)?(?=\\s|$)";

export function parseQuickAdd(
  input: string,
  today: string,
  /** 알아보지 말 글자 (칩에서 끈 것 — 제목에 그대로 남는다) */
  keep: readonly string[] = [],
): QuickParse {
  const text = input;
  const used = new Array<boolean>(text.length).fill(false);
  const blocked = new Array<boolean>(text.length).fill(false);
  for (const k of keep)
    for (let i = k ? text.indexOf(k) : -1; i >= 0; i = text.indexOf(k, i + 1))
      for (let j = i; j < i + k.length; j++) blocked[j] = true;
  const taken = used.map((_, i) => used[i] || blocked[i]);
  const parts: QuickPart[] = [];
  const out: QuickParse = { title: "", parts };
  const take = (kind: QuickKind, m: Hit) => {
    for (let i = m.index; i < m.index + m.text.length; i++) used[i] = taken[i] = true;
    const prev = parts.find((p) => p.kind === kind);
    if (prev) prev.text = `${prev.text} ${m.text.trim()}`;
    else parts.push({ kind, text: m.text.trim() });
  };

  /* ── 장소: @강남역 ── */
  {
    const m = find(text, /@\s*([^\s@][^@]*?)(?=\s+(?:\d|오늘|내일|모레|매)|$)/, taken);
    if (m) {
      out.location = m[1].trim();
      take("place", m);
    }
  }

  /* ── 반복 ── */
  let repeatDow: number | null = null;
  let repeatDay: number | null = null;
  {
    const m = find(
      text,
      new RegExp(
        `${B}(매일|매주|매월|매달|매년|매해)(?:\\s*([${DOW}])요일?|\\s*(\\d{1,2})일)?${E}`,
      ),
      taken,
    );
    if (m) {
      const k = m[1];
      out.recurrence =
        k === "매일"
          ? "daily"
          : k === "매주"
            ? "weekly"
            : k === "매년" || k === "매해"
              ? "yearly"
              : "monthly";
      if (m[2]) repeatDow = DOW.indexOf(m[2]);
      if (m[3]) repeatDay = Number(m[3]);
      take("repeat", m);
    }
  }

  /* ── 날짜 ── */
  {
    const md = "(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일";
    const slash = "(\\d{1,2})[/.](\\d{1,2})(?![\\d:])";
    const patterns: [RegExp, (m: RegExpExecArray) => [string | null, string?]][] = [
      // 11/20~11/22 · 11월 20일~22일 · 20일~22일 · 11월 20일부터 11월 22일까지
      [
        new RegExp(
          `${B}(?:${slash}|${md}|(\\d{1,2})\\s*일)\\s*(?:~|-|부터)\\s*(?:${slash}|${md}|(\\d{1,2})\\s*일)${E}`,
        ),
        (m) => {
          const y = today.slice(0, 7);
          const sm = Number(m[1] ?? m[3] ?? y.slice(5));
          const sd = Number(m[2] ?? m[4] ?? m[5]);
          const em = Number(m[6] ?? m[8] ?? sm);
          const ed = Number(m[7] ?? m[9] ?? m[10]);
          const s = upcoming(today, sm, sd);
          if (!s) return [null];
          let e = ymd(Number(s.slice(0, 4)), em, ed);
          if (e && e < s) e = ymd(Number(s.slice(0, 4)) + 1, em, ed);
          return [s, e ?? undefined];
        },
      ],
      [
        new RegExp(`${B}(\\d{4})[-./](\\d{1,2})[-./](\\d{1,2})${E}`),
        (m) => [ymd(+m[1], +m[2], +m[3])],
      ],
      [new RegExp(`${B}${md}${E}`), (m) => [upcoming(today, +m[1], +m[2])]],
      [new RegExp(`${B}${slash}${E}`), (m) => [upcoming(today, +m[1], +m[2])]],
      [
        new RegExp(`${B}(오늘|내일|모레|글피)${E}`),
        (m) => [addDays(today, ["오늘", "내일", "모레", "글피"].indexOf(m[1]))],
      ],
      [new RegExp(`${B}(\\d{1,3})\\s*일\\s*(?:후|뒤)${E}`), (m) => [addDays(today, +m[1])]],
      [
        new RegExp(`${B}(이번\\s*주|다음\\s*주|다다음\\s*주)\\s*([${DOW}])요일?${E}`),
        (m) => [
          weekday(
            today,
            DOW.indexOf(m[2]),
            m[1].startsWith("다다음") ? 2 : m[1].startsWith("다음") ? 1 : 0,
          ),
        ],
      ],
      [
        new RegExp(`${B}(이번\\s*주말|주말)${E}`),
        () => [weekday(today, 6, 0), weekday(today, 0, 0)],
      ],
      [new RegExp(`${B}다음\\s*주말${E}`), () => [weekday(today, 6, 1), weekday(today, 0, 1)]],
      [new RegExp(`${B}([${DOW}])요일${E}`), (m) => [nextWeekday(today, DOW.indexOf(m[1]))]],
      [
        new RegExp(`${B}(이번\\s*달|다음\\s*달)\\s*(\\d{1,2})\\s*일${E}`),
        (m) => {
          const y = Number(today.slice(0, 4));
          const mo = Number(today.slice(5, 7)) + (m[1].startsWith("다음") ? 1 : 0);
          return [ymd(mo > 12 ? y + 1 : y, mo > 12 ? 1 : mo, +m[2])];
        },
      ],
      // "20일 치과": 이번 달 20일 (지났으면 다음 달). "3일 동안" 은 기간이라 제외
      [
        new RegExp(`${B}(\\d{1,2})\\s*일(?!\\s*(?:동안|간|후|뒤))${E}`),
        (m) => {
          const y = Number(today.slice(0, 4));
          const mo = Number(today.slice(5, 7));
          const v = ymd(y, mo, +m[1]);
          if (v && v >= today) return [v];
          return [ymd(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, +m[1])];
        },
      ],
    ];
    for (const [re, fn] of patterns) {
      const m = find(text, re, taken);
      if (!m) continue;
      const [s, e] = fn(m);
      if (!s) continue;
      out.startDate = s;
      if (e) out.endDate = e;
      take("date", m);
      break;
    }
    // 기간: "3일 동안" · "2박 3일" · "3일간"
    const span = find(
      text,
      new RegExp(`${B}(?:(\\d{1,2})\\s*박\\s*)?(\\d{1,2})\\s*일\\s*(?:동안|간)?${E}`),
      taken,
    );
    if (span && (span[1] || /동안|간/.test(span[0]))) {
      const n = Number(span[2]);
      if (n >= 1 && n <= 60) {
        out.startDate ??= today;
        out.endDate = addDays(out.startDate, n - 1);
        take("date", span);
      }
    }
  }
  // 반복의 요일·날짜로 첫 날을 맞춘다 ("매주 월요일" → 다가오는 월요일)
  if (out.recurrence && !out.startDate) {
    if (repeatDow !== null) out.startDate = nextWeekday(today, repeatDow);
    else if (repeatDay !== null) {
      const y = Number(today.slice(0, 4));
      const mo = Number(today.slice(5, 7));
      const v = ymd(y, mo, repeatDay);
      out.startDate =
        v && v >= today
          ? v
          : (ymd(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, repeatDay) ?? undefined);
    }
  }

  /* ── 시간 ── */
  {
    const one = `(?:${MERIDIEM}\\s*)?(?:${HOUR}|${CLOCK})`;
    const range = find(
      text,
      new RegExp(
        `${B}${one}\\s*(?:~|-|부터)\\s*(?:${MERIDIEM}\\s*)?(?:${HOUR}|${CLOCK})(?:\\s*까지)?${E}`,
      ),
      taken,
    );
    const toTime = (
      mer: string | undefined,
      h?: string,
      mi?: string,
      half?: string,
      ch?: string,
      cm?: string,
      pm?: boolean,
    ) => {
      if (ch !== undefined) return `${pad(Math.min(23, +ch))}:${pad(Math.min(59, +(cm ?? 0)))}`;
      const hour = toHour(Number(h), mer, pm);
      return `${pad(Math.min(23, hour))}:${pad(half ? 30 : Math.min(59, Number(mi ?? 0)))}`;
    };
    if (range) {
      const s = toTime(range[1], range[2], range[3], range[4], range[5], range[6]);
      const sPm = Number(s.slice(0, 2)) >= 12;
      let e = toTime(
        range[7] ?? (range[1] ? range[1] : undefined),
        range[8],
        range[9],
        range[10],
        range[11],
        range[12],
        range[7] ? undefined : sPm,
      );
      if (e <= s && Number(e.slice(0, 2)) < 12) e = addMinutes(e, 12 * 60);
      out.startTime = s;
      out.endTime = e > s ? e : addMinutes(s, 60);
      take("time", range);
    } else {
      const m = find(text, new RegExp(`${B}${one}(?:\\s*(?:에|부터))?(?=\\s|$)`), taken);
      if (m && (m[2] !== undefined || m[5] !== undefined)) {
        out.startTime = toTime(m[1], m[2], m[3], m[4], m[5], m[6]);
        out.endTime = addMinutes(out.startTime, 60);
        take("time", m);
      }
    }
    // 길이: "1시간" · "1시간 반" · "1시간 30분" · "90분"
    if (out.startTime) {
      const d = find(
        text,
        new RegExp(
          `${B}(?:(\\d{1,2})\\s*시간(?:\\s*(반)|\\s*(\\d{1,2})\\s*분)?|(\\d{1,3})\\s*분)(?:\\s*(?:동안|간))?${E}`,
        ),
        taken,
      );
      if (d) {
        const minutes = d[4] ? Number(d[4]) : Number(d[1]) * 60 + (d[2] ? 30 : Number(d[3] ?? 0));
        if (minutes > 0 && minutes <= 24 * 60) {
          out.endTime = addMinutes(out.startTime, minutes);
          take("time", d);
        }
      }
    }
  }

  out.title = text
    .split("")
    .map((c, i) => (used[i] ? " " : c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return out;
}

/** 칩에 보일 말 */
export function describeQuick(p: QuickParse, kind: QuickKind): string {
  const md = (d: string) =>
    `${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일(${DOW[dow(d)]})`;
  if (kind === "date" && p.startDate)
    return p.endDate && p.endDate !== p.startDate
      ? `${md(p.startDate)} ~ ${md(p.endDate)}`
      : md(p.startDate);
  if (kind === "time" && p.startTime) return `${p.startTime}${p.endTime ? `~${p.endTime}` : ""}`;
  if (kind === "repeat" && p.recurrence) {
    const label = { daily: "매일", weekly: "매주", monthly: "매월", yearly: "매년" }[p.recurrence];
    // 날짜를 따로 안 썼으면 첫 날을 같이 보여 준다
    return p.startDate && !p.parts.some((x) => x.kind === "date")
      ? `${label} · ${md(p.startDate)}부터`
      : label;
  }
  if (kind === "place" && p.location) return p.location;
  return "";
}

/** 입력창에 돌아가며 보여 줄 예시 */
export const QUICK_EXAMPLES = [
  "내일 오후 3시 치과 @강남역",
  "금요일 7시~9시 저녁 약속",
  "11/20~11/22 제주 여행",
  "매주 월요일 9시 운동 1시간 반",
  "다음주 수요일 점심 12시 팀 회식",
  "모레 10시 미팅 30분",
];
