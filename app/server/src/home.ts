import { mailScope, scopeSql, whoOf } from "./profiles.js";
import type { FastifyInstance } from "fastify";
import { db, getSetting, now, setSetting } from "./db.js";
import { activity, emit } from "./events.js";
import { HttpError } from "./fsguard.js";
import { syncAll } from "./mail.js";
import { refreshFeeds } from "./feeds.js";
import { refreshThreatDb } from "./mailguard.js";

// ───────── 수집 스케줄 (REQ-F-006 · REQ-NF-007)
type Collector = { name: string; label: string; defaultMin: number; run: () => Promise<unknown> };
const collectors: Collector[] = [
  { name: "mail-sync", label: "메일 동기화", defaultMin: 10, run: async () => { const failed = await syncAll(); if (failed) throw new Error(`${failed}개 계정 실패`); } },
  { name: "news", label: "뉴스 받기", defaultMin: 60, run: async () => { await refreshFeeds(); } },
  { name: "threat-db", label: "위험 메일 DB(피싱 도메인) 받기", defaultMin: 1440, run: async () => { const r = await refreshThreatDb(); if (r.error) throw new Error(r.error); } },
];
type RunRow = { name: string; last_run: string | null; last_ok: string | null; last_error: string | null; interval_min: number | null; paused: number };
const running = new Set<string>();

const runRow = (name: string) => db.prepare("SELECT * FROM collector_runs WHERE name = ?").get(name) as RunRow | undefined;

async function runCollector(c: Collector) {
  if (running.has(c.name)) return;
  running.add(c.name);
  const t = now();
  db.prepare("INSERT INTO collector_runs (name, last_run) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET last_run = excluded.last_run").run(c.name, t);
  try {
    await c.run();
    db.prepare("UPDATE collector_runs SET last_ok = ?, last_error = NULL WHERE name = ?").run(now(), c.name);
  } catch (e) {
    db.prepare("UPDATE collector_runs SET last_error = ? WHERE name = ?").run((e as Error).message, c.name);
  } finally {
    running.delete(c.name);
  }
}

/** 1분마다 기한이 된 수집을 돌린다. 꺼져 있던 동안 놓친 수집은 다음 확인 때 한 번만 따라잡는다. */
export function startScheduler() {
  const tick = () => {
    for (const c of collectors) {
      const r = runRow(c.name);
      if (r?.paused) continue;
      const every = (r?.interval_min ?? c.defaultMin) * 60_000;
      if (!r?.last_run || Date.now() - Date.parse(r.last_run) >= every) void runCollector(c);
    }
  };
  setTimeout(tick, 3_000);
  setInterval(tick, 60_000);
}

// ───────── 결정 띠 (시그니처) — 지금 사용자가 정해야 할 것만, 최대 3개
type Decision = { kind: string; count: number; label: string; detail?: string; link: string; weight: number };

async function decisions(scope: number[] | null = null): Promise<Decision[]> {
  const out: Decision[] = [];
  const mailErr = db.prepare("SELECT COUNT(*) AS n FROM mail_accounts WHERE last_error IS NOT NULL").get() as { n: number };
  if (mailErr.n) out.push({ kind: "error", count: mailErr.n, label: "메일 계정 연결 확인", detail: "동기화가 실패했습니다", link: "/settings", weight: 100 });
  const failing = db.prepare("SELECT COUNT(*) AS n FROM collector_runs WHERE last_error IS NOT NULL AND paused = 0").get() as { n: number };
  if (failing.n && !mailErr.n) out.push({ kind: "error", count: failing.n, label: "수집 실패", detail: "설정에서 원인을 확인하세요", link: "/settings", weight: 90 });
  const unread = db.prepare(`SELECT COUNT(*) AS n FROM mail_messages WHERE folder = 'INBOX' AND seen = 0 AND ${scopeSql(scope, "account_id")}`).get() as { n: number };
  if (unread.n) out.push({ kind: "mail", count: unread.n, label: "안 읽은 메일", link: "/mail?unread=1", weight: 60 });
  return out.sort((a, b) => b.weight - a.weight).slice(0, 3);
}

// ───────── 설정
type Appearance = { accent: string; density: "comfortable" | "compact"; theme: "light" | "dark" | "system"; style: "basic" | "pastel" | "pop" | "paper" };
const APPEARANCE_DEFAULTS: Appearance = { accent: "#FFCC00", density: "comfortable", theme: "system", style: "basic" };

