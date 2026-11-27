/**
 * 자동올리기 — 폰에서 정한 날짜 이후 찍은 사진·동영상을 PC 사진 폴더로 올린다(네이버 MYBOX 자동 올리기처럼).
 * - 폰 웹(BMP)은 사진 보관함을 몰래 읽을 수 없어서, 폰 쪽은 아이폰 '단축어' 자동화(또는 갤럭시 자동화 앱)가
 *   since 를 묻고 → 그 뒤 사진을 하나씩 file 로 보내고 → done 을 부른다. 이 모듈은 받는 쪽.
 * - 기기마다 켜기/끄기(꺼져 있으면 서버가 거절), 시작 날짜, 저장 폴더(연결한 사진 폴더 안), 사진·동영상 종류.
 * - 기기 키(X-BMP-Upload-Key, 해시만 저장)가 맞아야 받는다. 같은 파일(sha256)은 다시 받지 않는다.
 * - 끝나면(또는 3분 조용하면) 결과를 알림으로 보낸다.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { db, getSetting, now, setSetting } from "./db.js";
import { notify } from "./events.js";
import { HttpError } from "./fsguard.js";
import { addAlbumFile, albumRoots, alreadyHave, freeSpace, mediaTypeOf, rememberUpload } from "./albumfolders.js";

db.exec(`CREATE TABLE IF NOT EXISTS autoupload_files (id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, sha TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL,
  path TEXT NOT NULL, taken TEXT, at TEXT NOT NULL, UNIQUE (device, sha));`);

type Dev = { name: string; phone: "iphone" | "galaxy"; registered: boolean; enabled: boolean; since: string; root: string | null; sub: string; monthly: boolean; photos: boolean; videos: boolean; wifiOnly: boolean; keyHash: string | null; keyAt: string | null };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
/** 기본 추천: 꺼짐, 오늘부터, 사진+동영상, 월별 폴더, 결과 알림 받기 */
const DEFAULTS: Record<string, Dev> = {
  phone1: { name: "휴대폰 1", phone: "iphone", registered: true, enabled: false, since: today(), root: null, sub: "자동올리기/휴대폰1", monthly: true, photos: true, videos: true, wifiOnly: true, keyHash: null, keyAt: null },
  phone2: { name: "휴대폰 2", phone: "galaxy", registered: false, enabled: false, since: today(), root: null, sub: "자동올리기/휴대폰2", monthly: true, photos: true, videos: true, wifiOnly: true, keyHash: null, keyAt: null },
};
function devs(): Record<string, Dev> {
  const saved = getSetting<Record<string, Partial<Dev>>>("autoupload", {});
  const out: Record<string, Dev> = {};
  for (const [k, d] of Object.entries(DEFAULTS)) out[k] = { ...d, ...saved[k] };
  // 저장 폴더를 안 정했으면 첫 번째 연결 폴더
  for (const d of Object.values(out)) if (!d.root || !albumRoots().includes(d.root)) d.root = albumRoots()[0] ?? null;
  return out;
}
const save = (all: Record<string, Dev>) => setSetting("autoupload", all);
const hash = (k: string) => crypto.createHash("sha256").update(k).digest("hex");
const subOk = (x: string) => !!x && x !== "." && x !== ".." && !/[<>:"|?*\u0000-\u001f]/.test(x) && !/^(\.|\$)/.test(x) && x.length <= 80;
function cleanSub(sub: string) {
  const parts = String(sub ?? "").split(/[\\/]+/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length || parts.length > 5 || parts.some((x) => !subOk(x))) throw new HttpError(400, "저장 폴더 이름이 올바르지 않습니다.");
  return parts.join("/");
}

/** 기기 확인 — 키가 맞아야 한다 */
function device(req: FastifyRequest<{ Params: { dev: string } }>) {
  const all = devs();
  const d = all[req.params.dev];
  if (!d) throw new HttpError(404, "없는 기기입니다.");
  const key = String(req.headers["x-bmp-upload-key"] ?? "");
  if (!d.keyHash || !key || !crypto.timingSafeEqual(Buffer.from(hash(key)), Buffer.from(d.keyHash))) throw new HttpError(401, "기기 키가 맞지 않습니다. BMP 설정 > 자동올리기에서 키를 다시 만들어 단축어에 넣어 주세요.", "KEY");
  return { all, d, id: req.params.dev };
}

// ───────── 한 번의 올리기 묶음(결과 알림용)
type Batch = { saved: number; photos: number; videos: number; bytes: number; dup: number; skipped: number; failed: string[]; start: number; timer?: NodeJS.Timeout };
const batches = new Map<string, Batch>();
const batchOf = (id: string) => { let b = batches.get(id); if (!b) { b = { saved: 0, photos: 0, videos: 0, bytes: 0, dup: 0, skipped: 0, failed: [], start: Date.now() }; batches.set(id, b); } return b; };
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}GB` : `${(n / 1e6).toFixed(1)}MB`);
function flush(id: string, why: string) {
  const b = batches.get(id); if (!b) return;
  clearTimeout(b.timer); batches.delete(id);
  const d = devs()[id];
  if (!b.saved && !b.failed.length && !b.dup) return;
  const title = `${d.name} 자동올리기 ${b.failed.length ? "끝(실패 있음)" : "완료"}`;
  const body = [`사진 ${b.photos}장 · 동영상 ${b.videos}개 (${mb(b.bytes)})`, b.dup ? `이미 올린 것 ${b.dup}개 건너뜀` : "", b.skipped ? `조건 밖 ${b.skipped}개 건너뜀` : "", b.failed.length ? `실패 ${b.failed.length}개: ${b.failed.slice(0, 3).join(" / ")}` : "", `저장: ${d.sub}`, why === "idle" ? "(3분 동안 더 오지 않아 정리)" : ""].filter(Boolean).join("\n");
  notify("photos", title, body, "/photos", `autoupload-${id}-${new Date(b.start).toISOString()}`);
}
const touch = (id: string) => { const b = batchOf(id); clearTimeout(b.timer); b.timer = setTimeout(() => flush(id, "idle"), 3 * 60_000); b.timer.unref?.(); return b; };

/** 마지막으로 받은 사진의 촬영 시각(없으면 시작 날짜 0시) — 단축어가 '이 뒤로 찍은 것'만 찾게 */
function sinceOf(id: string, d: Dev) {
  const last = (db.prepare("SELECT MAX(taken) AS t FROM autoupload_files WHERE device = ?").get(id) as { t: string | null }).t;
  const start = new Date(`${d.since}T00:00:00`).toISOString();
  return last && last > start ? last : start;
}

export function registerAutoUpload(app: FastifyInstance) {
  /** 설정 화면용 */
  app.get("/api/autoupload", async () => {
    const all = devs();
    return {
      roots: albumRoots(),
      devices: Object.fromEntries(Object.entries(all).map(([k, d]) => {
        const s = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes, MAX(at) AS last FROM autoupload_files WHERE device = ?").get(k) as { n: number; bytes: number; last: string | null };
        const recent = db.prepare("SELECT name, size, at FROM autoupload_files WHERE device = ? ORDER BY id DESC LIMIT 5").all(k);
        const { keyHash, ...rest } = d;
        return [k, { ...rest, hasKey: !!keyHash, total: s.n, bytes: s.bytes, last: s.last, recent, nextSince: sinceOf(k, d), uploading: batches.has(k), disk: d.root ? freeSpace(d.root) : null }];
      })),
    };
  });
  /** 켜기·끄기·조건 바꾸기 */
  app.put<{ Params: { dev: string }; Body: Partial<Pick<Dev, "enabled" | "since" | "root" | "sub" | "monthly" | "photos" | "videos" | "registered" | "wifiOnly">> }>("/api/autoupload/:dev", async (req) => {
    const all = devs(); const d = all[req.params.dev];
    if (!d) throw new HttpError(404, "없는 기기입니다.");
    const b = req.body;
    if (b.since !== undefined) { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.since)) throw new HttpError(400, "시작 날짜가 올바르지 않습니다."); d.since = b.since; }
    if (b.root !== undefined) { if (b.root && !albumRoots().includes(b.root)) throw new HttpError(400, "사진첩에 연결한 폴더만 고를 수 있습니다."); d.root = b.root; }
    if (b.sub !== undefined) d.sub = cleanSub(b.sub);
    for (const k of ["monthly", "photos", "videos", "registered", "wifiOnly"] as const) if (typeof b[k] === "boolean") d[k] = b[k];
    if (typeof b.enabled === "boolean") {
      if (b.enabled && !d.root) throw new HttpError(400, "먼저 사진첩에서 PC 사진 폴더를 연결해 주세요(PC 앞에서).");
      if (b.enabled && !d.keyHash) throw new HttpError(400, "먼저 기기 키를 만들어 단축어(자동화)에 넣어 주세요.");
      d.enabled = b.enabled;
    }
    save(all);
    return { ok: true };
  });
  /** 기기 키 만들기 — 한 번만 보여 준다(다시 만들면 예전 키는 못 씀) */
  app.post<{ Params: { dev: string } }>("/api/autoupload/:dev/key", async (req) => {
    const all = devs(); const d = all[req.params.dev];
    if (!d) throw new HttpError(404, "없는 기기입니다.");
    const key = crypto.randomBytes(18).toString("base64url");
    d.keyHash = hash(key); d.keyAt = now(); save(all);
    return { key };
  });

  // ───── 폰(단축어)이 부르는 것 — 기기 키 필요
  app.get<{ Params: { dev: string } }>("/api/autoupload/:dev/since", async (req) => {
    const { d, id } = device(req);
    return { enabled: d.enabled, since: sinceOf(id, d), photos: d.photos, videos: d.videos, wifiOnly: d.wifiOnly };
  });
  /** 올리기 전 확인(단축어) — 이미 올렸던 사진이면 보내지 않게. X-Name·X-Size(·X-Sha256) 머리글 */
  app.get<{ Params: { dev: string } }>("/api/autoupload/:dev/check", async (req) => {
    device(req);
    const p = alreadyHave(decodeURIComponent(String(req.headers["x-name"] ?? "")), Number(req.headers["x-size"]), String(req.headers["x-sha256"] ?? "") || null);
    return { exists: !!p, upload: !p };
  });
  app.post<{ Params: { dev: string } }>("/api/autoupload/:dev/file", async (req) => {
    const { d, id } = device(req);
    if (!d.enabled) throw new HttpError(403, `${d.name} 자동올리기가 꺼져 있습니다(BMP 설정에서 켜기).`, "OFF");
    // Wi-Fi 에서만: 단축어가 X-Network(wifi|cellular)를 보낸다. 안 보내면 확인할 수 없으니 거절
    if (d.wifiOnly && String(req.headers["x-network"] ?? "").toLowerCase() !== "wifi") { req.raw.resume(); throw new HttpError(403, `${d.name}: 'Wi-Fi 에서만 올리기'가 켜져 있어 받지 않았습니다(지금 Wi-Fi 가 아니거나, 단축어가 X-Network: wifi 를 보내지 않음).`, "NOT_WIFI"); }
    const top = d.root && albumRoots().includes(d.root) ? d.root : null;
    if (!top) throw new HttpError(409, "저장할 PC 사진 폴더가 연결돼 있지 않습니다.");
    const b = touch(id);
    const f = await req.file({ limits: { fileSize: 4 * 1024 * 1024 * 1024 } });
    if (!f) throw new HttpError(400, "파일이 없습니다.");
    const type = mediaTypeOf(f.filename);
    // 촬영 시각: 단축어가 X-Taken 으로 보냄(없으면 받은 시각)
    const takenRaw = String(req.headers["x-taken"] ?? "");
    const taken = Number.isFinite(Date.parse(takenRaw)) ? new Date(takenRaw).toISOString() : now();
    const startIso = new Date(`${d.since}T00:00:00`).toISOString();
    if (!type || (type === "photo" && !d.photos) || (type === "video" && !d.videos) || taken < startIso) {
      f.file.resume(); b.skipped++;
      return { ok: true, skipped: !type ? "형식" : taken < startIso ? "시작 날짜 전" : "종류 꺼짐" };
    }
    const dir = path.join(path.resolve(top), ...d.sub.split("/"), ...(d.monthly ? [taken.slice(0, 7)] : []));
    await fsp.mkdir(dir, { recursive: true });
    const part = path.join(dir, `.bmp-up-${crypto.randomBytes(6).toString("hex")}.part`);
    const h = crypto.createHash("sha256");
    let size = 0;
    try {
      await new Promise<void>((ok, no) => {
        const w = fs.createWriteStream(part, { flags: "wx" });
        f.file.on("data", (c: Buffer) => { h.update(c); size += c.length; });
        f.file.on("error", no); w.on("error", no); w.on("finish", () => ok());
        f.file.pipe(w);
      });
      if (f.file.truncated) throw new Error("4GB 보다 큽니다");
      const sha = h.digest("hex");
      // 이미 올린 것(이 기기·다른 기기·직접 올리기 모두) 또는 사진첩에 같은 이름·크기 파일이 있으면 버린다
      if (db.prepare("SELECT 1 FROM autoupload_files WHERE device = ? AND sha = ?").get(id, sha) || alreadyHave(f.filename, size, sha)) { await fsp.rm(part, { force: true }); b.dup++; return { ok: true, duplicate: true }; }
      const base = path.basename(f.filename).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 120) || `${type}.${path.extname(f.filename).slice(1)}`;
      let dst = path.join(dir, base);
      for (let i = 1; fs.existsSync(dst); i++) dst = path.join(dir, `${path.parse(base).name} (${i})${path.extname(base)}`);
      await fsp.rename(part, dst);
      // 파일 시각을 촬영 시각으로(사진첩·탐색기 정렬이 맞게)
      try { const t = new Date(taken); fs.utimesSync(dst, t, t); } catch { /* 그대로 */ }
      db.prepare("INSERT INTO autoupload_files (device, sha, name, size, path, taken, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, sha, base, size, dst, taken, now());
      await addAlbumFile(dst, top).catch(() => {});
      rememberUpload(sha, dst);
      b.saved++; b.bytes += size; if (type === "photo") b.photos++; else b.videos++;
      return { ok: true, saved: path.basename(dst) };
    } catch (e) {
      await fsp.rm(part, { force: true }).catch(() => {});
      b.failed.push(`${f.filename}: ${(e as Error).message}`.slice(0, 120));
      throw new HttpError(500, `저장 실패: ${(e as Error).message}`);
    }
  });
  /** 단축어 끝 — 결과를 바로 보낸다 */
  app.post<{ Params: { dev: string } }>("/api/autoupload/:dev/done", async (req) => {
    const { d, id } = device(req);
    const had = batches.has(id);
    flush(id, "done");
    return { ok: true };
  });
}
