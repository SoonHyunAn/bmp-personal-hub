/**
 * PC 지킴이(2026-11-20) — 가볍게 감시하는 백신 보조. 악성코드 엔진은 직접 만들지 않고 Windows Defender 를 쓴다.
 *  - 30분마다 스냅샷(scripts/pc-snapshot.ps1, 읽기만): 시작 프로그램·서비스·예약 작업·설치 프로그램·Defender 상태·탐지 기록
 *  - 지난 스냅샷과 비교해 새로 생긴 시작 프로그램·서비스·예약 작업·설치 프로그램, 새 탐지, 실시간 보호 꺼짐을 알린다
 *  - 은행·공공 사이트 보안 프로그램(구라제거기가 지우는 종류)을 골라 보여 주고, 누르면 그 프로그램의 제거 도구를 띄운다
 *  - Defender 빠른 검사를 BMP 에서 시작할 수 있다(MpCmdRun)
 * 제거·검사 실행은 PC 앞에서만(원격 막음). 시스템 설정은 바꾸지 않는다.
 */
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { db, getSetting, now, setSetting } from "./db.js";
import { HttpError } from "./fsguard.js";
import { notify } from "./events.js";
import { isRemote } from "./remote.js";
import { registerWifi } from "./wifi.js";
import fs from "node:fs";
import { startupRemoveScript, startupRestoreScript } from "./pcstartup.js";
import { config } from "./config.js";
import { buildScript, quoteExe } from "./pcclean.js";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "pc-snapshot.ps1");
const MPCMD = "C:\\Program Files\\Windows Defender\\MpCmdRun.exe";

db.exec(`CREATE TABLE IF NOT EXISTS pc_events (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, action TEXT NOT NULL, name TEXT NOT NULL, detail TEXT, seen INTEGER NOT NULL DEFAULT 0)`);

type Startup = { name: string; cmd: string; where: string };
type Service = { name: string; display: string; path: string | null; mode: string; state: string };
type Task = { name: string; state: string; exec: string };
type Program = { name: string; publisher: string | null; version: string | null; date: string | null; uninstall: string | null; quiet?: string | null; key: string };
type Threat = { at: string; id: string; threat: string | null; res: string; action: string };
type Snap = { at: string; startup: Startup[]; services: Service[]; tasks: Task[]; programs: Program[]; defender: { on: boolean; realtime: boolean; sig: string | null; quick: string | null; full: string | null } | null; threats: Threat[] };

/** 은행·공공 사이트 보안 프로그램(이름 기준) — 구라제거기가 다루는 종류 */
const BANKING = /nProtect|TouchEn|Veraport|IPinside|CrossEX|CrossWeb|Delfino|MagicLine|INISAFE|AnySign|KSign|Xecure|ASTx|AhnLab Safe Transaction|AhnLab Online Security|Wizvera|KeySharp|Interezen|SignKorea|UniSign|K-Defense|nos[ -]?Key|KeyPro|SafeTransaction|SoftForum|Initech|Dream Security|RaonSecure|MagicPKI|AnySign4PC|CertRelay|NXKey/i;
/** 타사(윈도 기본 아닌) 서비스만 감시 — 윈도 폴더 안 실행 파일은 뺀다 */
const thirdParty = (s: Service) => !!s.path && !/^"?[a-z]:\\windows\\/i.test(s.path);

let running: Promise<Snap> | null = null;
function takeSnapshot(): Promise<Snap> {
  running ??= new Promise<Snap>((ok, no) =>
    execFile("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], { windowsHide: true, timeout: 120_000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8" }, (e, out) => {
      if (e) return no(new HttpError(502, `스냅샷 실패: ${String(e.message).slice(0, 200)}`));
      try {
        const j = JSON.parse(String(out).replace(/^\uFEFF/, "").trim());
        const arr = <T>(x: T[] | T | null | undefined): T[] => (Array.isArray(x) ? x : x ? [x] : []);
        ok({ at: now(), startup: arr(j.startup), services: arr(j.services), tasks: arr(j.tasks), programs: arr(j.programs), defender: j.defender && Object.keys(j.defender).length ? j.defender : null, threats: arr(j.threats) });
      } catch { no(new HttpError(502, "스냅샷 결과를 읽지 못했습니다.")); }
    })).finally(() => { running = null; });
  return running;
}