export function registerHome(app: FastifyInstance) {
  app.get("/api/dashboard", async (req) => {
    const scope = mailScope(req); // 휴대폰 계정은 정해 준 메일 계정만 센다
    const unread = db.prepare(`SELECT COUNT(*) AS n FROM mail_messages WHERE folder = 'INBOX' AND seen = 0 AND ${scopeSql(scope, "account_id")}`).get() as { n: number };
    const accounts = db.prepare(`SELECT COUNT(*) AS n FROM mail_accounts WHERE ${scopeSql(scope, "id")}`).get() as { n: number };
    const recentMail = db.prepare(
      "SELECT m.id, m.from_name, m.from_addr, m.subject, m.date, a.name AS account_name, a.color FROM mail_messages m JOIN mail_accounts a ON a.id = m.account_id WHERE " + scopeSql(scope, "m.account_id") + " AND m.folder = 'INBOX' AND m.seen = 0 ORDER BY m.date DESC LIMIT 5",
    ).all();
    return {
      decisions: await decisions(scope),
      today: {
        unreadMail: unread.n, mailAccounts: accounts.n, recentMail,      },
      board: db.prepare("SELECT at, kind, text, link FROM activity ORDER BY id DESC LIMIT 14").all(),
    };
  });

  app.get<{ Querystring: { all?: string; limit?: string } }>("/api/notifications", async (req) => {
    const who = whoOf(req);
    const unread = (db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE read = 0 AND who = ?").get(who) as { n: number }).n;
    const items = db.prepare(`SELECT * FROM notifications WHERE who = ? ${req.query.all ? "" : "AND read = 0"} ORDER BY id DESC LIMIT ?`).all(who, Math.min(500, Math.max(1, Number(req.query.limit) || 100))) as { link: string | null; read: number }[];
    const scope = mailScope(req);
    if (scope === null) return { unread, items };
    // 휴대폰 계정: 볼 수 없는 메일을 가리키는 알림(보낸 사람·제목이 들어 있음)은 뺀다
    const ok = (link: string | null) => {
      const m = /^\/mail\?open=(\d+)/.exec(link ?? "");
      if (!m) return true;
      const a = (db.prepare("SELECT account_id FROM mail_messages WHERE id = ?").get(Number(m[1])) as { account_id: number } | undefined)?.account_id;
      return a != null && scope.includes(a);
    };
    const shown = items.filter((n) => ok(n.link));
    return { unread: Math.max(0, unread - items.filter((n) => !n.read && !ok(n.link)).length), items: shown };
  });
  app.post<{ Body: { ids?: number[]; all?: boolean; clear?: boolean } }>("/api/notifications/read", async (req) => {
    const who = whoOf(req);
    if (req.body.clear) db.prepare("DELETE FROM notifications WHERE read = 1 AND who = ?").run(who);
    else if (req.body.all) db.prepare("UPDATE notifications SET read = 1 WHERE who = ?").run(who);
    else for (const id of req.body.ids ?? []) db.prepare("UPDATE notifications SET read = 1 WHERE id = ? AND who = ?").run(id, who);
    emit({ type: "notification", id: 0 });
    return { ok: true };
  });

  app.get("/api/settings", async () => ({
    appearance: { ...APPEARANCE_DEFAULTS, ...getSetting<Partial<Appearance>>("appearance", {}) },
    collectors: collectors.map((c) => {
      const r = runRow(c.name);
      return { name: c.name, label: c.label, intervalMin: r?.interval_min ?? c.defaultMin, paused: !!r?.paused, lastRun: r?.last_run ?? null, lastOk: r?.last_ok ?? null, lastError: r?.last_error ?? null, running: running.has(c.name) };
    }),
  }));

  app.put<{ Body: Partial<Appearance> }>("/api/settings/appearance", async (req) => {
    const cur = { ...APPEARANCE_DEFAULTS, ...getSetting<Partial<Appearance>>("appearance", {}) };
    const next = { ...cur, ...req.body };
    if (!/^#[0-9a-f]{6}$/i.test(next.accent)) throw new HttpError(400, "색은 #RRGGBB 형식이어야 합니다.");
    if (!["basic", "pastel", "pop", "paper"].includes(next.style)) throw new HttpError(400, "없는 테마입니다.");
    setSetting("appearance", next);
    return next;
  });

  app.put<{ Params: { name: string }; Body: { intervalMin?: number; paused?: boolean; runNow?: boolean } }>("/api/collectors/:name", async (req) => {
    const c = collectors.find((x) => x.name === req.params.name);
    if (!c) throw new HttpError(404, "수집 항목을 찾을 수 없습니다.");
    const r = runRow(c.name);
    db.prepare(`INSERT INTO collector_runs (name, interval_min, paused) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET interval_min = excluded.interval_min, paused = excluded.paused`).run(
      c.name, req.body.intervalMin ?? r?.interval_min ?? c.defaultMin, req.body.paused === undefined ? (r?.paused ?? 0) : req.body.paused ? 1 : 0,
    );
    if (req.body.runNow) void runCollector(c);
    return { ok: true };
  });
}
