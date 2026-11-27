/**
 * 메일 보호 — 광고 걸러내기 · 위험 메일 막기 (토큰 0).
 * - 광고: 제목 '(광고)' 표시(정보통신망법 제50조 의무 표기), List-Unsubscribe(수신거부) 머리글, Precedence: bulk.
 *   청구·결제 메일과 급한 메일 기준·예외 목록에 맞는 메일은 광고로 보지 않는다.
 * - 위험: 공개 피싱 도메인 DB(Phishing.Database, MIT · 하루 한 번 받음)에 보낸 사람 도메인·본문 링크가 있는지,
 *   SPF·DKIM·DMARC 인증 실패, 메일 서버의 스팸 판정(X-Spam-Flag), 이름에 다른 주소를 넣은 사칭, 실행 파일 첨부.
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { getSetting, setSetting, now } from "./db.js";

export const GUARD_HEADERS = ["list-unsubscribe", "list-id", "precedence", "authentication-results", "x-spam-flag", "x-spam-status", "received-spf"];

export type Guard = {
  ads: "off" | "mark" | "folder" | "trash"; adsRead: boolean; adFolder: string;
  risky: "off" | "mark" | "junk" | "trash"; notifyRisky: boolean; allow: string[];
};
export const GUARD_DEFAULT: Guard = { ads: "mark", adsRead: false, adFolder: "광고", risky: "junk", notifyRisky: true, allow: [] };
export const guardConf = () => ({ ...GUARD_DEFAULT, ...getSetting<Partial<Guard>>("mailGuard", {}) }) as Guard;
export const setGuard = (g: Partial<Guard>) => { const next = { ...guardConf(), ...g }; setSetting("mailGuard", next); return next; };

// ───────── 피싱 도메인 DB
const FEED = "https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE.txt";
const cacheFile = path.join(config.dataDir, "phishing-domains.txt");
let bad = new Set<string>();
let dbInfo: { count: number; updatedAt: string | null; error?: string } = { count: 0, updatedAt: null };

function load() {
  try {
    const t = fs.readFileSync(cacheFile, "utf8");
    bad = new Set(t.split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter((l) => l && !l.startsWith("#")));
    dbInfo = { count: bad.size, updatedAt: fs.statSync(cacheFile).mtime.toISOString() };
  } catch { /* 아직 없음 */ }
}
load();

export async function refreshThreatDb(force = false) {
  if (!force && dbInfo.updatedAt && Date.now() - Date.parse(dbInfo.updatedAt) < 20 * 3_600_000) return dbInfo;
  try {
    const r = await fetch(FEED, { signal: AbortSignal.timeout(120_000), headers: { "user-agent": "BMP personal mail guard" } });
    if (!r.ok) throw new Error(`피싱 DB ${r.status}`);
    const t = await r.text();
    if (t.split("\n").length < 1000) throw new Error("피싱 DB 내용이 너무 적습니다");
    fs.writeFileSync(cacheFile, t);
    load();
  } catch (e) {
    dbInfo = { ...dbInfo, error: (e as Error).message };
  }
  return dbInfo;
}
export const threatDbInfo = () => dbInfo;

/** 도메인 또는 그 상위 도메인이 DB 에 있나(a.b.evil.com → b.evil.com → evil.com). 흔한 무료 호스팅 최상위는 하위만 본다. */
const SHARED = new Set(["000webhostapp.com", "weeblysite.com", "github.io", "web.app", "firebaseapp.com", "pages.dev", "vercel.app", "netlify.app", "blogspot.com", "wixsite.com", "google.com", "naver.com", "gmail.com"]);
export function badDomain(host: string): string | null {
  const h = host.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  const parts = h.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const d = parts.slice(i).join(".");
    if (i > 0 && SHARED.has(d)) break;
    if (bad.has(d)) return d;
  }
  return null;
}

/**
 * 공용 플랫폼 주소 — 누구나 그 아래에 페이지를 만들 수 있어(구글 사이트·문서·드라이브 등) 피싱 목록에 주소째 올라가 있어도
 * 이 주소만으로는 위험이라고 할 수 없다(목록이 경로 없이 도메인 단위라 정상 공유 메일까지 걸림 — 2026-11-17 오탐).
 * 이런 주소에 걸리면 '주의(+2)'만 주고, 다른 신호와 겹칠 때만 격리된다.
 */
const SHARED_PLATFORM = /(^|\.)(google\.com|googleapis\.com|googleusercontent\.com|forms\.gle|goo\.gl|live\.com|1drv\.ms|sharepoint\.com|office\.com|microsoft\.com|dropbox\.com|dropboxusercontent\.com|notion\.site|notion\.so|github\.io|githubusercontent\.com|naver\.com|kakao\.com|daum\.net|canva\.site|my\.canva\.site)$/i;
/** 링크 주소 판정 — 일반 도메인이면 위험, 공용 플랫폼 주소면 약한 신호 */
export function linkThreat(host: string): { domain: string; shared: boolean } | null {
  const d = badDomain(host);
  if (!d) return null;
  return { domain: d, shared: SHARED_PLATFORM.test(d) };
}