const last = () => getSetting<Snap | null>("pcSnap", null);
function event(kind: string, action: string, name: string, detail?: string) {
  db.prepare("INSERT INTO pc_events (at, kind, action, name, detail) VALUES (?, ?, ?, ?, ?)").run(now(), kind, action, name, detail?.slice(0, 2000) ?? null);
  db.prepare("DELETE FROM pc_events WHERE id <= (SELECT id FROM pc_events ORDER BY id DESC LIMIT 1 OFFSET 3000)").run();
}
const KIND_KO: Record<string, string> = { startup: "시작 프로그램", service: "서비스", task: "예약 작업", program: "설치 프로그램", threat: "Defender 탐지", defender: "Defender" };

/** 스냅샷을 찍고 지난 것과 비교 — 새로 생긴 것·없어진 것을 기록하고 새로 생긴 것은 알린다 */
export async function refreshPc() {
  const prev = last();
  const cur = await takeSnapshot();
  setSetting("pcSnap", cur);
  if (!prev) { event("defender", "기준", "처음 스냅샷", `시작 ${cur.startup.length} · 서비스 ${cur.services.length} · 예약 작업 ${cur.tasks.length} · 프로그램 ${cur.programs.length}`); return { first: true, added: 0 }; }
  const added: string[] = [];
  const diff = <T>(kind: string, a: T[], b: T[], key: (x: T) => string, label: (x: T) => string, detail: (x: T) => string) => {
    const pa = new Map(a.map((x) => [key(x), x])), pb = new Map(b.map((x) => [key(x), x]));
    for (const [k, x] of pb) if (!pa.has(k)) { event(kind, "새로", label(x), detail(x)); added.push(`${KIND_KO[kind]}: ${label(x)}`); }
    for (const [k, x] of pa) if (!pb.has(k)) event(kind, "없어짐", label(x), detail(x));
  };
  diff("startup", prev.startup, cur.startup, (x) => `${x.name}|${x.cmd}`, (x) => x.name, (x) => `${x.cmd} (${x.where})`);
  diff("service", prev.services.filter(thirdParty), cur.services.filter(thirdParty), (x) => `${x.name}|${x.path}`, (x) => x.display || x.name, (x) => `${x.path} · ${x.mode}`);
  diff("task", prev.tasks, cur.tasks, (x) => `${x.name}|${x.exec}`, (x) => x.name, (x) => x.exec);
  diff("program", prev.programs, cur.programs, (x) => `${x.key}|${x.name}`, (x) => `${x.name}${x.version ? ` ${x.version}` : ""}`, (x) => `${x.publisher ?? ""}${BANKING.test(x.name) ? " · 은행·공공 보안 프로그램" : ""}`);
  const seenThreat = new Set(prev.threats.map((t) => `${t.id}|${t.at}`));
  for (const t of cur.threats) if (!seenThreat.has(`${t.id}|${t.at}`)) { event("threat", "탐지", t.threat ?? t.id, `${t.res} · 처리 ${t.action === "True" ? "됨" : "안 됨"}`); added.push(`Defender 탐지: ${t.threat ?? t.id}`); }
  if (prev.defender?.realtime && cur.defender && !cur.defender.realtime) {
    event("defender", "꺼짐", "실시간 보호가 꺼졌습니다");
    notify("urgent", "Windows Defender 실시간 보호가 꺼졌습니다", "직접 끈 게 아니면 확인하세요.", "/pc", `pc-rt-${now().slice(0, 13)}`);
  }
  if (added.length) notify("pc", `PC 지킴이: 새로 생긴 것 ${added.length}개`, added.slice(0, 6).join("\n"), "/pc#pc-events", `pc-${now().slice(0, 16)}`);
  return { first: false, added: added.length };
}

// ───────── Defender 빠른 검사
let scan: { running: boolean; started: string | null; ended: string | null; result: string | null } = { running: false, started: null, ended: null, result: null };
function quickScan() {
  if (scan.running) return scan;
  scan = { running: true, started: now(), ended: null, result: null };
  const c = spawn(MPCMD, ["-Scan", "-ScanType", "1"], { windowsHide: true });
  let out = "";
  c.stdout.on("data", (x) => (out += x)); c.stderr.on("data", (x) => (out += x));
  c.on("error", (e) => { scan = { ...scan, running: false, ended: now(), result: `실행 실패: ${e.message}` }; });
  c.on("close", (code) => {
    const found = /found\s+(\d+)\s+threats?/i.exec(out)?.[1];
    scan = { ...scan, running: false, ended: now(), result: code === 0 ? (found && found !== "0" ? `위협 ${found}개 발견` : "위협 없음") : `끝남(코드 ${code}) ${out.trim().split("\n").slice(-2).join(" ").slice(0, 200)}` };
    event("defender", "검사", "빠른 검사", scan.result ?? "");
    if (code !== 0 || (found && found !== "0")) notify("pc", "Defender 빠른 검사 결과", scan.result ?? "", "/pc", `pcscan-${now().slice(0, 16)}`);
    void refreshPc().catch(() => {});
  });
  return scan;
}

