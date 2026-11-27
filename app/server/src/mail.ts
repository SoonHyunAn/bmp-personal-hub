import fs from "node:fs/promises";
import { mailScope, mailScopeFor, ownerLogin, scopeSql, whoOf } from "./profiles.js";
import { remoteConf } from "./remote.js";
import path from "node:path";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { simpleParser, type ParsedMail } from "mailparser";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db, getSetting, now, setSetting } from "./db.js";
import { config } from "./config.js";
import { decrypt, encrypt, redact } from "./secrets.js";
import { activity, emit, notify } from "./events.js";
import { HttpError } from "./fsguard.js";
import { GUARD_HEADERS, guardConf, judge, linkHosts, linkThreat, refreshThreatDb, riskLevel, setGuard, threatDbInfo, type Guard } from "./mailguard.js";

// 메일 보호 칸(광고·위험) — 예전 DB 에는 없으므로 한 번만 붙인다
for (const col of ["is_ad INTEGER NOT NULL DEFAULT 0", "risk INTEGER NOT NULL DEFAULT 0", "risk_why TEXT"]) {
  try { db.exec(`ALTER TABLE mail_messages ADD COLUMN ${col}`); } catch { /* 이미 있음 */ }
}

// ───────── 계정 (REQ-F-032 · REQ-IF-001/002)
export const PRESETS: Record<string, { imap: [string, number, boolean]; smtp: [string, number, boolean]; help: string }> = {
  gmail: { imap: ["imap.gmail.com", 993, true], smtp: ["smtp.gmail.com", 465, true], help: "Google 계정 > 보안 > 2단계 인증 > 앱 비밀번호" },
  naver: { imap: ["imap.naver.com", 993, true], smtp: ["smtp.naver.com", 465, true], help: "네이버 메일 > 환경설정 > POP3/IMAP 설정에서 IMAP 사용, 2단계 인증 시 애플리케이션 비밀번호" },
  daum: { imap: ["imap.daum.net", 993, true], smtp: ["smtp.daum.net", 465, true], help: "Daum 메일 > 환경설정 > IMAP/SMTP 사용" },
  outlook: { imap: ["outlook.office365.com", 993, true], smtp: ["smtp.office365.com", 587, false], help: "Outlook 은 계정 정책에 따라 IMAP 이 막혀 있을 수 있습니다" },
};

type Account = {
  id: number; name: string; address: string; color: string | null; imap_host: string; imap_port: number; imap_secure: number;
  smtp_host: string; smtp_port: number; smtp_secure: number; username: string; secret_enc: string; signature: string | null;
  sync_enabled: number; last_sync: string | null; last_error: string | null;
};
type Msg = {
  id: number; account_id: number; folder: string; uid: number; message_id: string | null; in_reply_to: string | null;
  from_name: string | null; from_addr: string | null; to_addrs: string | null; subject: string | null; snippet: string | null;
  date: string | null; seen: number; flagged: number; has_attach: number; body_text: string | null; project: string | null;
};

const getAccount = (id: number) => {
  const a = db.prepare("SELECT * FROM mail_accounts WHERE id = ?").get(id) as Account | undefined;
  if (!a) throw new HttpError(404, "메일 계정을 찾을 수 없습니다.");
  return a;
};
const publicAccount = (a: Account) => ({ ...a, secret_enc: undefined });

function imapClient(a: { imap_host: string; imap_port: number; imap_secure: number; username: string }, pass: string) {
  return new ImapFlow({ host: a.imap_host, port: a.imap_port, secure: !!a.imap_secure, auth: { user: a.username, pass }, logger: false, socketTimeout: 60_000 });
}

/** 계정마다 동시에 한 연결만 쓰도록 줄 세운다. */
const queues = new Map<number, Promise<unknown>>();
async function withImap<T>(a: Account, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const prev = queues.get(a.id) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const pass = decrypt(a.secret_enc);
    const c = imapClient(a, pass);
    c.on("error", () => {});
    try {
      await c.connect();
      return await fn(c);
    } catch (e) {
      throw new HttpError(502, redact(`메일 서버 오류: ${(e as Error).message}`, pass), "IMAP");
    } finally {
      await c.logout().catch(() => c.close());
    }
  });
  queues.set(a.id, run);
  return run as Promise<T>;
}

// ───────── 동기화
const SYNC_WINDOW = 1000;
let fullSync: { running: boolean; started?: string; finished?: string; failed: number } = { running: false, failed: 0 };
/** 날짜 머리글이 깨진 메일(네이버 일부 등)도 동기화가 멈추지 않게 한다. */
const isoOrNull = (d: unknown) => { if (!d) return null; const t = new Date(d as string); return Number.isNaN(t.getTime()) ? null : t.toISOString(); };

/** 계정별 동기화 진행 상황 — 화면 진행 바용(SSE "mail-sync" + GET /api/mail/sync/status). */
type SyncProgress = { accountId: number; account: string; folder: string; phase: "connect" | "list" | "preview" | "done" | "error"; done: number; total: number; fresh: number; error?: string; at: string };
const progress = new Map<number, SyncProgress>();
let lastEmit = 0;
function report(p: Partial<SyncProgress> & { accountId: number }, force = false) {
  const prev = progress.get(p.accountId);
  const next = { ...(prev ?? { account: "", folder: "", phase: "connect", done: 0, total: 0, fresh: 0 }), ...p, at: now() } as SyncProgress;
  progress.set(p.accountId, next);
  // 너무 잦은 전송은 줄인다(단계가 바뀌거나 끝날 때는 항상 보냄).
  if (force || prev?.phase !== next.phase || Date.now() - lastEmit > 250) { lastEmit = Date.now(); emit({ type: "mail-sync", progress: next }); }
}

async function syncFolders(a: Account, c: ImapFlow) {
  const list = await c.list({ statusQuery: { unseen: true, messages: true } });
  const keep = new Set<string>();
  const up = db.prepare(`INSERT INTO mail_folders (account_id, path, name, special_use, unread, total) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, path) DO UPDATE SET name=excluded.name, special_use=excluded.special_use, unread=excluded.unread, total=excluded.total`);
  for (const f of list) {
    if (f.flags.has("\\Noselect")) continue;
    keep.add(f.path);
    up.run(a.id, f.path, f.name, f.specialUse ?? (f.path.toUpperCase() === "INBOX" ? "\\Inbox" : null), f.status?.unseen ?? null, f.status?.messages ?? null);
  }
  for (const r of db.prepare("SELECT path FROM mail_folders WHERE account_id = ?").all(a.id) as { path: string }[]) {
    if (!keep.has(r.path)) {
      db.prepare("DELETE FROM mail_folders WHERE account_id = ? AND path = ?").run(a.id, r.path);
      db.prepare("DELETE FROM mail_messages WHERE account_id = ? AND folder = ?").run(a.id, r.path);
    }
  }
}

/** 미리보기에서 CSS 규칙·주석, HTML 조건부 주석(<!--[if mso]>) 같은 코드 글자를 걷어 낸다. */
const SEL = String.raw`[\w\s.#:,>*\[\]="'()+~@%!-]`;
export function cleanSnippet(t: string) {
  let s = t
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<!\[[^\]]*\]>|<!--\[if[^\]]*\]>|<!\[endif\]-->|<!--|-->/gi, " ");
  // 중괄호 안에 ':' 나 ';' 가 있어야 CSS 로 본다("{가격}" 같은 문장은 남김). 비어 있는 껍데기(@media{ })도 지운다.
  const block = new RegExp(`${SEL}{0,300}\{(?:[^{}]*[:;][^{}]*|\s*)\}`, "g");
  for (let i = 0; i < 4; i++) s = s.replace(block, " ");
  s = s.replace(new RegExp(`${SEL}{0,300}\{[^{}]*[:;][^{}]*$`), " "); // 잘려서 닫히지 않은 마지막 규칙
  s = s.replace(/<[^>]*$/, " "); // 잘린 태그·주석 조각(<!- 등)
  s = s.replace(/@[a-z-]+[^{}]*\{\s*$/i, " "); // 안쪽이 다 지워진 @media { 껍데기
  s = s.replace(/\[(?:https?:|mailto:|cid:)[^\]]*\]/gi, " ").replace(/<?https?:\/\/\S{30,}>?/gi, " "); // [링크 주소]·긴 추적 주소
  s = s.replace(/\[[^\]]*$/, " "); // 잘려서 닫히지 않은 [링크
  s = s.replace(/[\u034F\u200B-\u200F\u2060\uFEFF\u00AD]/g, ""); // 메일 마케팅이 넣는 보이지 않는 채움 글자
  return s.replace(/\s+/g, " ").trim();
}

