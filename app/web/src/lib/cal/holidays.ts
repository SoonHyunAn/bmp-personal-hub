/* ─── 대한민국 공휴일 (빨간 날) ───
 * - 양력 고정: 신정 · 삼일절 · 어린이날 · 현충일 · 광복절 · 개천절 · 한글날 · 성탄절
 * - 음력(설·추석·부처님오신날)과 선거일·임시공휴일은 연도별 표 (LUNAR · ONE_OFF) — 표에 없는 해는 양력 공휴일만
 * - 대체공휴일(공휴일에 관한 법률 시행령 제3조):
 *   설·추석 연휴가 일요일 또는 다른 공휴일과 겹치면 연휴 다음 첫 평일
 *   어린이날·삼일절·광복절·개천절·한글날·부처님오신날·성탄절이 토·일요일 또는 다른 공휴일과 겹치면 다음 첫 평일
 *   (신정·현충일·선거일은 대체공휴일 없음)
 */

export interface Holiday {
  date: string;
  name: string;
}

type Kind = "lunar-break" | "substitutable" | "plain";
interface Base {
  date: string;
  name: string;
  kind: Kind;
  /** 설·추석 연휴의 마지막 날 (대체공휴일은 이 다음부터) */
  breakEnd?: string;
}

/** 음력 공휴일 양력 날짜: [설날, 부처님오신날, 추석] */
const LUNAR: Record<number, [string, string, string]> = {
  2024: ["02-10", "05-15", "09-17"],
  2025: ["01-29", "05-05", "10-06"],
  2026: ["02-17", "05-24", "09-25"],
  2027: ["02-06", "05-13", "09-15"],
  2028: ["01-26", "05-02", "10-03"],
  2029: ["02-13", "05-20", "09-22"],
  2030: ["02-03", "05-09", "09-12"],
};

/** 선거일·임시공휴일 */
const ONE_OFF: Holiday[] = [
  { date: "2024-04-10", name: "국회의원 선거일" },
  { date: "2024-10-01", name: "국군의 날 (임시)" },
  { date: "2025-01-27", name: "임시공휴일" },
  { date: "2025-06-03", name: "대통령 선거일" },
  { date: "2026-06-03", name: "지방선거일" },
  { date: "2028-04-12", name: "국회의원 선거일" },
];

const FIXED: [string, string, Kind][] = [
  ["01-01", "신정", "plain"],
  ["03-01", "삼일절", "substitutable"],
  ["05-05", "어린이날", "substitutable"],
  ["06-06", "현충일", "plain"],
  ["08-15", "광복절", "substitutable"],
  ["10-03", "개천절", "substitutable"],
  ["10-09", "한글날", "substitutable"],
  ["12-25", "성탄절", "substitutable"],
];

const pad = (n: number) => String(n).padStart(2, "0");
function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
const dow = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

function baseHolidays(year: number): Base[] {
  const out: Base[] = FIXED.map(([md, name, kind]) => ({ date: `${year}-${md}`, name, kind }));
  const lunar = LUNAR[year];
  if (lunar) {
    const [seol, buddha, chuseok] = lunar.map((md) => `${year}-${md}`);
    const brk = (day: string, name: string) => {
      const end = addDays(day, 1);
      return [
        {
          date: addDays(day, -1),
          name: `${name} 연휴`,
          kind: "lunar-break" as const,
          breakEnd: end,
        },
        { date: day, name, kind: "lunar-break" as const, breakEnd: end },
        { date: end, name: `${name} 연휴`, kind: "lunar-break" as const, breakEnd: end },
      ];
    };
    out.push(
      ...brk(seol, "설날"),
      { date: buddha, name: "부처님오신날", kind: "substitutable" },
      ...brk(chuseok, "추석"),
    );
  }
  out.push(
    ...ONE_OFF.filter((h) => h.date.startsWith(`${year}-`)).map((h) => ({
      ...h,
      kind: "plain" as const,
    })),
  );
  return out;
}

const cache = new Map<number, Holiday[]>();

/** 그 해 공휴일 (대체공휴일 포함, 날짜순. 같은 날 둘이면 둘 다) */
export function holidaysOfYear(year: number): Holiday[] {
  const hit = cache.get(year);
  if (hit) return hit;
  const base = baseHolidays(year);
  const taken = new Set(base.map((h) => h.date));
  const byDate = new Map<string, Base[]>();
  for (const h of base) byDate.set(h.date, [...(byDate.get(h.date) ?? []), h]);

  const subs: Holiday[] = [];
  const nextFree = (after: string) => {
    let d = addDays(after, 1);
    while (dow(d) === 0 || dow(d) === 6 || taken.has(d)) d = addDays(d, 1);
    taken.add(d);
    return d;
  };
  for (const [date, list] of [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const day = dow(date);
    // 그날 쉬는 공휴일 하나는 그대로 누리고, 나머지(또는 주말이라 못 쉰 것)는 대체공휴일 대상
    const eligible = list.filter((h) =>
      h.kind === "lunar-break" ? true : h.kind === "substitutable",
    );
    const lost = list.filter((h) => {
      if (h.kind === "lunar-break") return day === 0;
      if (h.kind === "substitutable") return day === 0 || day === 6;
      return false;
    });
    let count = lost.length;
    if (day !== 0 && day !== 6 && list.length > 1)
      count += Math.min(eligible.length, list.length - 1);
    for (let i = 0; i < count; i++) {
      const src = lost[i] ?? eligible[eligible.length - 1 - (i - lost.length)] ?? eligible[0];
      const from = src.kind === "lunar-break" ? src.breakEnd! : date;
      subs.push({ date: nextFree(from < date ? date : from), name: "대체공휴일" });
    }
  }
  const all = [...base.map(({ date, name }) => ({ date, name })), ...subs].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  cache.set(year, all);
  return all;
}

/** from~to (포함) 사이 공휴일: 날짜 → 이름들 */
export function holidayMap(from: string, to: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    for (const h of holidaysOfYear(y))
      if (h.date >= from && h.date <= to) map.set(h.date, [...(map.get(h.date) ?? []), h.name]);
  }
  return map;
}

/** 음력 공휴일까지 들어 있는 해인지 (표 밖이면 화면에 안내) */
export const hasLunarTable = (year: number) => !!LUNAR[year];