// ───────── 판정
const DANGER_EXT = /\.(exe|scr|com|pif|bat|cmd|js|jse|vbs|vbe|wsf|hta|lnk|iso|img|msi|jar|ps1|reg|cpl)$/i;
const BILL_RE = /(결제|영수증|청구|명세서|자동이체|receipt|invoice|payment|billing)/i;
const PROMO_RE = /(할인|특가|쿠폰|세일|이벤트|혜택|적립|사은품|신상|단독|무료\s*배송|타임딜|기획전|오픈\s*기념|최대\s*\d+\s*%|\d+\s*%\s*(off|할인)|선착순|응모|당첨|추천\s*상품|newsletter|뉴스레터|sale|deal|offer|promo|discount|% off|free shipping|webinar|웨비나|launch|new arrivals)/i;
const PROMO_FROM = /(news|newsletter|marketing|promo|event|mkt|deal|offer|campaign|뉴스레터|이벤트|마케팅)/i;
/** 알림·보안·주문 안내는 수신거부 머리글이 있어도 광고가 아니다 */
const NOTICE_RE = /(알림|안내드|인증|보안|비밀번호|로그인|주문|배송|예약|확인|약관|개인정보|assigned|commented|mentioned|review|security|verify|password|sign.?in|order|shipping|invitation|invited)/i;

function header(raw: string, name: string) {
  const m = raw.match(new RegExp(`^${name}:([^\\r\\n]*(?:\\r?\\n[ \\t][^\\r\\n]*)*)`, "im"));
  return m ? m[1].replace(/\r?\n[ \t]+/g, " ").trim() : null;
}

export type Verdict = { ad: boolean; risk: number; why: string[] };

export function judge(o: { headers?: string; fromName?: string | null; fromAddr?: string | null; subject?: string | null; bodyStructure?: unknown; links?: string[] }, g = guardConf()): Verdict {
  const raw = o.headers ?? "";
  const why: string[] = [];
  let risk = 0;
  const from = (o.fromAddr ?? "").toLowerCase();
  const fromDomain = from.split("@")[1] ?? "";
  const allowed = g.allow.some((x) => x && (from === x.toLowerCase() || fromDomain === x.toLowerCase().replace(/^@/, "") || fromDomain.endsWith(`.${x.toLowerCase().replace(/^@/, "")}`)));

  // 위험
  const hitFrom = fromDomain ? badDomain(fromDomain) : null;
  if (hitFrom) { risk += 6; why.push(`보낸 도메인이 피싱 DB에 있음(${hitFrom})`); }
  const threats = [...new Set(o.links ?? [])].map(linkThreat).filter(Boolean) as { domain: string; shared: boolean }[];
  const hard = threats.find((t) => !t.shared), soft = threats.find((t) => t.shared);
  if (hard) { risk += 6; why.push(`본문 링크가 피싱 DB에 있음(${hard.domain})`); }
  else if (soft) { risk += 2; why.push(`공용 주소 링크(${soft.domain}) — 피싱 목록에 주소째 있어 주의만`); }
  const auth = (header(raw, "authentication-results") ?? "").toLowerCase();
  // 인증 실패는 국내 회사 메일에도 흔하다(발송 대행·설정 미비) → 다 합쳐 최대 2점. 혼자서는 '의심'도 안 되고, 다른 신호와 겹칠 때만 올린다.
  const authFails = [/dmarc=fail/.test(auth) && "DMARC", (/spf=(fail|softfail)/.test(auth) || /^\s*(fail|softfail)/i.test(header(raw, "received-spf") ?? "")) && "SPF", /dkim=fail/.test(auth) && "DKIM"].filter(Boolean) as string[];
  if (authFails.length) { risk += Math.min(2, authFails.length); why.push(`보낸 곳 인증 실패(${authFails.join("·")})`); }
  if (/^yes/i.test(header(raw, "x-spam-flag") ?? "") || /^yes/i.test(header(raw, "x-spam-status") ?? "")) { risk += 3; why.push("메일 서버가 스팸으로 판정"); }
  const nameAddr = (o.fromName ?? "").match(/[\w.+-]+@([\w-]+\.[\w.-]+)/);
  if (nameAddr && fromDomain && nameAddr[1].toLowerCase() !== fromDomain) { risk += 3; why.push(`이름에 다른 주소를 넣음(${nameAddr[0]})`); }
  const files = [...JSON.stringify(o.bodyStructure ?? {}).matchAll(/"filename\*?":"([^"]+)"/gi)].map((m) => m[1]);
  const exe = files.find((f) => DANGER_EXT.test(f));
  if (exe) { risk += 5; why.push(`${/\.(pdf|docx?|xlsx?|hwp|jpe?g|png)\.\w+$/i.test(exe) ? "문서로 위장한 " : ""}실행 파일 첨부(${exe})`); }
  if (allowed) risk = 0;

  // 광고
  const subject = o.subject ?? "";
  const adMark = /^\s*[([]\s*광고\s*[)\]]/.test(subject);
  const bulk = !!header(raw, "list-unsubscribe") || /^(bulk|list)/i.test(header(raw, "precedence") ?? "");
  // 수신거부 머리글은 알림 메일(깃허브·리니어·배송 안내)에도 붙는다 → 판촉 낱말이 함께 있을 때만 광고로 본다
  const who = `${o.fromName ?? ""} ${from.split("@")[0]}`;
  const promo = PROMO_RE.test(subject) || PROMO_FROM.test(who);
  const ad = !allowed && (adMark || (bulk && promo && !BILL_RE.test(subject) && !NOTICE_RE.test(subject)));
  return { ad, risk, why };
}

export const linkHosts = (html: string, text: string) =>
  [...`${html} ${text}`.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)].map((m) => m[1].toLowerCase()).slice(0, 200);

export const riskLevel = (r: number) => (r >= 5 ? "위험" : r >= 3 ? "의심" : null);
export const guardStamp = () => now();