function snippetOf(p: ParsedMail) {
  // HTML 로만 된 메일은 text 가 비어 있다 → 태그를 걷어 내고 글자만 쓴다. 원문을 20KB 까지만 받으므로 닫히지 않은 <style> 은 끝까지 버린다.
  const html = typeof p.html === "string"
    ? p.html.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, " ").replace(/<(style|script|head)\b[\s\S]*$/i, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&[a-z#0-9]+;/gi, " ")
    : "";
  const text = cleanSnippet(p.text ?? "");
  // 본문(text)을 잘못된 글자셋으로 보내 한글이 '?' 로 깨진 메일은 HTML 쪽 글자를 쓴다
  const broken = (text.match(/\?/g)?.length ?? 0) > text.replace(/\s/g, "").length * 0.3;
  return ((broken && cleanSnippet(html)) || text || cleanSnippet(html)).slice(0, 180);
}

async function syncFolder(a: Account, c: ImapFlow, folder: string, full = false): Promise<number> {
  const lock = await c.getMailboxLock(folder);
  let inserted = 0;
  try {
    const box = c.mailbox;
    const total = box && typeof box === "object" ? box.exists : 0;
    if (!total) {
      db.prepare("DELETE FROM mail_messages WHERE account_id = ? AND folder = ?").run(a.id, folder);
      return 0;
    }
    // 평소에는 최근 1,000통만, 전체 받기(full)면 처음부터 끝까지
    const start = full ? 1 : Math.max(1, total - SYNC_WINDOW + 1);
    const ins = db.prepare(`INSERT INTO mail_messages (account_id, folder, uid, message_id, in_reply_to, from_name, from_addr, to_addrs, subject, snippet, date, seen, flagged, has_attach, is_ad, risk, risk_why)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, folder, uid) DO UPDATE SET seen=excluded.seen, flagged=excluded.flagged, is_ad=excluded.is_ad, risk=MAX(mail_messages.risk, excluded.risk), risk_why=COALESCE(mail_messages.risk_why, excluded.risk_why)`);
    const g = guardConf();
    const known = new Set((db.prepare("SELECT uid FROM mail_messages WHERE account_id = ? AND folder = ?").all(a.id, folder) as { uid: number }[]).map((r) => r.uid));
    const seenNow = new Set<number>();
    // 이미 받은 게 있으면: 마지막으로 받은 것 이후(UID)만 새로 받고, 읽음·별표는 최근 300통만 가볍게 맞춘다(매번 1,000통 다시 받지 않음)
    const maxKnown = [...known].reduce((x, y) => (y > x ? y : x), 0);
    const incremental = !full && maxKnown > 0;
    const count = incremental ? 0 : total - start + 1;
    report({ accountId: a.id, account: a.name, folder, phase: "list", done: 0, total: count });
    // ① 목록(봉투·플래그)만 먼저 받는다. fetch 반복 도중에 다른 IMAP 명령(fetchOne 등)을 보내면 imapflow 가 멈추므로 절대 섞지 않는다.
    const fresh: number[] = [];
    let n = 0;
    for await (const m of c.fetch(incremental ? `${maxKnown + 1}:*` : `${start}:*`, { uid: true, flags: true, envelope: true, bodyStructure: true, internalDate: true, headers: GUARD_HEADERS }, incremental ? { uid: true } : undefined)) {
      if (incremental && m.uid <= maxKnown) continue; // 'UID n:*' 는 새 메일이 없어도 마지막 1통을 돌려준다
      seenNow.add(m.uid);
      const env = m.envelope;
      const flags = m.flags ?? new Set<string>();
      const hasAttach = JSON.stringify(m.bodyStructure ?? {}).includes('"disposition":"attachment"');
      const from = env?.from?.[0];
      const date = env?.date ?? m.internalDate;
      const v = judge({ headers: m.headers?.toString("utf8"), fromName: from?.name, fromAddr: from?.address, subject: env?.subject, bodyStructure: m.bodyStructure }, g);
      ins.run(
        a.id, folder, m.uid, env?.messageId ?? null, env?.inReplyTo ?? null, from?.name ?? null, from?.address ?? null,
        (env?.to ?? []).map((t) => t.address).filter(Boolean).join(", "), env?.subject ?? "(제목 없음)", null,
        isoOrNull(date) ?? isoOrNull(m.internalDate), flags.has("\\Seen") ? 1 : 0, flags.has("\\Flagged") ? 1 : 0, hasAttach ? 1 : 0,
        v.ad ? 1 : 0, v.risk, v.why.length ? v.why.join(" · ") : null,
      );
      if (!known.has(m.uid)) { fresh.push(m.uid); inserted++; }
      report({ accountId: a.id, done: ++n });
    }
    report({ accountId: a.id, done: count || n }, true);
    if (incremental) {
      // 읽음·별표 맞추기 + 서버에서 지운 메일 찾기(최근 300통 범위, 봉투 없이 플래그만)
      const setFlags = db.prepare("UPDATE mail_messages SET seen = ?, flagged = ? WHERE account_id = ? AND folder = ? AND uid = ? AND (seen <> ? OR flagged <> ?)");
      for await (const m of c.fetch(`${Math.max(1, total - 299)}:*`, { uid: true, flags: true })) {
        seenNow.add(m.uid);
        const f = m.flags ?? new Set<string>(), sn = f.has("\\Seen") ? 1 : 0, fl = f.has("\\Flagged") ? 1 : 0;
        setFlags.run(sn, fl, a.id, folder, m.uid, sn, fl);
      }
    }
    // ② 새 메일과 미리보기가 비어 있는 메일만 본문 앞부분을 50통씩 받아 미리보기 글을 만든다.
    const upd = db.prepare("UPDATE mail_messages SET snippet = ? WHERE account_id = ? AND folder = ? AND uid = ?");
    for (const r of db.prepare("SELECT uid FROM mail_messages WHERE account_id = ? AND folder = ? AND (snippet IS NULL OR snippet = '')").all(a.id, folder) as { uid: number }[])
      if (seenNow.has(r.uid) && !fresh.includes(r.uid)) fresh.push(r.uid);
    report({ accountId: a.id, phase: "preview", done: 0, total: fresh.length });
    const longOnes: number[] = [];
    for (let i = 0; i < fresh.length; i += 50) {
      const chunk = fresh.slice(i, i + 50);
      const sources: { uid: number; source: Buffer }[] = [];
      for await (const m of c.fetch(chunk.join(","), { uid: true, source: { maxLength: 20000 } }, { uid: true })) if (m.source) sources.push({ uid: m.uid, source: m.source });
      for (const s of sources) {
        const parsed = await simpleParser(s.source).catch(() => ({ text: "" }) as ParsedMail);
        const snip = snippetOf(parsed);
        upd.run(snip, a.id, folder, s.uid);
        linkRisk(a.id, folder, s.uid, parsed);
        if (!snip && s.source.length >= 19_000) longOnes.push(s.uid);
      }
      report({ accountId: a.id, done: Math.min(fresh.length, i + chunk.length) });
    }
    // 앞 20KB 가 전부 꾸밈 코드(<style>)인 메일은 본문 글자가 없다 → 그런 메일만 200KB 까지 다시 받아 미리보기를 만든다.
    for (let i = 0; i < longOnes.length; i += 10) {
      const chunk = longOnes.slice(i, i + 10);
      const sources: { uid: number; source: Buffer }[] = [];
      for await (const m of c.fetch(chunk.join(","), { uid: true, source: { maxLength: 200_000 } }, { uid: true })) if (m.source) sources.push({ uid: m.uid, source: m.source });
      for (const s of sources) upd.run(snippetOf(await simpleParser(s.source).catch(() => ({ text: "" }) as ParsedMail)) || " ", a.id, folder, s.uid);
    }
    // 동기화 창 안에서 서버에서 사라진 메일은 지운다
    const minUid = Math.min(...seenNow);
    for (const uid of known) if (uid >= minUid && !seenNow.has(uid)) db.prepare("DELETE FROM mail_messages WHERE account_id = ? AND folder = ? AND uid = ?").run(a.id, folder, uid);
  } finally {
    lock.release();
  }
  return inserted;
}

/** 본문 링크가 피싱 DB 에 있으면 위험 점수를 올린다(미리보기를 만들 때 한 번). */
function linkRisk(accountId: number, folder: string, uid: number, p: ParsedMail) {
  const hosts = linkHosts(typeof p.html === "string" ? p.html : "", p.text ?? "");
  // 공용 플랫폼 주소(구글 사이트 등)는 주소째 목록에 있어도 약한 신호만(오탐 방지, mailguard.linkThreat)
  const ts = hosts.map(linkThreat).filter(Boolean) as { domain: string; shared: boolean }[];
  const hard = ts.find((t) => !t.shared), soft = ts.find((t) => t.shared);
  if (!hard && !soft) return;
  const why = hard ? `본문 링크가 피싱 DB에 있음(${hard.domain})` : `공용 주소 링크(${soft!.domain}) — 피싱 목록에 주소째 있어 주의만`;
  const add = hard ? 6 : 2;
  db.prepare("UPDATE mail_messages SET risk = risk + ?, risk_why = CASE WHEN risk_why IS NULL THEN ? ELSE risk_why || ' · ' || ? END WHERE account_id = ? AND folder = ? AND uid = ? AND (risk_why IS NULL OR instr(risk_why, ?) = 0)")
    .run(add, why, why, accountId, folder, uid, why);
}

/** 통합 폴더 열쇠 → 계정별 실제 폴더. 열쇠는 특수 용도(\\Inbox 등) 또는 'n:이름'(소문자). */
export function unifiedKey(f: { path: string; name: string; special_use: string | null }) {
  if (f.path.toUpperCase() === "INBOX") return "\\Inbox";
  return f.special_use ?? `n:${f.name.trim().toLowerCase()}`;
}
function unifiedPairs(key: string) {
  return (db.prepare("SELECT account_id, path, name, special_use FROM mail_folders").all() as { account_id: number; path: string; name: string; special_use: string | null }[]).filter((f) => unifiedKey(f) === key);
}

const running = new Map<number, Promise<{ fresh: number }>>();
/** 이번 실행에서 열 때 받아 오기를 시작한 폴더(같은 폴더를 계속 다시 받지 않게) */
const onDemand = new Set<string>();

/** 같은 계정 동기화가 이미 돌고 있으면 새로 시작하지 않고 그 결과를 기다린다(자동 수집 + 버튼 겹침). */
export function syncAccount(id: number, folders?: string[], full = false) {
  const cur = running.get(id);
  if (cur) return cur;
  const p = doSync(id, folders, full).finally(() => running.delete(id));
  running.set(id, p);
  return p;
}

async function doSync(id: number, folders?: string[], full = false) {
  const a = getAccount(id);
  report({ accountId: a.id, account: a.name, folder: "", phase: "connect", done: 0, total: 0, fresh: 0, error: undefined }, true);
  try {
    const result = await withImap(a, async (c) => {
      await syncFolders(a, c);
      const targets = folders?.length ? folders : (db.prepare("SELECT path FROM mail_folders WHERE account_id = ? AND (special_use IN ('\\Inbox','\\Sent') OR path = 'INBOX')").all(a.id) as { path: string }[]).map((r) => r.path);
      let fresh = 0;
      for (const f of targets) {
        fresh += await syncFolder(a, c, f, full);
        report({ accountId: a.id, fresh });
        emit({ type: "mail" });
      }
      return fresh;
    });
    report({ accountId: a.id, phase: "done", fresh: result }, true);
    db.prepare("UPDATE mail_accounts SET last_sync = ?, last_error = NULL WHERE id = ?").run(now(), a.id);
    const unreadNew = db.prepare("SELECT COUNT(*) AS n FROM mail_messages WHERE account_id = ? AND folder = 'INBOX' AND seen = 0 AND rule_checked = 0").get(a.id) as { n: number };
    await applyRulesToNew(a.id);
    if (unreadNew.n > 0) {
      notify("mail", `${a.name}: 새 메일 ${unreadNew.n}통`, undefined, "/mail", `mail-${a.id}-${now().slice(0, 16)}`);
      activity("mail", `${a.name} 새 메일 ${unreadNew.n}통`, "/mail");
    }
    emit({ type: "mail" });
    if (!full) void backfillAccount(a.id); // 기다리지 않음 — 뒤에서 옛 메일 채우기
    return { fresh: result };
  } catch (e) {
    report({ accountId: a.id, phase: "error", error: (e as Error).message }, true);
    db.prepare("UPDATE mail_accounts SET last_error = ? WHERE id = ?").run((e as Error).message, a.id);
    notify("error", `${a.name} 메일 동기화 실패`, (e as Error).message, "/settings", `mailerr-${a.id}-${now().slice(0, 13)}`);
    throw e;
  }
}

// ───────── 오래된 메일 채우기 — 평소 동기화(최근 1,000통)가 끝난 뒤 그 아래를 조금씩 받아 결국 전부 받는다
const BACKFILL_RUN = 6000, BACKFILL_CHUNK = 500;
const backfilling = new Set<number>();
type Fill = { total: number; have: number };
const fillState = new Map<number, Record<string, Fill>>();
/**
 * 한 번에 500통(봉투+미리보기)씩, 계정 연결을 그때마다 놓아 메일 열기 같은 다른 작업이 끼어들 수 있게 한다.
 * 받은 옛 메일은 규칙·새 메일 알림 대상이 아니다(rule_checked = 1).
 */
async function backfillAccount(id: number) {
  if (backfilling.has(id)) return;
  backfilling.add(id);
  try {
    const a = getAccount(id);
    // 모든 폴더(스팸 제외) — 네이버처럼 서버 규칙으로 폴더에 나눠 넣는 메일도 다 받는다. 받은편지함·보낸편지함 먼저
    const folders = (db.prepare("SELECT path FROM mail_folders WHERE account_id = ? AND COALESCE(special_use, '') <> '\\Junk' AND total > 0 ORDER BY (special_use IN ('\\Inbox','\\Sent') OR path = 'INBOX') DESC, total DESC").all(a.id) as { path: string }[]).map((r) => r.path);
    let budget = BACKFILL_RUN;
    for (const folder of folders) {
      let first = true;
      while (budget > 0) {
        const n = await withImap(a, (c) => fillChunk(a, c, folder, first));
        first = false;
        if (n <= 0) break;
        budget -= n;
        emit({ type: "mail" });
      }
    }
  } catch { /* 다음 동기화 때 이어서 */ } finally { backfilling.delete(id); }
  // 아직 남은 폴더가 있으면 30초 쉬고 이어서 — 다 받을 때까지(서버 부담은 500통씩 끊어서)
  const left = Object.values(fillState.get(id) ?? {}).some((f) => f.have < f.total);
  if (left) setTimeout(() => void backfillAccount(id), 30_000);
}

/**
 * 폴더 하나에서 한 묶음: ① (처음 한 번) 마지막으로 받은 것보다 새 메일 ② 가장 오래 받은 것보다 옛 메일 500통.
 * UID 로 범위를 정하므로 중간에 새 메일이 와도 어긋나지 않는다. 받은 옛 메일은 규칙·새 메일 알림 대상이 아니다(rule_checked = 1).
 */
async function fillChunk(a: Account, c: ImapFlow, folder: string, checkNew: boolean): Promise<number> {
  const lock = await c.getMailboxLock(folder);
  try {
    const box = c.mailbox;
    const total = box && typeof box === "object" ? box.exists : 0;
    const k = db.prepare("SELECT COUNT(*) AS n, MIN(uid) AS lo, MAX(uid) AS hi FROM mail_messages WHERE account_id = ? AND folder = ?").get(a.id, folder) as { n: number; lo: number | null; hi: number | null };
    const setState = (have: number) => fillState.set(a.id, { ...(fillState.get(a.id) ?? {}), [folder]: { total, have } });
    setState(k.n);
    if (!total) return 0;
    let uids: number[] = [];
    if (k.hi == null) {
      // 아직 하나도 안 받은 폴더: 최근 500통부터
      for await (const m of c.fetch(`${Math.max(1, total - BACKFILL_CHUNK + 1)}:*`, { uid: true })) uids.push(m.uid);
    } else {
      if (checkNew) uids = ((await c.search({ uid: `${k.hi + 1}:*` }, { uid: true })) || []).filter((u) => u > k.hi!);
      if (k.lo! > 1) {
        const older = ((await c.search({ uid: `1:${k.lo! - 1}` }, { uid: true })) || []).filter((u) => u < k.lo!).sort((x, y) => x - y);
        uids.push(...older.slice(-BACKFILL_CHUNK));
      }
    }
    if (!uids.length) return 0;
    const ins = db.prepare(`INSERT INTO mail_messages (account_id, folder, uid, message_id, in_reply_to, from_name, from_addr, to_addrs, subject, snippet, date, seen, flagged, has_attach, is_ad, risk, risk_why, rule_checked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, folder, uid) DO NOTHING`);
    const g = guardConf();
    const fresh: number[] = [];
    const isInbox = folder === "INBOX";
    for await (const m of c.fetch(uids.join(","), { uid: true, flags: true, envelope: true, bodyStructure: true, internalDate: true, headers: GUARD_HEADERS }, { uid: true })) {
      const env = m.envelope, flags = m.flags ?? new Set<string>(), from = env?.from?.[0];
      const v = judge({ headers: m.headers?.toString("utf8"), fromName: from?.name, fromAddr: from?.address, subject: env?.subject, bodyStructure: m.bodyStructure }, g);
      const newer = k.hi != null && m.uid > k.hi;
      const r = ins.run(a.id, folder, m.uid, env?.messageId ?? null, env?.inReplyTo ?? null, from?.name ?? null, from?.address ?? null,
        (env?.to ?? []).map((t) => t.address).filter(Boolean).join(", "), env?.subject ?? "(제목 없음)",
        isoOrNull(env?.date ?? m.internalDate) ?? isoOrNull(m.internalDate), flags.has("\\Seen") ? 1 : 0, flags.has("\\Flagged") ? 1 : 0,
        JSON.stringify(m.bodyStructure ?? {}).includes('"disposition":"attachment"') ? 1 : 0, v.ad ? 1 : 0, v.risk, v.why.length ? v.why.join(" · ") : null,
        isInbox && newer ? 0 : 1);
      if (r.changes) fresh.push(m.uid);
    }
    const upd = db.prepare("UPDATE mail_messages SET snippet = ? WHERE account_id = ? AND folder = ? AND uid = ?");
    for (let i = 0; i < fresh.length; i += 50) {
      const sources: { uid: number; source: Buffer }[] = [];
      for await (const m of c.fetch(fresh.slice(i, i + 50).join(","), { uid: true, source: { maxLength: 20000 } }, { uid: true })) if (m.source) sources.push({ uid: m.uid, source: m.source });
      for (const s of sources) upd.run(snippetOf(await simpleParser(s.source).catch(() => ({ text: "" }) as ParsedMail)) || " ", a.id, folder, s.uid);
    }
    setState(k.n + fresh.length);
    return fresh.length;
  } finally { lock.release(); }
}


export async function syncAll(full = false) {
  const ids = (db.prepare("SELECT id FROM mail_accounts WHERE sync_enabled = 1").all() as { id: number }[]).map((r) => r.id);
  const results = await Promise.allSettled(ids.map((id) => syncAccount(id, undefined, full)));
  return results.filter((r) => r.status === "rejected").length;
}

// ───────── 본문 (REQ-F-034) — 스크립트는 화면의 샌드박스 iframe 이 막고, 외부 이미지는 여기서 기본 차단
/**
 * 화면의 iframe(srcdoc, 스크립트 없는 sandbox)에 넣을 본문.
 * 정규식 차단만으로는 srcset·link·@import·meta refresh 등을 다 막지 못하므로
 * 문서 맨 앞에 CSP 를 넣어 브라우저가 외부 요청을 원천 차단하게 한다.
 */
function cspHead(allowRemote: boolean) {
  const img = allowRemote ? "data: https: http:" : "data:";
  return `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'">`;
}

function prepareHtml(p: ParsedMail, allowRemote: boolean) {
  let html = typeof p.html === "string" ? p.html : null;
  if (!html) return null;
  for (const att of p.attachments ?? []) {
    if (att.cid && att.size < 2_000_000) html = html.split(`cid:${att.cid}`).join(`data:${att.contentType};base64,${att.content.toString("base64")}`);
  }
  html = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    // 속성값 안에 '>' 가 있어도 넘어가지 않게 따옴표를 알아보는 정규식으로 meta·base 를 전부 뺀다(리뷰 M1 — meta refresh 우회)
    .replace(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, "")
    .replace(/<base\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // 막힌 외부 이미지 수만 센다(실제 차단은 CSP 가 한다).
  const blocked = allowRemote ? 0 : (html.match(/<img\b[^>]*\bsrc\s*=\s*["']?(https?:)?\/\//gi) ?? []).length + (html.match(/url\(\s*['"]?(https?:)?\/\//gi) ?? []).length;
  return { html: cspHead(allowRemote) + html, blocked };
}

/**
 * 메일 원문 — 한 번 받은 것은 이 PC 에 두고 다시 열 때 메일 서버에 접속하지 않는다(접속+받기 약 3초 → 즉시).
 * 원문은 메일 내용 그대로라 BMP data 폴더(원격 열람 차단)에만 둔다.
 */
const srcDir = path.join(config.dataDir, "cache", "mail-src");
const srcFile = (id: number) => path.join(srcDir, `${id}.eml`);
/** 원문 캐시 쓰기 — 다 쓴 뒤 이름 바꾸기(반쪽 파일이 캐시로 남지 않게, 리뷰 M13) */
async function writeSource(id: number, buf: Buffer) {
  await fs.mkdir(srcDir, { recursive: true });
  const tmp = `${srcFile(id)}.${process.pid}.part`;
  await fs.writeFile(tmp, buf);
  await fs.rename(tmp, srcFile(id)).catch(async () => { await fs.rm(tmp, { force: true }); });
}
/** 지운 메일의 원문 캐시도 지운다(리뷰 M13) */
const dropSources = (ids: number[]) => { for (const id of ids) void fs.rm(srcFile(id), { force: true }); };
/** 메일 첨부(본문에 박힌 그림 빼고) — 고객 분석 문서 등 다른 모듈이 쓴다 */
export async function mailAttachments(id: number) {
  const parsed = await simpleParser(await loadSource(getMsg(id)));
  return parsed.attachments.filter((x) => x.contentDisposition !== "inline" || !x.cid).map((a, i) => ({ filename: path.basename(a.filename ?? `첨부${i + 1}`), contentType: a.contentType, content: a.content }));
}

async function loadSource(m: Msg): Promise<Buffer> {
  const cached = await fs.readFile(srcFile(m.id)).catch(() => null);
  if (cached) return cached;
  const a = getAccount(m.account_id);
  const buf = await withImap(a, async (c) => {
    const lock = await c.getMailboxLock(m.folder);
    try {
      const dl = await c.download(String(m.uid), undefined, { uid: true });
      if (!("content" in dl) || !dl.content) throw new HttpError(404, "서버에서 메일을 찾을 수 없습니다.");
      const chunks: Buffer[] = [];
      for await (const ch of dl.content) chunks.push(ch as Buffer);
      return Buffer.concat(chunks);
    } finally {
      lock.release();
    }
  });
  await writeSource(m.id, buf).catch(() => {});
  return buf;
}

/** 목록 위쪽 메일을 미리 받아 둔다 — 한 번 접속해 몇 통씩, 사용자가 메일을 열면 그쪽이 먼저(계정별 줄 서기) */
const prefetching = new Set<number>();
async function prefetchSources(ids: number[]) {
  await fs.mkdir(srcDir, { recursive: true }).catch(() => {});
  const todo: Msg[] = [];
  for (const id of ids) {
    if (prefetching.has(id)) continue;
    if (await fs.stat(srcFile(id)).then(() => true).catch(() => false)) continue;
    const m = db.prepare("SELECT * FROM mail_messages WHERE id = ?").get(id) as Msg | undefined;
    if (m) { todo.push(m); prefetching.add(id); }
  }
  try {
    for (const group of groupByBox(todo.map((m) => m.id))) {
      for (let i = 0; i < group.length; i += 5) {
        const part = group.slice(i, i + 5);
        await withImap(getAccount(part[0].account_id), async (c) => {
          const lock = await c.getMailboxLock(part[0].folder);
          try {
            for (const m of part) {
              const dl = await c.download(String(m.uid), undefined, { uid: true }).catch(() => null);
              if (!dl || !("content" in dl) || !dl.content) continue;
              const chunks: Buffer[] = [];
              for await (const ch of dl.content) chunks.push(ch as Buffer);
              await writeSource(m.id, Buffer.concat(chunks)).catch(() => {});
            }
          } finally { lock.release(); }
        }).catch(() => {});
      }
    }
  } finally { for (const m of todo) prefetching.delete(m.id); }
}
/** 오래된 원문 정리 — 4,000통 넘으면 오래 안 연 것부터 */
async function trimSourceCache() {
  const files = await fs.readdir(srcDir).catch(() => [] as string[]);
  if (files.length <= 4000) return;
  const st = await Promise.all(files.map(async (f) => ({ f, t: (await fs.stat(path.join(srcDir, f)).catch(() => null))?.atimeMs ?? 0 })));
  for (const x of st.sort((a, b) => a.t - b.t).slice(0, files.length - 4000)) await fs.rm(path.join(srcDir, x.f), { force: true }).catch(() => {});
}
setTimeout(() => void trimSourceCache(), 60_000);

const getMsg = (id: number) => {
  const m = db.prepare("SELECT * FROM mail_messages WHERE id = ?").get(id) as Msg | undefined;
  if (!m) throw new HttpError(404, "메일을 찾을 수 없습니다.");
  return m;
};

// ───────── 서버 쪽 동작 묶음
function groupByBox(ids: number[]) {
  const map = new Map<string, Msg[]>();
  for (const id of ids) {
    const m = getMsg(id);
    const k = `${m.account_id}\u0000${m.folder}`;
    map.set(k, [...(map.get(k) ?? []), m]);
  }
  return [...map.values()];
}

function specialFolder(accountId: number, use: string): string | null {
  const r = db.prepare("SELECT path FROM mail_folders WHERE account_id = ? AND special_use = ?").get(accountId, use) as { path: string } | undefined;
  return r?.path ?? null;
}

async function ensureFolder(a: Account, c: ImapFlow, name: string) {
  const existing = db.prepare("SELECT path FROM mail_folders WHERE account_id = ? AND (path = ? OR name = ?)").get(a.id, name, name) as { path: string } | undefined;
  if (existing) return existing.path;
  await c.mailboxCreate(name);
  db.prepare("INSERT OR IGNORE INTO mail_folders (account_id, path, name) VALUES (?, ?, ?)").run(a.id, name, name);
  return name;
}

// ───────── 처리 기록 (F-075) — 무엇을 왜 옮겼는지 남기고, 옮긴 곳의 UID 로 되돌린다
db.exec(`CREATE TABLE IF NOT EXISTS mail_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, batch TEXT NOT NULL, account_id INTEGER NOT NULL,
  from_text TEXT, subject TEXT, action TEXT NOT NULL, src_folder TEXT NOT NULL, dest_folder TEXT, dest_uid INTEGER,
  src_uid INTEGER, reason TEXT, undone INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS mail_log_at ON mail_log(at DESC);`);
const logIns = db.prepare("INSERT INTO mail_log (at, batch, account_id, from_text, subject, action, src_folder, dest_folder, dest_uid, src_uid, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
const newBatch = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** 설정 > 안전: 읽기 전용이면 메일함을 바꾸는 동작을 모두 막는다(SE-007). */
export const mailReadOnly = () => getSetting<{ mail?: boolean }>("readOnly", {}).mail === true;
function assertWritable() {
  if (mailReadOnly()) throw new HttpError(423, "메일은 읽기 전용으로 잠겨 있습니다(설정 > 안전).", "READ_ONLY");
}

async function moveMessages(ids: number[], target: { folder?: string; trash?: boolean; archive?: boolean; reason?: string; who?: string }) {
  assertWritable();
  let moved = 0;
  const batch = newBatch();
  const action = target.trash ? "trash" : target.archive ? "archive" : "move";
  for (const group of groupByBox(ids)) {
    const a = getAccount(group[0].account_id);
    await withImap(a, async (c) => {
      // 보관: Gmail 은 '전체보관함'(\All)으로 옮기면 받은편지함 라벨만 빠진다. 없는 서버는 '보관' 폴더를 만든다.
      const dest = target.trash ? specialFolder(a.id, "\\Trash")
        : target.archive ? specialFolder(a.id, "\\All") ?? specialFolder(a.id, "\\Archive") ?? await ensureFolder(a, c, "보관")
        : await ensureFolder(a, c, target.folder!);
      const lock = await c.getMailboxLock(group[0].folder);
      try {
        const uids = group.map((m) => m.uid).join(",");
        if (!dest) {
          await c.messageFlagsAdd(uids, ["\\Deleted"], { uid: true });
          for (const m of group) logIns.run(now(), batch, a.id, m.from_name || m.from_addr, m.subject, "delete-flag", m.folder, null, null, m.uid, target.reason ?? "직접");
        } else {
          const res = await c.messageMove(uids, dest, { uid: true });
          const map = res ? res.uidMap : undefined;
          for (const m of group) logIns.run(now(), batch, a.id, m.from_name || m.from_addr, m.subject, action, m.folder, dest, map?.get(m.uid) ?? null, m.uid, target.reason ?? "직접");
        }
      } finally {
        lock.release();
      }
    });
    db.prepare(`DELETE FROM mail_messages WHERE id IN (${group.map(() => "?").join(",")})`).run(...group.map((m) => m.id));
    dropSources(group.map((m) => m.id));
    moved += group.length;
  }
  emit({ type: "mail" });
  return moved;
}

/** 읽음 반영이 메일 서버에서 실패하면 이 PC 표시도 되돌린다 — 서버와 어긋나 다음 동기화 때 갑자기 바뀌지 않게(리뷰 M14) */
function revertSeen(ids: number[], seen: boolean, e: unknown) {
  if (!ids.length) return;
  db.prepare(`UPDATE mail_messages SET seen = ? WHERE id IN (${ids.map(() => "?").join(",")})`).run(seen ? 1 : 0, ...ids);
  emit({ type: "mail" });
  notify("mail", "메일 읽음 표시를 메일 서버에 반영하지 못했습니다", `${ids.length}통 — 원래대로 되돌렸습니다. (${(e as Error)?.message?.slice(0, 120) ?? ""})`, "/mail", `seen-fail-${now().slice(0, 16)}`);
}

async function setFlags(ids: number[], flag: "\\Seen" | "\\Flagged", on: boolean, reason?: string, who?: string) {
  assertWritable();
  const batch = newBatch();
  for (const group of groupByBox(ids)) {
    const a = getAccount(group[0].account_id);
    await withImap(a, async (c) => {
      const lock = await c.getMailboxLock(group[0].folder);
      try {
        const uids = group.map((m) => m.uid).join(",");
        if (on) await c.messageFlagsAdd(uids, [flag], { uid: true });
        else await c.messageFlagsRemove(uids, [flag], { uid: true });
      } finally {
        lock.release();
      }
    });
    if (reason) for (const m of group) logIns.run(now(), batch, a.id, m.from_name || m.from_addr, m.subject, flag === "\\Seen" ? "markRead" : "flag", m.folder, m.folder, m.uid, m.uid, reason);
    const col = flag === "\\Seen" ? "seen" : "flagged";
    db.prepare(`UPDATE mail_messages SET ${col} = ? WHERE id IN (${group.map(() => "?").join(",")})`).run(on ? 1 : 0, ...group.map((m) => m.id));
  }
  emit({ type: "mail" });
}

// ───────── 분류 규칙 (REQ-F-039)
const Condition = z.object({
  fromContains: z.array(z.string()).describe("보낸 사람 이름·주소에 들어 있으면 해당. 소문자 비교. 없으면 빈 배열"),
  subjectContains: z.array(z.string()).describe("제목에 들어 있으면 해당. 없으면 빈 배열"),
  bodyContains: z.array(z.string()).describe("본문 미리보기에 들어 있으면 해당. 없으면 빈 배열"),
  olderThanDays: z.number().int().nullable().describe("이 일수보다 오래된 메일만. 조건 없으면 null"),
  unreadOnly: z.boolean(),
});
const Action = z.object({
  type: z.enum(["move", "archive", "trash", "markRead", "flag"]),
  folder: z.string().nullable().describe("type 이 move 일 때 옮길 폴더 이름(한국어 그대로). 아니면 null"),
});
/** 규칙은 계정을 하나로 좁힐 수 있다. */
const SavedCondition = Condition.extend({ accountId: z.number().int().nullable().optional() });
type Cond = z.infer<typeof SavedCondition>;
/** 저장·실행용 동작: 주 동작에 읽음·별표를 함께 걸 수 있다(예: 폴더로 + 읽음). */
const ActionX = Action.extend({ markRead: z.boolean().optional(), flag: z.boolean().optional() });
type Act = z.infer<typeof ActionX>;

function parseRule(b: { condition: unknown; action: unknown }) {
  const cond = SavedCondition.parse(b.condition);
  const act = ActionX.parse(b.action);
  if (act.type === "move" && !act.folder?.trim()) throw new HttpError(400, "옮길 폴더 이름을 적어 주세요.");
  if (!cond.fromContains.length && !cond.subjectContains.length && !cond.bodyContains.length && !cond.olderThanDays)
    throw new HttpError(400, "보낸 사람·제목·본문·기간 중 하나는 조건으로 적어 주세요.");
  return { cond, act };
}

const previewOf = (hits: Msg[]) => hits.slice(0, 30).map((m) => ({ id: m.id, from: m.from_name || m.from_addr, subject: m.subject, date: m.date }));

function matchRows(cond: Cond, scope: "inbox" | "new") {
  const rows = db.prepare(
    scope === "new"
      ? "SELECT * FROM mail_messages WHERE folder = 'INBOX' AND rule_checked = 0"
      : "SELECT * FROM mail_messages WHERE folder = 'INBOX' ORDER BY date DESC",
  ).all() as Msg[];
  const any = (hay: string, needles: string[]) => !needles.length || needles.some((n) => hay.includes(n.toLowerCase()));
  const cutoff = cond.olderThanDays ? Date.now() - cond.olderThanDays * 86_400_000 : null;
  const empty = !cond.fromContains.length && !cond.subjectContains.length && !cond.bodyContains.length && !cond.olderThanDays;
  if (empty) return [];
  return rows.filter((m) =>
    (!cond.accountId || m.account_id === cond.accountId) &&
    any(`${m.from_name ?? ""} ${m.from_addr ?? ""}`.toLowerCase(), cond.fromContains) &&
    any((m.subject ?? "").toLowerCase(), cond.subjectContains) &&
    any(`${m.snippet ?? ""} ${m.body_text ?? ""}`.toLowerCase(), cond.bodyContains) &&
    (!cutoff || (m.date && Date.parse(m.date) < cutoff)) &&
    (!cond.unreadOnly || !m.seen),
  );
}

async function runAction(ids: number[], act: Act, reason?: string) {
  if (!ids.length) return 0;
  // 함께 거는 표시는 옮기기 전에(옮기면 이 PC 목록에서 빠지므로)
  if (act.markRead && act.type !== "markRead") await setFlags(ids, "\\Seen", true, reason);
  if (act.flag && act.type !== "flag") await setFlags(ids, "\\Flagged", true, reason);
  if (act.type === "move") return moveMessages(ids, { folder: act.folder ?? "분류", reason });
  if (act.type === "trash") return moveMessages(ids, { trash: true, reason });
  if (act.type === "archive") return moveMessages(ids, { archive: true, reason });
  await setFlags(ids, act.type === "markRead" ? "\\Seen" : "\\Flagged", true, reason);
  return ids.length;
}

/** 광고·위험 메일 처리(메일 > 메일 보호). scope=new 는 새로 받은 메일만, inbox 는 받은편지함 전체. */
async function applyGuard(accountId: number | null, scope: "new" | "inbox", dry = false) {
  const g = guardConf();
  const u = urgentAny();
  const base = `folder = 'INBOX'${accountId ? " AND account_id = ?" : ""}${scope === "new" ? " AND rule_checked = 0" : ""}`;
  const args = accountId ? [accountId] : [];
  const isUrgent = (m: Msg) => {
    const w = `${m.from_name ?? ""} ${m.from_addr ?? ""}`.toLowerCase(), t = `${m.subject ?? ""}`.toLowerCase();
    return u.senders.some((x) => x && w.includes(x.toLowerCase())) || u.keywords.some((x) => x && t.includes(x.toLowerCase()));
  };
  const risky = db.prepare(`SELECT * FROM mail_messages WHERE ${base} AND risk >= 5`).all(...args) as (Msg & { risk_why: string | null })[];
  const ads = (db.prepare(`SELECT * FROM mail_messages WHERE ${base} AND is_ad = 1 AND risk < 5`).all(...args) as Msg[]).filter((m) => !isUrgent(m));
  if (dry) return { risky: risky.length, ads: ads.length };
  const moved = { risky: 0, ads: 0 };
  if (risky.length && g.risky !== "off") {
    if (g.notifyRisky && scope === "new") for (const m of risky.slice(0, 5)) notify("urgent", `위험 메일 ${g.risky === "mark" ? "표시" : "격리"}: ${m.from_name || m.from_addr}`, `${m.subject ?? ""} · ${m.risk_why ?? ""}`, `/mail?open=${m.id}`, `risky-${m.id}`);
    if (g.risky === "junk") {
      for (const grp of groupBy(risky, (m) => m.account_id)) {
        const junk = specialFolder(grp[0].account_id, "\\Junk");
        moved.risky += await moveMessages(grp.map((m) => m.id), { folder: junk ?? "위험 메일", reason: "메일 보호: 위험 메일" });
      }
    } else if (g.risky === "trash") moved.risky = await moveMessages(risky.map((m) => m.id), { trash: true, reason: "메일 보호: 위험 메일" });
  }
  if (ads.length && g.adsRead) await setFlags(ads.filter((m) => !m.seen).map((m) => m.id), "\\Seen", true, "메일 보호: 광고").catch(() => {});
  if (ads.length && (g.ads === "folder" || g.ads === "trash"))
    moved.ads = g.ads === "trash" ? await moveMessages(ads.map((m) => m.id), { trash: true, reason: "메일 보호: 광고" }) : await moveMessages(ads.map((m) => m.id), { folder: g.adFolder || "광고", reason: "메일 보호: 광고" });
  if (moved.risky || moved.ads) activity("mail", `메일 보호 — 위험 ${moved.risky}통 · 광고 ${moved.ads}통 처리`, "/mail/guard");
  return moved;
}
function groupBy<T>(xs: T[], k: (x: T) => number) {
  const m = new Map<number, T[]>();
  for (const x of xs) m.set(k(x), [...(m.get(k(x)) ?? []), x]);
  return [...m.values()];
}

async function applyRulesToNew(accountId: number) {
  urgentAlerts(accountId);
  if (mailReadOnly()) { db.prepare("UPDATE mail_messages SET rule_checked = 1 WHERE account_id = ? AND rule_checked = 0").run(accountId); return; }
  await applyGuard(accountId, "new").catch((e) => notify("error", "메일 보호 적용 실패", (e as Error).message, "/mail/guard"));
  const rules = db.prepare("SELECT * FROM mail_rules WHERE enabled = 1 ORDER BY id").all() as { id: number; condition: string; action: string; natural_text: string }[];
  for (const r of rules) {
    const hits = matchRows(JSON.parse(r.condition), "new").filter((m) => m.account_id === accountId);
    if (!hits.length) continue;
    try {
      const n = await runAction(hits.map((m) => m.id), JSON.parse(r.action), `규칙: ${r.natural_text}`);
      db.prepare("UPDATE mail_rules SET applied_count = applied_count + ? WHERE id = ?").run(n, r.id);
      activity("mail", `규칙 적용 "${r.natural_text}" — ${n}통`, "/mail/rules");
    } catch (e) {
      notify("error", "메일 규칙 적용 실패", `${r.natural_text}: ${(e as Error).message}`, "/mail/rules");
    }
  }
  db.prepare("UPDATE mail_messages SET rule_checked = 1 WHERE account_id = ? AND rule_checked = 0").run(accountId);
}

// ───────── 급한 메일만 알림 (F-074) — 중요 보낸 사람·키워드에 맞는 새 메일만 따로 알린다
export type UrgentConf = { senders: string[]; keywords: string[] };
/** 사람별 급한 메일 기준(2026-11-19) — 예전 한 벌은 주인 것으로 옮김 */
const urgentAll = (): Record<string, UrgentConf> => {
  const s = getSetting<{ senders?: string[]; keywords?: string[]; byLogin?: Record<string, UrgentConf> }>("mailUrgent", {});
  if (!s.byLogin) { const v = { [ownerLogin()]: { senders: s.senders ?? [], keywords: s.keywords ?? [] } }; setSetting("mailUrgent", { byLogin: v }); return v; }
  return s.byLogin;
};
export const urgentConf = (who: string = ownerLogin()): UrgentConf => { const u = urgentAll()[who]; return { senders: u?.senders ?? [], keywords: u?.keywords ?? [] }; };
const peopleLogins = () => { const l = remoteConf().logins.map((x) => x.toLowerCase()); return l.length ? l : [ownerLogin()]; };
/** 광고 정리에서 빼 줄 '급한 메일'은 누구 기준이든 */
const urgentAny = (): UrgentConf => { const all = Object.values(urgentAll()); return { senders: all.flatMap((u) => u.senders), keywords: all.flatMap((u) => u.keywords) }; };
function urgentAlerts(accountId: number) {
  const rows = db.prepare("SELECT * FROM mail_messages WHERE account_id = ? AND folder = 'INBOX' AND rule_checked = 0 AND seen = 0").all(accountId) as Msg[];
  if (!rows.length) return;
  for (const login of peopleLogins()) {
    // 그 사람이 보는 메일 계정의 메일만, 그 사람 기준으로, 그 사람에게
    const scope = mailScopeFor(login);
    if (scope !== null && !scope.includes(accountId)) continue;
    const u = urgentConf(login);
    if (!u.senders.length && !u.keywords.length) continue;
    for (const m of rows) {
      const who = `${m.from_name ?? ""} ${m.from_addr ?? ""}`.toLowerCase();
      const text = `${m.subject ?? ""} ${m.snippet ?? ""}`.toLowerCase();
      const s = u.senders.find((x) => x && who.includes(x.toLowerCase()));
      const k = u.keywords.find((x) => x && text.includes(x.toLowerCase()));
      if (s || k) notify("urgent", `급한 메일: ${m.from_name || m.from_addr}`, `${m.subject ?? ""}${s ? ` · 보낸 사람 '${s}'` : ` · 키워드 '${k}'`}`, `/mail?open=${m.id}`, `urgent-${login}-${m.id}`, login);
    }
  }
}

/** 오늘 아침 브리핑용: 급한 메일 조건에 맞는 안 읽은 메일. */
export function urgentUnread(limit = 5, scope: number[] | null = null, who: string = ownerLogin()) {
  const u = urgentConf(who);
  if (!u.senders.length && !u.keywords.length) return [];
  const rows = db.prepare(`SELECT id, from_name, from_addr, subject, snippet, date FROM mail_messages WHERE folder = 'INBOX' AND seen = 0 AND ${scopeSql(scope, "account_id")} ORDER BY date DESC LIMIT 500`).all() as Msg[];
  return rows.filter((m) => {
    const who = `${m.from_name ?? ""} ${m.from_addr ?? ""}`.toLowerCase();
    const text = `${m.subject ?? ""} ${m.snippet ?? ""}`.toLowerCase();
    return u.senders.some((x) => who.includes(x.toLowerCase())) || u.keywords.some((x) => text.includes(x.toLowerCase()));
  }).slice(0, limit).map((m) => ({ id: m.id, from: m.from_name || m.from_addr, subject: m.subject, date: m.date }));
}

// ───────── 구독·청구 감시 (F-079) — 결제·청구 메일에서 서비스와 금액을 뽑는다(토큰 0)
const BILL_RE = /(결제|영수증|청구|명세서|자동이체|구독|갱신|receipt|invoice|payment|billing|subscription|renewal|your order)/i;
function amountOf(text: string): { amount: number; currency: string } | null {
  const won = text.match(/(?:₩\s?|KRW\s?)([\d,]{3,})|([\d,]{3,})\s?원/);
  if (won) { const n = Number((won[1] ?? won[2]).replace(/,/g, "")); if (n > 0 && n < 1e9) return { amount: n, currency: "KRW" }; }
  const usd = text.match(/(?:US\$|\$|USD\s?)(\d{1,6}(?:,\d{3})*(?:\.\d{2})?)/);
  if (usd) { const n = Number(usd[1].replace(/,/g, "")); if (n > 0) return { amount: n, currency: "USD" }; }
  return null;
}
type BillItem = { id: number; date: string | null; subject: string | null; amount: number | null; currency: string | null };
export function bills() {
  // 전체보관함(Gmail All Mail)·휴지통·스팸·보낸편지함은 같은 메일의 사본이거나 청구가 아니므로 빼고, 같은 Message-ID 는 한 번만
  const rows = db.prepare(`SELECT m.id, m.from_name, m.from_addr, m.subject, m.snippet, m.date, m.message_id FROM mail_messages m
    LEFT JOIN mail_folders f ON f.account_id = m.account_id AND f.path = m.folder
    WHERE COALESCE(f.special_use, '') NOT IN ('\\All', '\\Trash', '\\Junk', '\\Sent', '\\Drafts')
      AND m.folder NOT IN ('Deleted Messages', 'Junk', 'Sent Messages', 'Trash')
    ORDER BY m.date DESC`).all() as (Msg & { message_id: string | null })[];
  const seenIds = new Set<string>();
  const by = new Map<string, { service: string; domain: string; items: BillItem[] }>();
  for (const m of rows) {
    const mid = m.message_id ?? `${m.subject}|${m.date}`;
    if (seenIds.has(mid)) continue;
    seenIds.add(mid);
    const text = `${m.subject ?? ""} ${m.snippet ?? ""}`;
    if (!BILL_RE.test(text)) continue;
    const domain = (m.from_addr ?? "").split("@")[1]?.toLowerCase() ?? "?";
    const key = domain.replace(/^(mail|email|e|info|news|noreply|no-reply|billing|receipts?)\./, "");
    const amt = amountOf(text);
    const g = by.get(key) ?? { service: m.from_name || key, domain: key, items: [] };
    g.items.push({ id: m.id, date: m.date, subject: m.subject, amount: amt?.amount ?? null, currency: amt?.currency ?? null });
    by.set(key, g);
  }
  return [...by.values()].map((g) => {
    const priced = g.items.filter((i) => i.amount !== null);
    const last = priced[0] ?? null;
    const prev = priced.slice(1, 4).filter((i) => i.currency === last?.currency);
    const avg = prev.length ? prev.reduce((s, i) => s + i.amount!, 0) / prev.length : null;
    const spike = !!(last && avg && last.amount! > avg * 1.5);
    return { service: g.service, domain: g.domain, count: g.items.length, last, avgPrev: avg, spike, items: g.items.slice(0, 12) };
  }).sort((a, b) => Number(b.spike) - Number(a.spike) || (b.last?.date ?? "").localeCompare(a.last?.date ?? ""));
}

// ───────── 라우트
export function registerMail(app: FastifyInstance) {
  // 처리 기록·되돌리기 (F-075)
  app.get<{ Querystring: { limit?: string } }>("/api/mail/log", async (req) =>
    db.prepare("SELECT * FROM mail_log ORDER BY id DESC LIMIT ?").all(Math.min(Number(req.query.limit) || 300, 1000)));
  app.post<{ Body: { ids?: number[]; batch?: string } }>("/api/mail/log/undo", async (req) => {
    assertWritable();
    type Row = { id: number; account_id: number; action: string; src_folder: string; dest_folder: string | null; dest_uid: number | null };
    const rows = (req.body.batch
      ? db.prepare("SELECT * FROM mail_log WHERE batch = ? AND undone = 0").all(req.body.batch)
      : (req.body.ids ?? []).map((id) => db.prepare("SELECT * FROM mail_log WHERE id = ? AND undone = 0").get(id)).filter(Boolean)) as Row[];
    let done = 0, skipped = 0;
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      if (r.dest_uid == null || !r.dest_folder) { skipped++; continue; }
      const k = `${r.account_id}\u0000${r.action}\u0000${r.dest_folder}\u0000${r.src_folder}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    for (const g of groups.values()) {
      const a = getAccount(g[0].account_id);
      const uids = g.map((r) => r.dest_uid).join(",");
      await withImap(a, async (c) => {
        const lock = await c.getMailboxLock(g[0].dest_folder!);
        try {
          if (g[0].action === "markRead") await c.messageFlagsRemove(uids, ["\\Seen"], { uid: true });
          else if (g[0].action === "flag") await c.messageFlagsRemove(uids, ["\\Flagged"], { uid: true });
          else await c.messageMove(uids, g[0].src_folder, { uid: true });
        } finally { lock.release(); }
      });
      for (const r of g) db.prepare("UPDATE mail_log SET undone = 1 WHERE id = ?").run(r.id);
      done += g.length;
    }
    if (done) { activity("mail", `처리 되돌림 ${done}통`, "/mail/log"); void syncAll().catch(() => {}); }
    return { done, skipped };
  });

  // 급한 메일 설정 (F-074)
  app.get("/api/mail/urgent", async (req) => urgentConf(whoOf(req)));
  app.put<{ Body: Partial<UrgentConf> }>("/api/mail/urgent", async (req) => {
    const clean = (a?: string[]) => [...new Set((a ?? []).map((x) => String(x).trim()).filter(Boolean))].slice(0, 100);
    const next = { senders: clean(req.body.senders), keywords: clean(req.body.keywords) };
    setSetting("mailUrgent", { byLogin: { ...urgentAll(), [whoOf(req)]: next } }); // 그 사람 기준만 바꿈
    return next;
  });

  // 가르치기 모드 (F-073) — 보낸 사람별로 한 장씩, 고른 처리·이유로 같은 보낸 사람 규칙을 제안한다
  db.exec("CREATE TABLE IF NOT EXISTS mail_taught (key TEXT PRIMARY KEY, at TEXT NOT NULL, action TEXT NOT NULL, reason TEXT, from_addr TEXT)");
  app.get<{ Querystring: { limit?: string } }>("/api/mail/teach", async (req) => {
    const rows = db.prepare(`SELECT id, account_id, from_name, from_addr, subject, snippet, date, seen FROM mail_messages
      WHERE folder = 'INBOX' AND COALESCE(from_addr, '') NOT IN (SELECT COALESCE(from_addr, '') FROM mail_taught) ORDER BY date DESC`).all() as Msg[];
    const count = new Map<string, number>();
    for (const m of rows) count.set(m.from_addr ?? "", (count.get(m.from_addr ?? "") ?? 0) + 1);
    const seen = new Set<string>();
    const cards: (Msg & { sameSender: number })[] = [];
    const limit = Math.min(Number(req.query.limit) || 10, 50);
    for (const m of [...rows].sort((a, b) => (count.get(b.from_addr ?? "") ?? 0) - (count.get(a.from_addr ?? "") ?? 0))) {
      if (seen.has(m.from_addr ?? "")) continue;
      seen.add(m.from_addr ?? "");
      cards.push({ ...m, sameSender: count.get(m.from_addr ?? "") ?? 1 });
      if (cards.length >= limit) break;
    }
    const taught = (db.prepare("SELECT COUNT(*) AS n FROM mail_taught").get() as { n: number }).n;
    return { cards, remainingSenders: count.size, taught };
  });
  app.post<{ Body: { id: number; action: { type: string; folder?: string | null; markRead?: boolean; flag?: boolean }; reason?: string; scope: "one" | "sender"; makeRule?: boolean } }>("/api/mail/teach", async (req) => {
    const m = getMsg(req.body.id);
    const reason = req.body.reason?.trim() || null;
    const who = m.from_name || m.from_addr || "?";
    const remember = () => db.prepare("INSERT OR REPLACE INTO mail_taught (key, at, action, reason, from_addr) VALUES (?, ?, ?, ?, ?)").run(m.from_addr ?? `id:${m.id}`, now(), JSON.stringify(req.body.action), reason, m.from_addr);
    if (req.body.action.type === "keep") { remember(); return { done: 0, rule: null }; }
    // 차단 = 이 보낸 사람 메일을 지금 모두 휴지통 + 앞으로 오는 메일도 자동 휴지통(규칙 강제 저장)
    const block = req.body.action.type === "block";
    if (block && !m.from_addr) throw new HttpError(400, "보낸 사람 주소가 없는 메일은 차단할 수 없습니다.");
    const act = ActionX.parse({ type: block ? "trash" : req.body.action.type, folder: req.body.action.folder ?? null, markRead: !!req.body.action.markRead, flag: !!req.body.action.flag });
    if (act.type === "move" && !act.folder?.trim()) throw new HttpError(400, "옮길 폴더 이름을 적어 주세요.");
    if (block) { req.body.scope = "sender"; req.body.makeRule = true; }
    const cond: Cond = { fromContains: m.from_addr ? [m.from_addr.toLowerCase()] : [], subjectContains: [], bodyContains: [], olderThanDays: null, unreadOnly: false, accountId: m.account_id };
    const targets = req.body.scope === "sender" && m.from_addr ? matchRows(cond, "inbox").map((x) => x.id) : [m.id];
    const done = await runAction(targets, act, `가르치기: ${reason ?? who}`);
    remember();
    let rule = null;
    if (req.body.makeRule && cond.fromContains.length) {
      const label = block ? "차단" : (act.type === "move" ? act.folder : ({ archive: "보관", trash: "삭제", markRead: "읽음", flag: "별표" } as Record<string, string>)[act.type]) + (act.markRead && act.type !== "markRead" ? "+읽음" : "") + (act.flag && act.type !== "flag" ? "+별표" : "");
      const name = `${block ? "차단: " : ""}${who} → ${label}${reason ? ` (${reason})` : ""}`;
      const r = db.prepare("INSERT INTO mail_rules (natural_text, condition, action, created_at) VALUES (?, ?, ?, ?)").run(name, JSON.stringify(cond), JSON.stringify(act), now());
      rule = { id: Number(r.lastInsertRowid), name };
      activity("mail", `가르치기로 규칙 저장 "${name}"`, "/mail/rules");
    }
    return { done, rule };
  });

  app.get("/api/mail/bills", async () => bills());

  /** 이 메일을 급한 메일로: 보낸 사람(이름·주소·도메인)과 제목 키워드 후보를 뽑아 사용자가 고르게 한다. */
  app.get<{ Params: { id: string } }>("/api/mail/messages/:id/urgent-suggest", async (req) => {
    const m = getMsg(Number(req.params.id));
    const u = urgentConf(whoOf(req));
    const senders: { value: string; kind: string }[] = [];
    if (m.from_addr) senders.push({ value: m.from_addr.toLowerCase(), kind: "주소" });
    const dom = m.from_addr?.split("@")[1]?.toLowerCase();
    const freeMail = /^(gmail|naver|daum|hanmail|kakao|nate|outlook|hotmail|yahoo|icloud|me)\./;
    if (dom && !freeMail.test(dom)) senders.push({ value: `@${dom}`, kind: "회사·도메인 전체" });
    if (m.from_name && m.from_name.length >= 2 && m.from_name.toLowerCase() !== m.from_addr?.toLowerCase()) senders.push({ value: m.from_name, kind: "이름" });
    const STOP = new Set(["안내", "알림", "메일", "공지", "고객님", "회원님", "확인", "관련", "드립니다", "합니다", "입니다", "the", "and", "for", "your", "you", "with", "from", "re", "fw", "fwd", "회신", "전달", "님의", "님께", "대한", "위한"]);
    const subj = m.subject ?? "";
    const words = new Map<string, number>();
    for (const t of subj.match(/\[([^\]]{2,20})\]/g) ?? []) words.set(t.slice(1, -1).trim(), 5); // [태그]는 통째로
    for (const w of subj.replace(/\[[^\]]*\]/g, " ").split(/[^\p{L}\p{N}]+/u)) {
      const k = w.trim();
      if (k.length < 2 || STOP.has(k.toLowerCase()) || /^\d+(월|일|시|분|년|개|원|%|차|회|주|명|건)?$/.test(k) || (/^[a-z]+$/i.test(k) && k.length < 3)) continue;
      const base = k.replace(/(을|를|이|가|은|는|에|의|와|과|로|으로|에서|입니다|합니다)$/, "");
      if (base.length >= 2) words.set(base, (words.get(base) ?? 0) + (/[가-힣]/.test(base) ? 2 : 1));
    }
    const keywords = [...words.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w).slice(0, 10);
    return {
      subject: subj, from: m.from_name || m.from_addr,
      senders: senders.map((s) => ({ ...s, already: u.senders.some((x) => x.toLowerCase() === s.value.toLowerCase()) })),
      keywords: keywords.map((k) => ({ value: k, already: u.keywords.some((x) => x.toLowerCase() === k.toLowerCase()) })),
    };
  });


  app.get("/api/mail/presets", async () => PRESETS);

  app.get("/api/mail/accounts", async (req) => (db.prepare(`SELECT * FROM mail_accounts WHERE ${scopeSql(mailScope(req), "id")} ORDER BY id`).all() as Account[]).map(publicAccount));

  app.post<{ Body: { name: string; address: string; color?: string; imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean; username?: string; password: string; signature?: string } }>(
    "/api/mail/accounts",
    async (req) => {
      const b = req.body;
      if (!b.address?.includes("@") || !b.password || !b.imapHost || !b.smtpHost) throw new HttpError(400, "주소·비밀번호·서버 정보를 모두 넣어 주세요.");
      const probe = { imap_host: b.imapHost, imap_port: Number(b.imapPort), imap_secure: b.imapSecure ? 1 : 0, username: b.username || b.address };
      const c = imapClient(probe, b.password);
      c.on("error", () => {});
      try {
        await c.connect();
        await c.logout();
      } catch (e) {
        throw new HttpError(400, redact(`IMAP 로그인 실패: ${(e as Error).message}. 앱 비밀번호와 IMAP 사용 설정을 확인해 주세요.`, b.password), "LOGIN");
      }
      const tr = nodemailer.createTransport({ host: b.smtpHost, port: Number(b.smtpPort), secure: !!b.smtpSecure, auth: { user: probe.username, pass: b.password } });
      try {
        await tr.verify();
      } catch (e) {
        throw new HttpError(400, redact(`SMTP 로그인 실패: ${(e as Error).message}`, b.password), "LOGIN");
      } finally {
        tr.close();
      }
      const r = db.prepare(`INSERT INTO mail_accounts (name, address, color, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, secret_enc, signature)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        b.name || b.address, b.address, b.color ?? null, b.imapHost, Number(b.imapPort), b.imapSecure ? 1 : 0, b.smtpHost, Number(b.smtpPort), b.smtpSecure ? 1 : 0,
        probe.username, encrypt(b.password), b.signature ?? null,
      );
      const id = Number(r.lastInsertRowid);
      activity("mail", `메일 계정 연결: ${b.address}`, "/settings");
      void syncAccount(id).catch(() => {});
      return { id };
    },
  );

  app.put<{ Params: { id: string }; Body: { name?: string; color?: string; signature?: string; syncEnabled?: boolean; password?: string } }>("/api/mail/accounts/:id", async (req) => {
    const a = getAccount(Number(req.params.id));
    const b = req.body;
    if (b.name !== undefined && !b.name.trim()) throw new HttpError(400, "이름을 적어 주세요.");
    if (b.name !== undefined) b.name = b.name.trim().slice(0, 40);
    if (b.color !== undefined && !/^#[0-9a-f]{6}$/i.test(b.color)) throw new HttpError(400, "색은 #RRGGBB 형식이어야 합니다.");
    db.prepare("UPDATE mail_accounts SET name=?, color=?, signature=?, sync_enabled=?, secret_enc=? WHERE id=?").run(
      b.name ?? a.name, b.color ?? a.color, b.signature ?? a.signature, b.syncEnabled === undefined ? a.sync_enabled : b.syncEnabled ? 1 : 0,
      b.password ? encrypt(b.password) : a.secret_enc, a.id,
    );
    if (b.name !== undefined && b.name !== a.name) activity("settings", `메일 계정 이름: ${a.name} → ${b.name}`, "/mail");
    emit({ type: "mail" });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/mail/accounts/:id", async (req) => {
    const a = getAccount(Number(req.params.id));
    dropSources((db.prepare("SELECT id FROM mail_messages WHERE account_id = ?").all(a.id) as { id: number }[]).map((r) => r.id)); // 리뷰 M13
    db.prepare("DELETE FROM mail_accounts WHERE id = ?").run(a.id);
    activity("mail", `메일 계정 해제: ${a.address}`, "/settings");
    emit({ type: "mail" });
    return { ok: true };
  });

  app.post<{ Body: { accountId?: number; folder?: string; full?: boolean } }>("/api/mail/sync", async (req) => {
    if (req.body?.full) {
      // 전체 받기: 받은편지함·보낸편지함의 모든 메일(오래 걸리므로 바로 돌려주고 뒤에서 진행 — 진행은 동기화 막대)
      fullSync = { running: true, started: now(), failed: 0 };
      void syncAll(true).then((f) => { fullSync = { ...fullSync, running: false, failed: f, finished: now() }; activity("mail", `메일 전체 받기 끝${f ? ` (실패 계정 ${f})` : ""}`, "/mail"); })
        .catch(() => { fullSync = { ...fullSync, running: false, failed: -1, finished: now() }; });
      return { started: true };
    }
    if (req.body?.accountId) return syncAccount(req.body.accountId, req.body.folder ? [req.body.folder] : undefined);
    return { failed: await syncAll() };
  });
  app.get("/api/mail/sync/full", async () => fullSync);

  app.get("/api/mail/sync/status", async () => [...progress.values()]);
  /** 옛 메일 채우기 진행 — 계정·폴더별 받은 수 / 서버 전체 */
  app.get("/api/mail/backfill", async (req) => {
    const ids = new Set((db.prepare("SELECT id FROM mail_accounts").all() as { id: number }[]).map((r) => r.id));
    return [...fillState.entries()].filter(([id]) => ids.has(id) && (() => { const sc = mailScope(req); return sc === null || sc.includes(id); })()).map(([id, f]) => ({ accountId: id, account: getAccount(id).name, running: backfilling.has(id), folders: f }));
  });

  app.get("/api/mail/folders", async (req) =>
    db.prepare("SELECT f.*, a.name AS account_name, a.color FROM mail_folders f JOIN mail_accounts a ON a.id = f.account_id WHERE " + scopeSql(mailScope(req), "f.account_id") + " ORDER BY f.account_id, CASE WHEN f.path = 'INBOX' THEN 0 WHEN f.special_use IS NOT NULL THEN 1 ELSE 2 END, f.path").all(),
  );

  app.get<{ Querystring: { account?: string; folder?: string; uf?: string; kind?: string; q?: string; unread?: string; attach?: string; limit?: string; offset?: string } }>("/api/mail/messages", async (req) => {
    const q = req.query;
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.uf) {
      // 통합 폴더: 모든 계정에서 같은 종류(받은편지함·스팸…)나 같은 이름의 폴더를 한데 본다
      const pairs = unifiedPairs(q.uf);
      if (!pairs.length) return { rows: [], total: 0 };
      where.push(`(${pairs.map(() => "(m.account_id = ? AND m.folder = ?)").join(" OR ")})`);
      for (const p of pairs) args.push(p.account_id, p.path);
    } else {
      if (q.account) { where.push("m.account_id = ?"); args.push(Number(q.account)); }
      where.push("m.folder = ?");
      args.push(q.folder || "INBOX");
    }
    where.push(scopeSql(mailScope(req), "m.account_id")); // 휴대폰 계정은 정해 준 메일 계정만
    if (q.kind === "ad") where.push("m.is_ad = 1");
    if (q.kind === "risk") where.push("m.risk >= 3");
    if (q.kind === "clean") where.push("m.is_ad = 0 AND m.risk < 3");
    if (q.unread === "1") where.push("m.seen = 0");
    if (q.attach === "1") where.push("m.has_attach = 1");
    if (q.q?.trim()) {
      where.push("(m.subject LIKE ? OR m.from_addr LIKE ? OR m.from_name LIKE ? OR m.to_addrs LIKE ? OR m.snippet LIKE ? OR m.body_text LIKE ?)");
      const like = `%${q.q.trim()}%`;
      args.push(like, like, like, like, like, like);
    }
    const limit = Math.min(Number(q.limit ?? 100), 500);
    const offset = Number(q.offset ?? 0);
    const rows = db.prepare(
      `SELECT m.id, m.account_id, m.folder, m.from_name, m.from_addr, m.to_addrs, m.subject, m.snippet, m.date, m.seen, m.flagged, m.has_attach, m.project, m.is_ad, m.risk, m.risk_why,
              a.name AS account_name, a.color FROM mail_messages m JOIN mail_accounts a ON a.id = m.account_id
       WHERE ${where.join(" AND ")} ORDER BY m.date DESC LIMIT ? OFFSET ?`,
    ).all(...args, limit, offset);
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM mail_messages m WHERE ${where.join(" AND ")}`).get(...args) as { n: number }).n;
    // 받은·보낸편지함 말고는 평소에 받아 두지 않는다 → 처음 열 때 그 폴더만 받아 온다(서버에 메일이 있는데 여기 0통이면)
    let syncing = false;
    if (!total && !Number(q.offset ?? 0) && !q.q?.trim()) {
      const pairs = q.uf ? unifiedPairs(q.uf) : [{ account_id: Number(q.account), path: q.folder || "INBOX" }];
      for (const p of pairs) {
        if (!p.account_id) continue;
        const f = db.prepare("SELECT total FROM mail_folders WHERE account_id = ? AND path = ?").get(p.account_id, p.path) as { total: number | null } | undefined;
        const local = (db.prepare("SELECT COUNT(*) AS n FROM mail_messages WHERE account_id = ? AND folder = ?").get(p.account_id, p.path) as { n: number }).n;
        const key = `${p.account_id}:${p.path}`;
        if ((f?.total ?? 0) > 0 && !local && !onDemand.has(key)) { onDemand.add(key); syncing = true; void syncAccount(p.account_id, [p.path]).catch(() => onDemand.delete(key)); }
        else if ((f?.total ?? 0) > 0 && !local && running.has(p.account_id)) syncing = true;
      }
    }
    // 화면 맨 위 10통은 미리 받아 두어 눌렀을 때 바로 열리게
    if (!Number(q.offset ?? 0)) void prefetchSources((rows as { id: number }[]).slice(0, 10).map((r) => r.id)).catch(() => {});
    return { rows, total, syncing };
  });

  /** 모든 계정 폴더를 가로지르는 검색 (REQ-F-040). */
  app.get<{ Querystring: { q: string } }>("/api/mail/search", async (req) => {
    const like = `%${(req.query.q ?? "").trim()}%`;
    if (like.length < 4) return { rows: [] };
    return {
      rows: db.prepare(
        `SELECT m.id, m.account_id, m.folder, m.from_name, m.from_addr, m.subject, m.snippet, m.date, m.seen, m.has_attach, a.name AS account_name, a.color
         FROM mail_messages m JOIN mail_accounts a ON a.id = m.account_id
         WHERE (m.subject LIKE ? OR m.from_addr LIKE ? OR m.from_name LIKE ? OR m.to_addrs LIKE ? OR m.snippet LIKE ? OR m.body_text LIKE ?) AND ${scopeSql(mailScope(req), "m.account_id")}
         ORDER BY m.date DESC LIMIT 200`,
      ).all(like, like, like, like, like, like),
    };
  });

  app.get<{ Params: { id: string }; Querystring: { images?: string } }>("/api/mail/messages/:id", async (req) => {
    const m = getMsg(Number(req.params.id));
    const parsed = await simpleParser(await loadSource(m));
    const text = parsed.text ?? "";
    db.prepare("UPDATE mail_messages SET body_text = ?, snippet = COALESCE(snippet, ?) WHERE id = ?").run(text.slice(0, 50_000), snippetOf(parsed), m.id);
    // 열면 바로 읽음 — 여기 먼저 표시하고(급한 메일·안 읽은 수에서 바로 빠지게) 메일 서버에는 뒤에서 알린다
    if (!m.seen) { db.prepare("UPDATE mail_messages SET seen = 1 WHERE id = ?").run(m.id); emit({ type: "mail" }); void setFlags([m.id], "\\Seen", true, undefined, whoOf(req)).catch((e) => revertSeen([m.id], false, e)); }
    const html = prepareHtml(parsed, req.query.images === "1");
    const addr = (v: ParsedMail["to"]) => (Array.isArray(v) ? v : v ? [v] : []).flatMap((x) => x.value.map((y) => ({ name: y.name, address: y.address })));
    return {
      id: m.id, accountId: m.account_id, folder: m.folder, subject: parsed.subject ?? m.subject, date: isoOrNull(parsed.date) ?? m.date,
      from: addr(parsed.from), to: addr(parsed.to), cc: addr(parsed.cc), messageId: parsed.messageId ?? m.message_id, references: parsed.references ?? null,
      html: html?.html ?? null, blockedImages: html?.blocked ?? 0, text,
      attachments: parsed.attachments.filter((x) => x.contentDisposition !== "inline" || !x.cid).map((x, i) => ({ index: i, filename: x.filename ?? `첨부${i + 1}`, size: x.size, contentType: x.contentType })),
      flagged: !!m.flagged, project: m.project,
      guard: (() => { const r = db.prepare("SELECT is_ad, risk, risk_why FROM mail_messages WHERE id = ?").get(m.id) as { is_ad: number; risk: number; risk_why: string | null }; return { ad: !!r.is_ad, risk: r.risk, level: riskLevel(r.risk), why: r.risk_why }; })(),
    };
  });

  app.get<{ Params: { id: string; idx: string } }>("/api/mail/messages/:id/attachments/:idx", async (req, reply) => {
    const m = getMsg(Number(req.params.id));
    const parsed = await simpleParser(await loadSource(m));
    const list = parsed.attachments.filter((x) => x.contentDisposition !== "inline" || !x.cid);
    const att = list[Number(req.params.idx)];
    if (!att) throw new HttpError(404, "첨부를 찾을 수 없습니다.");
    reply.header("Content-Type", "application/octet-stream");
    reply.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(att.filename ?? "attachment")}`);
    return reply.send(att.content);
  });

  /** 첨부 목록(이름·형식·크기) — 고객 분석에 넣을 파일 고르기용 */
  app.get<{ Params: { id: string } }>("/api/mail/messages/:id/attachment-list", async (req) => (await mailAttachments(Number(req.params.id))).map((a, i) => ({ index: i, filename: a.filename, contentType: a.contentType, size: a.content.length })));
  app.post<{ Body: { ids: number[]; seen?: boolean; flagged?: boolean; project?: string | null } }>("/api/mail/flags", async (req) => {
    const ids = req.body.ids ?? [];
    if (req.body.seen !== undefined) {
      // 읽음 표시는 여기 먼저 바꾸고 메일 서버 반영은 기다리지 않는다(여러 통이어도 바로)
      if (ids.length) db.prepare(`UPDATE mail_messages SET seen = ? WHERE id IN (${ids.map(() => "?").join(",")})`).run(req.body.seen ? 1 : 0, ...ids);
      emit({ type: "mail" });
      void setFlags(ids, "\\Seen", req.body.seen, undefined, whoOf(req)).catch((e) => revertSeen(ids, !req.body.seen, e));
    }
    if (req.body.flagged !== undefined) await setFlags(ids, "\\Flagged", req.body.flagged, undefined, whoOf(req));
    if (req.body.project !== undefined) db.prepare(`UPDATE mail_messages SET project = ? WHERE id IN (${ids.map(() => "?").join(",")})`).run(req.body.project, ...ids);
    return { ok: true };
  });

  /** 삭제: 기본은 휴지통. permanent 는 화면에서 두 번 확인한 뒤에만 (REQ-F-037 · REQ-SE-004). */
  app.post<{ Body: { ids: number[]; permanent?: boolean } }>("/api/mail/delete", async (req) => {
    const ids = req.body.ids ?? [];
    if (!ids.length) throw new HttpError(400, "지울 메일이 없습니다.");
    if (req.body.permanent) {
      assertWritable();
      for (const group of groupByBox(ids)) {
        const a = getAccount(group[0].account_id);
        await withImap(a, async (c) => {
          const lock = await c.getMailboxLock(group[0].folder);
          try {
            await c.messageDelete(group.map((m) => m.uid).join(","), { uid: true });
          } finally {
            lock.release();
          }
        });
        db.prepare(`DELETE FROM mail_messages WHERE id IN (${group.map(() => "?").join(",")})`).run(...group.map((m) => m.id));
        dropSources(group.map((m) => m.id));
      }
      emit({ type: "mail" });
      activity("mail", `메일 영구 삭제 ${ids.length}통`);
      return { done: ids.length };
    }
    const done = await moveMessages(ids, { trash: true, who: whoOf(req) });
    activity("mail", `메일 휴지통으로 ${done}통`);
    return { done };
  });

  app.post<{ Body: { ids: number[]; folder: string } }>("/api/mail/move", async (req) => {
    if (!req.body.folder?.trim()) throw new HttpError(400, "폴더가 필요합니다.");
    return { done: await moveMessages(req.body.ids ?? [], { folder: req.body.folder.trim(), who: whoOf(req) }) };
  });

  /** 공통 폴더: 모든 계정에 같은 이름으로 만든다. */
  app.post<{ Body: { name: string } }>("/api/mail/folders/all", async (req) => {
    assertWritable();
    const name = String(req.body.name ?? "").trim();
    if (!name) throw new HttpError(400, "폴더 이름을 적어 주세요.");
    const out: string[] = [];
    for (const a of db.prepare("SELECT * FROM mail_accounts WHERE sync_enabled = 1").all() as Account[]) {
      await withImap(a, (c) => ensureFolder(a, c, name)).then(() => out.push(a.name)).catch(() => {});
    }
    emit({ type: "mail" });
    return { created: out };
  });

  // 메일 보호 (광고·위험)
  app.get("/api/mail/guard", async () => ({
    conf: guardConf(), db: threatDbInfo(), pending: await applyGuard(null, "inbox", true),
    stats: db.prepare("SELECT COALESCE(SUM(is_ad), 0) AS ads, COALESCE(SUM(risk >= 5), 0) AS risky, COALESCE(SUM(risk >= 3 AND risk < 5), 0) AS suspect FROM mail_messages").get(),
  }));
  app.put<{ Body: Partial<Guard> }>("/api/mail/guard", async (req) => {
    const b = req.body;
    if (b.ads && !["off", "mark", "folder", "trash"].includes(b.ads)) throw new HttpError(400, "광고 처리 방법이 올바르지 않습니다.");
    if (b.risky && !["off", "mark", "junk", "trash"].includes(b.risky)) throw new HttpError(400, "위험 메일 처리 방법이 올바르지 않습니다.");
    return setGuard({ ...b, ...(b.allow ? { allow: b.allow.map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, 300) } : {}) });
  });
  app.post("/api/mail/guard/apply", async () => { assertWritable(); return applyGuard(null, "inbox"); });
  app.post("/api/mail/guard/db", async () => refreshThreatDb(true));
  /** 이미 받아 둔 받은편지함 메일도 다시 판정(머리글만 다시 받음). */
  app.post("/api/mail/guard/rescan", async () => {
    const g = guardConf();
    let n = 0;
    for (const a of db.prepare("SELECT * FROM mail_accounts WHERE sync_enabled = 1").all() as Account[]) {
      await withImap(a, async (c) => {
        const rows = db.prepare("SELECT uid, snippet, body_text FROM mail_messages WHERE account_id = ? AND folder = 'INBOX'").all(a.id) as { uid: number; snippet: string | null; body_text: string | null }[];
        if (!rows.length) return;
        const text = new Map(rows.map((r) => [r.uid, `${r.snippet ?? ""} ${r.body_text ?? ""}`]));
        const lock = await c.getMailboxLock("INBOX");
        try {
          const upd = db.prepare("UPDATE mail_messages SET is_ad = ?, risk = ?, risk_why = ? WHERE account_id = ? AND folder = 'INBOX' AND uid = ?");
          for await (const m of c.fetch(rows.map((r) => r.uid).join(","), { uid: true, envelope: true, bodyStructure: true, headers: GUARD_HEADERS }, { uid: true })) {
            const from = m.envelope?.from?.[0];
            const v = judge({ headers: m.headers?.toString("utf8"), fromName: from?.name, fromAddr: from?.address, subject: m.envelope?.subject, bodyStructure: m.bodyStructure, links: linkHosts("", text.get(m.uid) ?? "") }, g);
            upd.run(v.ad ? 1 : 0, v.risk, v.why.length ? v.why.join(" · ") : null, a.id, m.uid);
            n++;
          }
        } finally { lock.release(); }
      }).catch(() => {});
    }
    emit({ type: "mail" });
    return { checked: n };
  });

  app.post<{ Body: { accountId: number; name: string } }>("/api/mail/folders", async (req) => {
    const a = getAccount(req.body.accountId);
    const name = req.body.name?.trim();
    if (!name) throw new HttpError(400, "폴더 이름이 필요합니다.");
    await withImap(a, async (c) => { await c.mailboxCreate(name); await syncFolders(a, c); });
    emit({ type: "mail" });
    return { ok: true };
  });
  app.put<{ Body: { accountId: number; path: string; newName: string } }>("/api/mail/folders", async (req) => {
    const a = getAccount(req.body.accountId);
    await withImap(a, async (c) => { await c.mailboxRename(req.body.path, req.body.newName.trim()); await syncFolders(a, c); });
    db.prepare("UPDATE mail_messages SET folder = ? WHERE account_id = ? AND folder = ?").run(req.body.newName.trim(), a.id, req.body.path);
    emit({ type: "mail" });
    return { ok: true };
  });
  app.delete<{ Body: { accountId: number; path: string } }>("/api/mail/folders", async (req) => {
    const a = getAccount(req.body.accountId);
    if (req.body.path.toUpperCase() === "INBOX") throw new HttpError(400, "받은편지함은 지울 수 없습니다.");
    await withImap(a, async (c) => { await c.mailboxDelete(req.body.path); await syncFolders(a, c); });
    emit({ type: "mail" });
    return { ok: true };
  });

  // 발송 (REQ-F-035) — 첨부는 올린 파일만
  app.post("/api/mail/send", async (req) => {
    assertWritable();
    const fields: Record<string, string> = {};
    const uploads: { filename: string; content: Buffer }[] = [];
    for await (const part of req.parts()) {
      if (part.type === "file") uploads.push({ filename: part.filename, content: await part.toBuffer() });
      else fields[part.fieldname] = String(part.value);
    }
    const a = getAccount(Number(fields.accountId));
    if (!fields.to?.trim()) throw new HttpError(400, "받는 사람이 필요합니다.");
    const pass = decrypt(a.secret_enc);
    const mail = {
      from: { name: a.name, address: a.address }, to: fields.to, cc: fields.cc || undefined, bcc: fields.bcc || undefined,
      subject: fields.subject || "(제목 없음)", text: fields.text || undefined, html: fields.html || undefined,
      inReplyTo: fields.inReplyTo || undefined, references: fields.references || undefined,
      attachments: uploads,
    };
    const tr = nodemailer.createTransport({ host: a.smtp_host, port: a.smtp_port, secure: !!a.smtp_secure, auth: { user: a.username, pass } });
    try {
      await tr.sendMail(mail);
    } catch (e) {
      throw new HttpError(502, redact(`보내기 실패: ${(e as Error).message}`, pass), "SMTP");
    } finally {
      tr.close();
    }
    // Gmail 은 서버가 보낸편지함에 자동 저장한다. 나머지는 직접 넣는다.
    if (!/gmail\.com$/i.test(a.smtp_host)) {
      const sent = specialFolder(a.id, "\\Sent");
      if (sent) {
        const raw = await new MailComposer(mail).compile().build();
        await withImap(a, async (c) => { await c.append(sent, raw, ["\\Seen"]); }).catch(() => {});
      }
    }
    activity("mail", `보냄: ${mail.subject} → ${fields.to}`, "/mail");
    return { ok: true };
  });

  // 규칙
  app.get("/api/mail/rules", async () => db.prepare("SELECT * FROM mail_rules ORDER BY id DESC").all());

  /** 직접 만든 조건으로 지금 해당하는 메일을 미리 본다. */
  app.post<{ Body: { condition: Cond; action: Act } }>("/api/mail/rules/preview", async (req) => {
    const { cond } = parseRule(req.body);
    const hits = matchRows(cond, "inbox");
    return { matchCount: hits.length, preview: previewOf(hits) };
  });

  app.post<{ Body: { text: string; condition: Cond; action: Act; applyNow: boolean; expectedCount?: number } }>("/api/mail/rules", async (req) => {
    const { cond, act } = parseRule(req.body);
    const name = req.body.text?.trim() || "이름 없는 규칙";
    const r = db.prepare("INSERT INTO mail_rules (natural_text, condition, action, created_at) VALUES (?, ?, ?, ?)").run(name, JSON.stringify(cond), JSON.stringify(act), now());
    let applied = 0;
    if (req.body.applyNow) {
      const hits = matchRows(cond, "inbox");
      if (req.body.expectedCount !== undefined && hits.length !== req.body.expectedCount)
        throw new HttpError(409, `미리보기 이후 대상이 바뀌었습니다(${req.body.expectedCount} → ${hits.length}). 다시 미리보기 해 주세요.`, "STALE");
      applied = await runAction(hits.map((m) => m.id), act, `규칙: ${name}`);
      db.prepare("UPDATE mail_rules SET applied_count = ? WHERE id = ?").run(applied, r.lastInsertRowid);
    }
    activity("mail", `규칙 저장 "${name}"${applied ? ` — 기존 ${applied}통 적용` : ""}`, "/mail/rules");
    return { id: Number(r.lastInsertRowid), applied };
  });

  /** 켜기/끄기, 또는 이름·조건·동작 고치기. 고친 규칙은 새 메일부터 적용된다. */
  app.put<{ Params: { id: string }; Body: { enabled?: boolean; text?: string; condition?: Cond; action?: Act } }>("/api/mail/rules/:id", async (req) => {
    const id = Number(req.params.id);
    if (!db.prepare("SELECT id FROM mail_rules WHERE id = ?").get(id)) throw new HttpError(404, "규칙을 찾을 수 없습니다.");
    if (req.body.enabled !== undefined) db.prepare("UPDATE mail_rules SET enabled = ? WHERE id = ?").run(req.body.enabled ? 1 : 0, id);
    if (req.body.condition || req.body.action) {
      const { cond, act } = parseRule(req.body as { condition: Cond; action: Act });
      db.prepare("UPDATE mail_rules SET natural_text = ?, condition = ?, action = ? WHERE id = ?").run(req.body.text?.trim() || "이름 없는 규칙", JSON.stringify(cond), JSON.stringify(act), id);
    }
    return { ok: true };
  });

  /** 저장한 규칙을 지금 받은편지함 전체에 한 번 돌린다. */
  app.post<{ Params: { id: string }; Body: { expectedCount?: number } }>("/api/mail/rules/:id/run", async (req) => {
    const r = db.prepare("SELECT * FROM mail_rules WHERE id = ?").get(Number(req.params.id)) as { id: number; condition: string; action: string; natural_text: string } | undefined;
    if (!r) throw new HttpError(404, "규칙을 찾을 수 없습니다.");
    const hits = matchRows(JSON.parse(r.condition), "inbox");
    if (req.body?.expectedCount !== undefined && hits.length !== req.body.expectedCount)
      throw new HttpError(409, `확인 이후 대상이 바뀌었습니다(${req.body.expectedCount} → ${hits.length}). 다시 눌러 주세요.`, "STALE");
    const n = await runAction(hits.map((m) => m.id), JSON.parse(r.action), `규칙: ${r.natural_text}`);
    db.prepare("UPDATE mail_rules SET applied_count = applied_count + ? WHERE id = ?").run(n, r.id);
    activity("mail", `규칙 실행 "${r.natural_text}" — ${n}통`, "/mail/rules");
    return { applied: n };
  });

  app.get<{ Params: { id: string } }>("/api/mail/rules/:id/preview", async (req) => {
    const r = db.prepare("SELECT condition FROM mail_rules WHERE id = ?").get(Number(req.params.id)) as { condition: string } | undefined;
    if (!r) throw new HttpError(404, "규칙을 찾을 수 없습니다.");
    const hits = matchRows(JSON.parse(r.condition), "inbox");
    return { matchCount: hits.length, preview: previewOf(hits) };
  });
  app.delete<{ Params: { id: string } }>("/api/mail/rules/:id", async (req) => {
    db.prepare("DELETE FROM mail_rules WHERE id = ?").run(Number(req.params.id));
    return { ok: true };
  });
}
