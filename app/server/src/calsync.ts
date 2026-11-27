/**
 * 외부 캘린더 읽어 오기 — 메일 계정과 같은 계정의 캘린더를 BMP 캘린더에 함께 보여 준다(읽기 전용).
 * - 네이버: CalDAV(caldav.calendar.naver.com) — 메일에 쓰는 애플리케이션 비밀번호 그대로
 * - 구글: 설정의 구글 계정 연결(OAuth, 캘린더 읽기 전용 — google.ts)로 Calendar API 를(반복 일정은 구글이 펼쳐 준다)
 * 계정마다 '누구 것'(이름)을 정해 두면 일정 앞에 '나: '처럼 붙는다. 이 설정은 모든 기기 공통.
 */
import type { FastifyInstance } from "fastify";
import { db, getSetting, setSetting } from "./db.js";
import { decrypt } from "./secrets.js";
import { HttpError } from "./fsguard.js";
import { googleGet, googleAccounts } from "./google.js";
import { remoteConf } from "./remote.js";

type Acc = { id: number; name: string; address: string; imap_host: string; username: string; secret_enc: string };
type Conf = Record<string, { owner: string; on: boolean }>;
export type ExtEvent = { id: string; owner: string; cal: string; title: string; start_date: string; end_date: string; start_time: string | null; end_time: string | null; location: string | null; recurrence: "daily" | "weekly" | "monthly" | "yearly" | null; recur_until: string | null };

const D = /^\d{4}-\d{2}-\d{2}$/;
const kindOf = (a: Acc) => (/naver/i.test(a.imap_host) ? "naver" : /gmail|google/i.test(a.imap_host) ? "google" : "other");
const conf = () => getSetting<Conf>("calSync", {});
function defaultOwner(a: Acc) {
  const logins = remoteConf().logins;
  const i = logins.findIndex((l) => l.toLowerCase() === a.address.toLowerCase());
  return i > 0 ? "가족" : "나";
}
const accounts = () => (db.prepare("SELECT id, name, address, imap_host, username, secret_enc FROM mail_accounts ORDER BY id").all() as Acc[]).filter((a) => kindOf(a) !== "other");