export function registerPcGuard(app: FastifyInstance) {
  const pcOnly = (req: Parameters<typeof isRemote>[0]) => { if (isRemote(req)) throw new HttpError(403, "PC 앞에서만 할 수 있습니다."); };
  // 서버가 뜨고 2분 뒤 한 번, 그 뒤 30분마다
  setTimeout(() => void refreshPc().catch(() => {}), 120_000).unref();
  setInterval(() => void refreshPc().catch(() => {}), 30 * 60_000).unref();

  app.get("/api/pc/status", async () => {
    const s = last();
    const unseen = (db.prepare("SELECT COUNT(*) AS n FROM pc_events WHERE seen = 0 AND action IN ('새로', '탐지', '꺼짐')").get() as { n: number }).n;
    if (!s) return { at: null, unseen, scan };
    return {
      at: s.at, unseen, scan, defender: s.defender, threats: s.threats,
      startup: s.startup, tasks: s.tasks, services: s.services.filter(thirdParty),
      programs: s.programs.map((p) => ({ ...p, banking: BANKING.test(p.name), uninstall: !!p.uninstall })).sort((a, b) => Number(b.banking) - Number(a.banking) || a.name.localeCompare(b.name)),
      counts: { services: s.services.length },
    };
  });
  app.get("/api/pc/events", async () => db.prepare("SELECT * FROM pc_events ORDER BY id DESC LIMIT 300").all());
  app.post("/api/pc/events/seen", async () => { db.prepare("UPDATE pc_events SET seen = 1 WHERE seen = 0").run(); return { ok: true }; });
  app.post("/api/pc/refresh", async (req) => { pcOnly(req); return refreshPc(); });
  app.post("/api/pc/scan", async (req) => { pcOnly(req); return quickScan(); });
  registerWifi(app, pcOnly);
  /** 설치 프로그램 제거 — 그 프로그램이 등록한 제거 도구를 띄운다(사용자가 그 창에서 진행). 관리자 권한이 필요하면 윈도가 묻는다 */
  app.post<{ Body: { key: string } }>("/api/pc/uninstall", async (req) => {
    pcOnly(req);
    const p = last()?.programs.find((x) => x.key === String(req.body.key));
    if (!p?.uninstall) throw new HttpError(404, "제거 정보가 없는 프로그램입니다(윈도 설정 > 앱에서 지우세요).");
    let cmd = quoteExe(p.uninstall.trim());
    // MsiExec /I{GUID} 는 '바꾸기' 창 — 제거(/X)로 연다
    cmd = cmd.replace(/^(msiexec(\.exe)?)\s+\/I\s*(\{[0-9A-F-]+\})/i, "$1 /X$3");
    const c = spawn(cmd, { shell: true, detached: true, stdio: "ignore", windowsHide: false });
    c.unref();
    event("program", "제거 시작", p.name, cmd);
    return { ok: true, name: p.name };
  });
  /** 시작 프로그램 삭제(2026-11-28) — 레지스트리 Run 값은 지우고(값은 되살리기용으로 설정에 보관), 시작 폴더 바로 가기는 BMP 데이터 폴더로 옮긴다.
   *  HKLM·모든 사용자 시작 폴더는 관리자 승인 창이 PC 화면에 뜬다. 지운 뒤 스냅샷을 다시 떠서 사라졌는지 본다 */
  const REMOVED = "pc-startup-removed";
  type Removed = { id: string; name: string; cmd: string; where: string; at: string; file?: string };
  const runPs = (script: string, admin: boolean) => new Promise<number>((ok) => {
    const file = path.join(config.dataDir, "cache", `pc-startup-${Date.now()}.ps1`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "﻿" + script, "utf8");
    const arg = admin
      ? ["-NoProfile", "-NonInteractive", "-Command", `try { $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${file}"'; exit $p.ExitCode } catch { exit 1223 }`]
      : ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file];
    const c = spawn("powershell", arg, { windowsHide: true });
    c.on("close", (code) => { fs.rm(file, { force: true }, () => {}); ok(code ?? 1); });
  });
  app.get("/api/pc/startup/removed", async () => getSetting<Removed[]>(REMOVED, []));
  app.post<{ Body: { name: string; where: string } }>("/api/pc/startup/remove", async (req) => {
    pcOnly(req);
    const it = last()?.startup.find((x) => x.name === String(req.body?.name) && x.where === String(req.body?.where));
    if (!it) throw new HttpError(404, "목록에 없는 시작 프로그램입니다. 새로 고침 뒤 다시 하세요.");
    const plan = startupRemoveScript(it, path.join(config.dataDir, "startup-backup"));
    if (!plan) throw new HttpError(400, `이 위치(${it.where})의 시작 프로그램은 여기서 지울 수 없습니다. 작업 관리자 > 시작 앱에서 끄세요.`);
    const code = await runPs(plan.script, plan.admin);
    if (code === 1223) throw new HttpError(409, "관리자 승인을 취소해 지우지 않았습니다.");
    try { await refreshPc(); } catch { /* 다음 확인에서 */ }
    if (last()?.startup.some((x) => x.name === it.name && x.where === it.where)) throw new HttpError(500, "지우지 못했습니다(권한·파일 잠김). 작업 관리자 > 시작 앱에서 끄세요.");
    const rec: Removed = { id: `${Date.now()}`, name: it.name, cmd: it.cmd, where: it.where, at: now(), ...(plan.file ? { file: plan.file } : {}) };
    setSetting(REMOVED, [rec, ...getSetting<Removed[]>(REMOVED, [])].slice(0, 50));
    event("startup", "삭제", it.name, `${it.cmd} (${it.where})`);
    return { ok: true, removed: rec };
  });
  /** 되살리기 — 서버가 보관한 삭제 기록으로만(임의 명령을 시작 프로그램에 넣지 못하게) */
  app.post<{ Body: { id: string } }>("/api/pc/startup/restore", async (req) => {
    pcOnly(req);
    const list = getSetting<Removed[]>(REMOVED, []);
    const r = list.find((x) => x.id === String(req.body?.id));
    if (!r) throw new HttpError(404, "삭제 기록이 없습니다.");
    const plan = startupRestoreScript(r);
    if (!plan) throw new HttpError(400, "되살릴 수 없는 기록입니다.");
    const code = await runPs(plan.script, plan.admin);
    if (code === 1223) throw new HttpError(409, "관리자 승인을 취소했습니다.");
    if (code !== 0) throw new HttpError(500, "되살리지 못했습니다.");
    setSetting(REMOVED, list.filter((x) => x.id !== r.id));
    try { await refreshPc(); } catch { /* 다음 확인에서 */ }
    event("startup", "되살림", r.name, r.where);
    return { ok: true };
  });
  /** 일괄 삭제(구라제거기식) — 고른 것을 관리자 승인 1회로 순서대로 제거, 끝나면 다시 확인해 지워진/남은 것 기록 */
  let batch: { running: boolean; names: string[]; result: string | null } = { running: false, names: [], result: null };
  app.get("/api/pc/uninstall-batch", async () => batch);
  app.post<{ Body: { keys: string[] } }>("/api/pc/uninstall-batch", async (req) => {
    pcOnly(req);
    if (batch.running) throw new HttpError(409, "이미 지우는 중입니다.");
    const keys = new Set((Array.isArray(req.body?.keys) ? req.body.keys : []).map(String));
    const items = (last()?.programs ?? []).filter((p) => keys.has(p.key) && p.uninstall);
    if (!items.length) throw new HttpError(400, "지울 수 있는 프로그램을 고르세요.");
    const file = path.join(config.dataDir, "cache", `pc-uninstall-${Date.now()}.ps1`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "﻿" + buildScript(items), "utf8");
    batch = { running: true, names: items.map((p) => p.name), result: null };
    event("program", "일괄 제거 시작", `${items.length}개`, batch.names.join(", "));
    // 관리자 PowerShell 을 한 번 띄운다(윈도가 승인 창을 PC 화면에 띄움)
    const c = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      `try { $p = Start-Process powershell -Verb RunAs -Wait -PassThru -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${file}"'; exit $p.ExitCode } catch { exit 1223 }`], { windowsHide: true });
    c.on("close", async (code) => {
      fs.rm(file, { force: true }, () => {});
      try { await refreshPc(); } catch { /* 다음 30분 확인에서 */ }
      const still = new Set((last()?.programs ?? []).map((p) => p.key));
      const gone = items.filter((p) => !still.has(p.key)).map((p) => p.name), left = items.filter((p) => still.has(p.key)).map((p) => p.name);
      const result = code === 1223 ? "관리자 승인을 취소해 지우지 않았습니다." : `지움 ${gone.length}개${left.length ? ` · 남음 ${left.length}개(${left.join(", ")})` : ""}`;
      batch = { running: false, names: batch.names, result };
      event("program", "일괄 제거 끝", result, gone.join(", "));
      notify("pc", "PC 지킴이: 일괄 삭제 끝", result, "/pc", `pcbatch-${now().slice(0, 16)}`);
    });
    return batch;
  });
}