// ───────── 아주 작은 ICS 읽기(VEVENT 의 제목·시작·끝·장소·반복)
const unfold = (s: string) => s.replace(/\r?\n[ \t]/g, "");
const unesc = (s: string) => s.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
function when(line: string | undefined): { date: string; time: string | null } | null {
  if (!line) return null;
  const [head, val] = [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()];
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(val);
  if (!m) return null;
  if (!m[4] || /VALUE=DATE(?!-)/.test(head)) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: null };
  if (m[7]) { // UTC → 이 PC 시각
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
    const p = (n: number) => String(n).padStart(2, "0");
    return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
  }
  return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` }; // TZID(서울)·현지 시각은 그대로
}
const addDay = (d: string, n: number) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
function parseIcs(text: string, owner: string, cal: string, idp: string): ExtEvent[] {
  const out: ExtEvent[] = [];
  for (const blk of unfold(text).split("BEGIN:VEVENT").slice(1)) {
    const body = blk.split("END:VEVENT")[0];
    const lines = body.split(/\r?\n/);
    const get = (k: string) => lines.find((l) => l.startsWith(`${k}:`) || l.startsWith(`${k};`));
    const val = (k: string) => { const l = get(k); return l ? l.slice(l.indexOf(":") + 1) : null; };
    if (val("RECURRENCE-ID") !== null) continue; // 반복 일정 중 한 회만 바꾼 것은 건너뜀(본 일정이 펼쳐짐)
    const s = when(get("DTSTART")); if (!s) continue;
    let e = when(get("DTEND")) ?? s;
    if (!s.time && e.date > s.date) e = { date: addDay(e.date, -1), time: null }; // 종일 일정 DTEND 는 다음 날(포함 안 함)
    const rr = val("RRULE");
    const freq = rr ? /FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/.exec(rr)?.[1]?.toLowerCase() as ExtEvent["recurrence"] : null;
    const until = rr ? /UNTIL=(\d{8})/.exec(rr)?.[1] : null;
    out.push({
      id: `${idp}:${val("UID") ?? out.length}`, owner, cal, title: unesc(val("SUMMARY") ?? "(제목 없음)"),
      start_date: s.date, end_date: e.date < s.date ? s.date : e.date, start_time: s.time, end_time: s.time ? e.time : null,
      location: val("LOCATION") ? unesc(val("LOCATION")!) : null, recurrence: freq ?? null, recur_until: until ? `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}` : null,
    });
  }
  return out;
}

// ───────── 네이버 CalDAV
async function naverEvents(a: Acc, owner: string, from: string, to: string): Promise<ExtEvent[]> {
  const base = "https://caldav.calendar.naver.com";
  const auth = "Basic " + Buffer.from(`${a.username}:${decrypt(a.secret_enc)}`).toString("base64");
  const dav = async (url: string, method: string, depth: string, body: string) => {
    const r = await fetch(base + url, { method, headers: { authorization: auth, depth, "content-type": "application/xml; charset=utf-8" }, body, signal: AbortSignal.timeout(20_000) });
    if (r.status === 401) throw new Error("네이버 로그인 실패(애플리케이션 비밀번호 확인)");
    if (!r.ok && r.status !== 207) throw new Error(`네이버 캘린더 ${r.status}`);
    return r.text();
  };
  const p = await dav("/", "PROPFIND", "0", `<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`);
  const principal = /current-user-principal>\s*<D:href>([^<]+)/i.exec(p)?.[1];
  if (!principal) throw new Error("네이버 캘린더 주소를 찾지 못했습니다");
  const h = await dav(principal, "PROPFIND", "0", `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`);
  const home = /calendar-home-set>\s*<D:href>([^<]+)/i.exec(h)?.[1];
  if (!home) throw new Error("네이버 캘린더 목록 위치를 찾지 못했습니다");
  const list = await dav(home, "PROPFIND", "1", `<d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/></d:prop></d:propfind>`);
  const cals = [...list.matchAll(/<D:response>([\s\S]*?)<\/D:response>/gi)]
    .map((m) => ({ href: /<D:href>([^<]+)/i.exec(m[1])?.[1] ?? "", name: /<D:displayname>(?:<!\[CDATA\[)?([^<\]]*)/i.exec(m[1])?.[1] ?? "", cal: /caldav:calendar\s*\/>|<C:calendar\s*\/>/i.test(m[1]) }))
    .filter((c) => c.cal && c.href);
  const range = `<c:time-range start="${from.replace(/-/g, "")}T000000Z" end="${addDay(to, 1).replace(/-/g, "")}T000000Z"/>`;
  const out: ExtEvent[] = [];
  for (const c of cals) {
    const q = await dav(c.href, "REPORT", "1", `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">${range}</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`);
    const hrefs = [...q.matchAll(/<D:href>([^<]+\.ics)<\/D:href>/gi)].map((m) => m[1]);
    for (let i = 0; i < hrefs.length; i += 100) {
      const x = await dav(c.href, "REPORT", "1", `<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop>${hrefs.slice(i, i + 100).map((hh) => `<d:href>${hh.replace(/&/g, "&amp;")}</d:href>`).join("")}</c:calendar-multiget>`);
      const datas = [...x.matchAll(/<caldav:calendar-data[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/caldav:calendar-data>/gi)].map((m) => m[1].replace(/&#13;/g, "\r").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
      for (const d of datas) out.push(...parseIcs(d, owner, c.name || "네이버", `nv${a.id}`));
    }
  }
  return out;
}

// ───────── 구글 Calendar API(설정에서 연결한 구글 계정)
type GEv = { id: string; summary?: string; location?: string; status?: string; start?: { date?: string; dateTime?: string }; end?: { date?: string; dateTime?: string } };
async function googleEvents(a: Acc, owner: string, from: string, to: string): Promise<ExtEvent[]> {
  const email = a.address.toLowerCase();
  if (!googleAccounts().includes(email)) throw new Error("이 지메일 계정이 구글로 연결돼 있지 않습니다(설정 > 구글 캘린더 > 계정 추가)");
  const cals = await googleGet<{ items: { id: string; summary: string; selected?: boolean }[] }>(email, "https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader").catch((e: Error) => {
    if (/403|권한|insufficient/i.test(e.message)) throw new Error("캘린더 읽기 권한이 없습니다 — 설정 > 구글 캘린더에서 이 계정을 '다시 연결'하세요");
    throw e;
  });
  const out: ExtEvent[] = [];
  const p = (n: number) => String(n).padStart(2, "0");
  const loc = (iso: string) => { const d = new Date(iso); return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` }; };
  for (const c of (cals.items ?? []).filter((x) => x.selected !== false).slice(0, 20)) {
    let token: string | undefined;
    for (let page = 0; page < 5; page++) {
      const q = new URLSearchParams({ timeMin: new Date(`${from}T00:00:00`).toISOString(), timeMax: new Date(`${addDay(to, 1)}T00:00:00`).toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "250", ...(token ? { pageToken: token } : {}) });
      const r = await googleGet<{ items?: GEv[]; nextPageToken?: string }>(email, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(c.id)}/events?${q}`);
      for (const e of r.items ?? []) {
        if (e.status === "cancelled" || !e.start) continue;
        const allDay = !!e.start.date;
        const s = allDay ? { date: e.start.date!, time: null } : loc(e.start.dateTime!);
        const en = allDay ? { date: addDay(e.end?.date ?? e.start.date!, -1), time: null } : loc(e.end?.dateTime ?? e.start.dateTime!);
        out.push({ id: `gg${a.id}:${e.id}`, owner, cal: c.summary, title: e.summary ?? "(제목 없음)", start_date: s.date, end_date: en.date < s.date ? s.date : en.date, start_time: s.time, end_time: allDay ? null : en.time, location: e.location ?? null, recurrence: null, recur_until: null });
      }
      token = r.nextPageToken;
      if (!token) break;
    }
  }
  return out;
}

const cache = new Map<string, { at: number; events: ExtEvent[]; error: string | null }>();
export function registerCalSync(app: FastifyInstance) {
  app.get("/api/calsync", async () => {
    const c = conf();
    return accounts().map((a) => ({ accountId: a.id, name: a.name, address: a.address, kind: kindOf(a), owner: c[a.id]?.owner ?? defaultOwner(a), on: c[a.id]?.on ?? false, google: kindOf(a) === "google" ? googleAccounts().includes(a.address.toLowerCase()) : null, error: [...cache.entries()].filter(([k]) => k.startsWith(`${a.id}|`)).sort((x, y) => y[1].at - x[1].at)[0]?.[1].error ?? null }));
  });
  app.put<{ Params: { id: string }; Body: { owner?: string; on?: boolean } }>("/api/calsync/:id", async (req) => {
    const id = Number(req.params.id);
    const a = accounts().find((x) => x.id === id);
    if (!a) throw new HttpError(404, "메일 계정을 찾을 수 없습니다.");
    const c = conf();
    const cur = c[id] ?? { owner: defaultOwner(a), on: false };
    const owner = req.body.owner === undefined ? cur.owner : String(req.body.owner).trim().slice(0, 10) || cur.owner;
    c[id] = { owner, on: req.body.on ?? cur.on };
    setSetting("calSync", c);
    for (const k of [...cache.keys()]) if (k.startsWith(`${id}|`)) cache.delete(k);
    return { ok: true };
  });
  /** 켠 계정들의 일정(10분 보관) */
  app.get<{ Querystring: { from?: string; to?: string; fresh?: string } }>("/api/calsync/events", async (req) => {
    const { from = "", to = "" } = req.query;
    if (!D.test(from) || !D.test(to) || to < from) throw new HttpError(400, "기간이 올바르지 않습니다.");
    const c = conf();
    const on = accounts().filter((a) => c[a.id]?.on);
    const res = await Promise.all(on.map(async (a) => {
      const owner = c[a.id]?.owner ?? defaultOwner(a);
      const key = `${a.id}|${from}|${to}`;
      const hit = cache.get(key);
      if (hit && !req.query.fresh && Date.now() - hit.at < 10 * 60_000) return hit;
      try {
        const events = kindOf(a) === "naver" ? await naverEvents(a, owner, from, to) : await googleEvents(a, owner, from, to);
        const v = { at: Date.now(), events, error: null };
        cache.set(key, v); return v;
      } catch (e) {
        const v = { at: Date.now(), events: [] as ExtEvent[], error: `${a.name}: ${(e as Error).message}` };
        cache.set(key, v); return v;
      }
    }));
    return { events: res.flatMap((r) => r.events), errors: res.map((r) => r.error).filter(Boolean) };
  });
}
