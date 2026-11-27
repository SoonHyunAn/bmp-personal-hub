/**
 * 사진첩 — 사용자가 고른 PC 폴더들(여러 개)을 읽어 사진·동영상을 촬영일별로 보여 준다.
 * - 원본 폴더에는 '올리기'로 넣는 파일 말고는 아무것도 쓰지 않는다. 미리보기(썸네일)는 BMP data/cache 에 만든다.
 * - 파일은 등록한 폴더 안의 것만, DB 에 적힌 번호로만 내준다(주소에 경로를 받지 않음).
 * - 지우기는 Windows 휴지통으로 보낸다(되살리기 가능).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import sharp from "sharp";
import exifr from "exifr";
import { config } from "./config.js";
import { db, getSetting, now, setSetting } from "./db.js";
import { HttpError } from "./fsguard.js";
import os from "node:os";
import { Zip, ZipPassThrough } from "fflate";

const IMG = new Set(["jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "bmp", "avif"]);
const VID = new Set(["mp4", "mov", "m4v", "webm", "3gp"]);
const MIME: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heif", bmp: "image/bmp", avif: "image/avif", mp4: "video/mp4", mov: "video/quicktime", m4v: "video/x-m4v", webm: "video/webm", "3gp": "video/3gpp", m4a: "audio/mp4", opus: "audio/ogg" };
const SKIP = /^(\.|\$|node_modules$|AppData$|System Volume Information$|Windows$|Program Files)/i;
const MAX_FILES = 200_000;
const thumbDir = path.join(config.dataDir, "cache", "album-thumbs");
fs.mkdirSync(thumbDir, { recursive: true });

db.exec(`CREATE TABLE IF NOT EXISTS album_files (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, root TEXT NOT NULL, type TEXT NOT NULL,
  size INTEGER NOT NULL, mtime REAL NOT NULL, taken TEXT NOT NULL, gen INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS album_files_taken ON album_files(taken);
CREATE INDEX IF NOT EXISTS album_files_size ON album_files(size);`);

/** 올린 파일의 내용 지문(sha256) — 직접 올리기·자동올리기(모든 기기) 공통. '내가 올렸던 사진인지' 확인에 쓴다 */
db.exec("CREATE TABLE IF NOT EXISTS media_sha (sha TEXT PRIMARY KEY, path TEXT NOT NULL, at TEXT NOT NULL)");
// 예전 자동올리기 기록도 지문 목록에 넣는다(있으면 그대로)
try { db.exec("INSERT OR IGNORE INTO media_sha (sha, path, at) SELECT sha, path, at FROM autoupload_files"); } catch { /* 표가 아직 없음 */ }
export const rememberUpload = (sha: string, p: string) => db.prepare("INSERT OR IGNORE INTO media_sha (sha, path, at) VALUES (?, ?, ?)").run(sha, p, now());
/** 같은 내용을 올린 적이 있으면 그 경로(파일이 지워졌으면 없는 것으로) */
export function uploadedBefore(sha: string): string | null {
  const r = db.prepare("SELECT path FROM media_sha WHERE sha = ?").get(sha) as { path: string } | undefined;
  if (!r) return null;
  if (fs.existsSync(r.path)) return r.path;
  db.prepare("DELETE FROM media_sha WHERE sha = ?").run(sha);
  return null;
}
/** 이미 있는 사진인지: 지문이 같거나, 사진첩에 같은 이름(대소문자 무시)·같은 크기 파일이 있으면 그 경로 */
export function alreadyHave(name: string, size: number, sha?: string | null): string | null {
  if (sha && /^[0-9a-f]{64}$/i.test(sha)) { const p = uploadedBefore(sha.toLowerCase()); if (p) return p; }
  const base = path.basename(String(name ?? "")).toLowerCase();
  if (!base || !Number.isFinite(size) || size <= 0) return null;
  for (const r of db.prepare("SELECT path FROM album_files WHERE size = ?").all(size) as { path: string }[]) if (path.basename(r.path).toLowerCase() === base) return r.path;
  return null;
}

export const albumRoots = () => getSetting<string[]>("albumRoots", []);
export const mediaTypeOf = (name: string) => { const x = path.extname(name).slice(1).toLowerCase(); return IMG.has(x) ? "photo" : VID.has(x) ? "video" : null; };
/** 다른 곳(자동올리기)이 연결 폴더 안에 넣은 파일을 사진첩 목록에 바로 올린다 */
export async function addAlbumFile(dst: string, top: string) {
  const type = mediaTypeOf(dst); if (!type) return;
  const st = fs.statSync(dst);
  db.prepare("INSERT OR REPLACE INTO album_files (path, root, type, size, mtime, taken, gen) VALUES (?, ?, ?, ?, ?, ?, 0)").run(dst, top, type, st.size, st.mtimeMs, await takenOf(dst, type, st.mtimeMs));
}
const extOf = (p: string) => path.extname(p).slice(1).toLowerCase();
/** 실제 경로(정션·링크를 따라간 곳) — 없는 파일이면 있는 조상까지 올라가 그 실제 경로에 나머지를 붙인다(리뷰 m13) */
function realOf(p: string) {
  let cur = path.resolve(p), rest = "";
  for (let i = 0; i < 64; i++) {
    try { return path.join(fs.realpathSync.native(cur), rest); } catch { /* 위로 */ }
    const up = path.dirname(cur);
    if (up === cur) break;
    rest = path.join(path.basename(cur), rest); cur = up;
  }
  return path.resolve(p);
}
const within = (p: string) => {
  const real = realOf(p);
  return albumRoots().some((r) => { const rel = path.relative(realOf(r), real); return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel); });
};

const scan = { running: false, done: 0, at: null as string | null, error: null as string | null };

async function takenOf(file: string, type: string, mtime: number) {
  if (type === "photo") {
    try {
      const x = await exifr.parse(file, { pick: ["DateTimeOriginal", "CreateDate"] }) as { DateTimeOriginal?: Date; CreateDate?: Date } | undefined;
      const d = x?.DateTimeOriginal ?? x?.CreateDate;
      if (d instanceof Date && !Number.isNaN(d.getTime()) && d.getFullYear() > 1990) return d.toISOString();
    } catch { /* 촬영일 없음 → 파일 날짜 */ }
  }
  return new Date(mtime).toISOString();
}

/** 폴더 훑기 — 새·바뀐 파일만 촬영일을 읽고, 사라진 파일은 목록에서 뺀다 */
export async function scanAlbum() {
  if (scan.running) return;
  scan.running = true; scan.done = 0; scan.error = null;
  const gen = Date.now();
  try {
    const known = new Map((db.prepare("SELECT path, size, mtime FROM album_files").all() as { path: string; size: number; mtime: number }[]).map((r) => [r.path, r]));
    const touch = db.prepare("UPDATE album_files SET gen = ? WHERE path = ?");
    const up = db.prepare(`INSERT INTO album_files (path, root, type, size, mtime, taken, gen) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET root = excluded.root, type = excluded.type, size = excluded.size, mtime = excluded.mtime, taken = excluded.taken, gen = excluded.gen`);
    for (const root of albumRoots()) {
      const stack = [path.resolve(root)];
      while (stack.length && scan.done < MAX_FILES) {
        const dir = stack.pop()!;
        let ents: fs.Dirent[] = [];
        try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const e of ents) {
          if (SKIP.test(e.name)) continue;
          const p = path.join(dir, e.name);
          if (e.isDirectory()) { stack.push(p); continue; }
          const x = extOf(e.name);
          const type = IMG.has(x) ? "photo" : VID.has(x) ? "video" : null;
          if (!type) continue;
          const st = await fsp.stat(p).catch(() => null);
          if (!st || st.size < 2048) continue;
          scan.done++;
          const k = known.get(p);
          if (k && k.size === st.size && Math.abs(k.mtime - st.mtimeMs) < 2) { touch.run(gen, p); continue; }
          up.run(p, root, type, st.size, st.mtimeMs, await takenOf(p, type, st.mtimeMs), gen);
        }
      }
    }
    // 이번에 못 본 것 중 실제로 없는 파일만 지운다(읽는 사이 올리거나 옮긴 파일이 사라지지 않게, 리뷰 M10)
    const roots = new Set(albumRoots());
    for (const r of db.prepare("SELECT id, path, root FROM album_files WHERE gen <> ?").all(gen) as { id: number; path: string; root: string }[]) {
      if (roots.has(r.root) && fs.existsSync(r.path)) db.prepare("UPDATE album_files SET gen = ? WHERE id = ?").run(gen, r.id);
      else db.prepare("DELETE FROM album_files WHERE id = ?").run(r.id);
    }
    scan.at = now();
  } catch (e) { scan.error = (e as Error).message; } finally { scan.running = false; }
}

/** 사진첩 목록에 섞을 폴더 사진들 */
export function folderItems() {
  const roots = albumRoots();
  const label = (r: string) => path.basename(r) || r;
  return (db.prepare("SELECT id, path, root, type, size, taken FROM album_files ORDER BY taken DESC").all() as { id: number; path: string; root: string; type: string; size: number; taken: string }[])
    .filter((r) => roots.includes(r.root))
    .map((r) => { const dir = path.relative(r.root, path.dirname(r.path)).split(path.sep).filter(Boolean); return { name: `f${r.id}`, id: r.id, url: `/api/album/f/${r.id}`, thumb: `/api/album/t/${r.id}`, type: r.type, day: localDay(r.taken), size: r.size, at: r.taken, diary: null, source: label(r.root), file: path.basename(r.path), where: [label(r.root), ...dir].join(" › "), rootIdx: roots.indexOf(r.root), dir: dir.join("/") }; });
}
const localDay = (iso: string) => { const d = new Date(iso); const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

const rowOf = (id: number) => {
  const r = db.prepare("SELECT * FROM album_files WHERE id = ?").get(id) as { id: number; path: string; type: string; mtime: number } | undefined;
  if (!r || !within(r.path) || !fs.existsSync(r.path)) throw new HttpError(404, "파일을 찾지 못했습니다(옮겨졌거나 폴더 연결이 빠졌을 수 있음).");
  return r;
};

/** 원본 보내기 — 동영상 넘겨 보기용 Range 지원 */
export function sendFile(req: FastifyRequest, reply: FastifyReply, file: string) {
  const size = fs.statSync(file).size;
  reply.type(MIME[extOf(file)] ?? "application/octet-stream").header("accept-ranges", "bytes").header("cache-control", "private, max-age=3600").header("x-content-type-options", "nosniff");
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) return reply.status(416).header("content-range", `bytes */${size}`).send();
    return reply.status(206).header("content-range", `bytes ${start}-${end}/${size}`).header("content-length", end - start + 1).send(fs.createReadStream(file, { start, end }));
  }
  return reply.header("content-length", size).send(fs.createReadStream(file));
}

let thumbing = 0;
const waiters: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>) {
  // 자리가 없으면 기다리고, 끝난 쪽이 자기 자리를 그대로 넘겨준다(그 사이 끼어들어 3개를 넘지 않게, 리뷰 m6)
  if (thumbing >= 3) await new Promise<void>((ok) => waiters.push(ok));
  else thumbing++;
  try { return await fn(); } finally { const next = waiters.shift(); if (next) next(); else thumbing--; }
}
/** 썸네일 만들기에 실패한 파일은 10분 동안 다시 시도하지 않는다(볼 때마다 ffmpeg 를 돌지 않게) */
const thumbFailed = new Map<string, number>();
const thumbing2 = new Map<string, Promise<string>>();
async function makeThumb(r: { id: number; path: string; type: string; mtime: number }) {
  const out = path.join(thumbDir, `${r.id}-${Math.round(r.mtime)}.webp`);
  if (fs.existsSync(out)) return out;
  // 같은 썸네일을 동시에 여러 요청이 만들지 않게 하나로 모은다(리뷰 M8)
  const cur = thumbing2.get(out);
  if (cur) return cur;
  if ((thumbFailed.get(out) ?? 0) > Date.now()) throw new HttpError(404, "썸네일을 만들 수 없는 파일입니다.");
  const p = makeThumbInner(r, out).catch((e) => { thumbFailed.set(out, Date.now() + 10 * 60_000); throw e; }).finally(() => thumbing2.delete(out));
  thumbing2.set(out, p);
  return p;
}
async function makeThumbInner(r: { id: number; path: string; type: string; mtime: number }, final: string) {
  const out = `${final}.${crypto.randomBytes(3).toString("hex")}.part`; // 다 만든 뒤 이름 바꾸기(반쪽 썸네일 방지)
  await slot(async () => {
    if (r.type === "photo") {
      try { await sharp(r.path, { failOn: "none" }).rotate().resize(360, 360, { fit: "cover" }).webp({ quality: 70 }).toFile(out); return; }
      catch (e) { if (!/\.(heic|heif)$/i.test(r.path)) throw e; } // 아이폰 HEIC: sharp 가 못 읽음 → 아래 ffmpeg 로
    }
    const tmp = path.join(thumbDir, `${r.id}-${crypto.randomBytes(3).toString("hex")}.jpg`);
    await new Promise<void>((ok, no) => execFile("ffmpeg", ["-v", "error", "-y", ...(r.type === "video" ? ["-ss", "1"] : []), "-i", r.path, "-frames:v", "1", "-vf", "scale=480:-2", tmp], { windowsHide: true, timeout: 30_000 }, (e) => (e ? no(e) : ok())));
    try { await sharp(tmp).resize(360, 360, { fit: "cover" }).webp({ quality: 70 }).toFile(out); }
    finally { fs.rmSync(tmp, { force: true }); }
  }).catch((e) => { fs.rmSync(out, { force: true }); throw e; });
  fs.renameSync(out, final);
  return final;
}

/** 드라이브 종류(Fixed 만 휴지통이 있음). UNC(\\서버) 는 네트워크 */
const driveKind = new Map<string, string>();
async function isFixedDrive(file: string) {
  const abs = path.resolve(file);
  if (abs.startsWith("\\\\")) return false;
  const letter = abs.slice(0, 1).toUpperCase();
  if (!driveKind.has(letter)) {
    const k = await new Promise<string>((ok) => execFile("powershell", ["-NoProfile", "-NonInteractive", "-Command", `(New-Object System.IO.DriveInfo('${letter.replace(/[^A-Z]/g, "")}')).DriveType`], { windowsHide: true, timeout: 15_000 }, (e, o) => ok(e ? "Unknown" : String(o).trim())));
    driveKind.set(letter, k);
  }
  return driveKind.get(letter) === "Fixed";
}
/** 휴지통이 없는 드라이브(USB·NAS)에서는 연결 폴더 안 '.bmp-휴지통' 으로 옮긴다(영구 삭제 방지, 리뷰 M7) */
async function softDelete(file: string) {
  if (await isFixedDrive(file)) return toRecycleBin(file).then(() => "휴지통");
  const top = albumRoots().find((x) => { const rel = path.relative(path.resolve(x), file); return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel); }) ?? path.dirname(file);
  const bin = path.join(path.resolve(top), ".bmp-휴지통");
  await fsp.mkdir(bin, { recursive: true });
  const base = path.basename(file);
  let dst = path.join(bin, base);
  for (let i = 1; fs.existsSync(dst); i++) dst = path.join(bin, `${path.parse(base).name} (${i})${path.extname(base)}`);
  await fsp.rename(file, dst);
  return ".bmp-휴지통";
}

/** Windows 휴지통으로 — 경로는 환경변수로 넘겨 명령에 끼워 넣지 않는다 */
function toRecycleBin(file: string) {
  return new Promise<void>((ok, no) => execFile("powershell", ["-NoProfile", "-NonInteractive", "-Command",
    "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:BMP_DEL, 'OnlyErrorDialogs', 'SendToRecycleBin')"],
  { windowsHide: true, timeout: 30_000, env: { ...process.env, BMP_DEL: file } }, (e, _o, err) => (e ? no(new Error(String(err || e.message).slice(0, 200))) : ok())));
}

const subOk = (x: string) => !!x && x !== "." && x !== ".." && !/[<>:"|?*\u0000-\u001f]/.test(x) && !SKIP.test(x) && x.length <= 80;
function cleanSub(sub: string) {
  const parts = String(sub ?? "").split(/[\\/]+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length > 6 || parts.some((x) => !subOk(x))) throw new HttpError(400, "폴더 이름이 올바르지 않습니다.");
  return parts;
}

const zipTickets = new Map<string, { ids: number[]; diary: string[]; at: number }>();
/** 사진 폴더가 있는 드라이브의 남은 공간(자동올리기 화면용) */
export function freeSpace(dir: string) { try { const s = fs.statfsSync(dir); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { return null; } }

export function registerAlbumFolders(app: FastifyInstance) {
  setTimeout(() => void scanAlbum(), 15_000);
  setInterval(() => void scanAlbum(), 10 * 60_000).unref();

  app.get("/api/album/roots", async () => ({ roots: albumRoots(), scan, count: (db.prepare("SELECT COUNT(*) AS n FROM album_files").get() as { n: number }).n }));
  app.put<{ Body: { roots: string[] } }>("/api/album/roots", async (req) => {
    const roots = [...new Set((req.body.roots ?? []).map((r) => String(r).trim().replace(/[\\/]+$/, "")).filter(Boolean))].slice(0, 20);
    for (const r of roots) {
      if (!path.isAbsolute(r)) throw new HttpError(400, `전체 경로로 적어 주세요: ${r}`);
      if (/^[a-z]:$/i.test(r) || /\\(Windows|Program Files[^\\]*)$/i.test(r)) throw new HttpError(400, `드라이브 전체나 시스템 폴더는 연결하지 않습니다: ${r}`);
      if (!fs.statSync(r, { throwIfNoEntry: false })?.isDirectory()) throw new HttpError(400, `폴더가 없습니다: ${r}`);
    }
    setSetting("albumRoots", roots);
    void scanAlbum();
    return { roots };
  });
  app.post("/api/album/rescan", async () => { void scanAlbum(); return { ok: true }; });
  /** 폴더 고르기 — 이 PC 화면에 Windows 폴더 선택 창을 띄운다(PC 앞에서만, 원격은 막힘) */
  app.post("/api/album/pick", async () => {
    // 백그라운드 서버가 띄운 창은 다른 창 뒤에 숨는다 → 보이지 않는 맨 위 창을 먼저 띄워 앞으로 끌어온 뒤 그 위에 폴더 창을 연다
    const script = "Add-Type -AssemblyName System.Windows.Forms; " +
      "Add-Type -Name K -Namespace B -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e); [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h);'; " +
      "$o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen'; Width = 1; Height = 1; FormBorderStyle = 'None' }; " +
      "$o.Show(); [B.K]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [B.K]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero); [void][B.K]::SetForegroundWindow($o.Handle); $o.Activate(); " +
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'BMP 사진첩에 연결할 폴더를 고르세요'; $d.ShowNewFolderButton = $false; " +
      "if ($d.ShowDialog($o) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $d.SelectedPath }";
    const out = await new Promise<string>((ok, no) => execFile("powershell", ["-NoProfile", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { timeout: 10 * 60_000, encoding: "utf8" }, (e, o) => (e ? no(e) : ok(String(o).trim()))));
    return { path: out || null };
  });

  app.get<{ Params: { id: string } }>("/api/album/f/:id", async (req, reply) => sendFile(req, reply, rowOf(Number(req.params.id)).path));
  /**
   * 여러 장 내려받기 — 고른 것을 zip 하나로(사진은 이미 압축돼 있어 다시 압축하지 않고 담기만).
   * 1) POST 로 고른 목록을 맡기고 표를 받음 → 2) GET 표 주소를 그냥 열면 내려받기(큰 zip 도 메모리에 안 올림)
   */
  app.post<{ Body: { ids?: number[]; diary?: string[] } }>("/api/album/zip", async (req) => {
    const ids = (req.body.ids ?? []).map(Number).filter(Number.isInteger).slice(0, 20000);
    const diary = (req.body.diary ?? []).filter((n) => typeof n === "string" && /^[\w.-]+$/.test(n)).slice(0, 5000);
    if (!ids.length && !diary.length) throw new HttpError(400, "고른 사진이 없습니다.");
    const token = crypto.randomBytes(12).toString("hex");
    zipTickets.set(token, { ids, diary, at: Date.now() });
    for (const [k, v] of zipTickets) if (Date.now() - v.at > 30 * 60_000) zipTickets.delete(k);
    return { url: `/api/album/zip/${token}`, count: ids.length + diary.length };
  });
  app.get<{ Params: { token: string } }>("/api/album/zip/:token", async (req, reply) => {
    const t = zipTickets.get(req.params.token);
    if (!t) throw new HttpError(404, "내려받기 표가 만료됐습니다. 다시 눌러 주세요.");
    zipTickets.delete(req.params.token);
    const files: { path: string; name: string }[] = [];
    for (const id of t.ids) { const r = db.prepare("SELECT path, taken FROM album_files WHERE id = ?").get(id) as { path: string; taken: string } | undefined; if (r && fs.existsSync(r.path)) files.push({ path: r.path, name: `${r.taken.slice(0, 7)}/${path.basename(r.path)}` }); }
    const dDir = path.join(config.dataDir, "diary-photos");
    for (const n of t.diary) { const p2 = path.join(dDir, n); if (fs.existsSync(p2)) files.push({ path: p2, name: `일기/${n}` }); }
    // 같은 이름이 겹치면 (1)…
    const seen = new Set<string>();
    for (const f of files) { let n = f.name, i = 1; while (seen.has(n.toLowerCase())) n = f.name.replace(/(\.[^.]+)?$/, ` (${i++})$1`); seen.add(n.toLowerCase()); f.name = n; }
    const d = new Date(), stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
    const fname = `BMP-사진-${stamp}-${files.length}장.zip`;
    reply.hijack(); // 아래에서 직접 흘려보냄
    reply.raw.writeHead(200, { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="BMP-photos-${stamp}.zip"; filename*=UTF-8''${encodeURIComponent(fname)}`, "Cache-Control": "no-store" });
    const zip = new Zip((err, chunk, final) => {
      if (err) { reply.raw.destroy(err); return; }
      if (!reply.raw.write(Buffer.from(chunk))) { /* 느린 받는 쪽 — 아래 파일 읽기에서 기다림 */ }
      if (final) reply.raw.end();
    });
    let aborted = false;
    req.raw.on("close", () => { if (!reply.raw.writableEnded) aborted = true; });
    for (const f of files) {
      if (aborted) break;
      const entry = new ZipPassThrough(f.name);
      zip.add(entry);
      await new Promise<void>((ok) => {
        const rs = fs.createReadStream(f.path, { highWaterMark: 1 << 20 });
        rs.on("data", (c) => { entry.push(c as Buffer); if (reply.raw.writableNeedDrain) { rs.pause(); reply.raw.once("drain", () => rs.resume()); } });
        rs.on("end", () => { entry.push(new Uint8Array(0), true); ok(); });
        rs.on("error", () => { entry.push(new Uint8Array(0), true); ok(); });
        req.raw.once("close", () => { rs.destroy(); ok(); });
      });
    }
    if (!aborted) zip.end(); else reply.raw.destroy();
  });
  app.get<{ Params: { id: string } }>("/api/album/t/:id", async (req, reply) => {
    const r = rowOf(Number(req.params.id));
    try { const t = await makeThumb(r); return reply.type("image/webp").header("cache-control", "private, max-age=604800").send(fs.createReadStream(t)); }
    catch { return reply.status(204).send(); }
  });
  app.delete<{ Params: { id: string } }>("/api/album/f/:id", async (req) => {
    const r = rowOf(Number(req.params.id));
    const where = await softDelete(r.path).catch((e) => { throw new HttpError(500, `휴지통으로 보내지 못했습니다: ${(e as Error).message}`); });
    db.prepare("DELETE FROM album_files WHERE id = ?").run(r.id);
    for (const f of fs.readdirSync(thumbDir).filter((f) => f.startsWith(`${r.id}-`))) fs.rmSync(path.join(thumbDir, f), { force: true });
    return { ok: true, where };
  });
  /** 폴더 이름 바꾸기 — 디스크의 원본 폴더 이름도 바꾸고, 그 안 파일 경로를 모두 고친다(연결한 맨 위 폴더 자체는 탐색기에서) */
  app.post<{ Body: { root: number; dir: string; name: string } }>("/api/album/rename-dir", async (req) => {
    const top = albumRoots()[Number(req.body.root)];
    if (!top) throw new HttpError(400, "폴더를 골라 주세요.");
    const parts = cleanSub(req.body.dir);
    if (!parts.length) throw new HttpError(400, "연결한 맨 위 폴더 이름은 탐색기에서 바꾼 뒤 다시 연결해 주세요.");
    const name = String(req.body.name ?? "").trim();
    if (!subOk(name) || /[\\/]/.test(name) || /[. ]$/.test(name)) throw new HttpError(400, "쓸 수 없는 이름입니다(\\ / : * ? \" < > | 와 끝의 점·공백 불가).");
    const src = path.join(path.resolve(top), ...parts);
    const dst = path.join(path.dirname(src), name);
    if (!within(src) || !within(dst)) throw new HttpError(400, "연결한 폴더 밖입니다.");
    if (!fs.existsSync(src)) throw new HttpError(404, "폴더가 없습니다(다시 읽기를 눌러 보세요).");
    if (src === dst) return { ok: true, dir: parts.join("/") };
    if (fs.existsSync(dst) && src.toLowerCase() !== dst.toLowerCase()) throw new HttpError(409, "같은 이름의 폴더가 이미 있습니다.");
    await fsp.rename(src, dst).catch((e) => { throw new HttpError(500, `이름을 바꾸지 못했습니다(파일을 쓰는 프로그램이 있으면 닫고 다시): ${(e as Error).message}`); });
    const rows = db.prepare("SELECT id, path FROM album_files WHERE path = ? OR path LIKE ?").all(src, `${src}${path.sep}%`) as { id: number; path: string }[];
    const up = db.prepare("UPDATE album_files SET path = ? WHERE id = ?");
    db.exec("BEGIN");
    try { for (const r of rows) up.run(dst + r.path.slice(src.length), r.id); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
    return { ok: true, dir: [...parts.slice(0, -1), name].join("/"), files: rows.length };
  });
  /** 파일 이름 바꾸기 — 원본 파일도. 확장자를 안 쓰면 원래 확장자를 붙인다 */
  app.post<{ Params: { id: string }; Body: { name: string } }>("/api/album/f/:id/rename", async (req) => {
    const r = rowOf(Number(req.params.id));
    const ext = path.extname(r.path);
    let name = String(req.body.name ?? "").trim();
    if (!name) throw new HttpError(400, "이름을 적어 주세요.");
    if (path.extname(name).toLowerCase() !== ext.toLowerCase()) name += ext;
    if (!subOk(name) || /[\\/]/.test(name) || /[. ]$/.test(name) || name.length > 150) throw new HttpError(400, "쓸 수 없는 이름입니다(\\ / : * ? \" < > | 와 끝의 점·공백 불가).");
    const dst = path.join(path.dirname(r.path), name);
    if (dst === r.path) return { ok: true, file: name };
    if (fs.existsSync(dst) && dst.toLowerCase() !== r.path.toLowerCase()) throw new HttpError(409, "같은 이름의 파일이 이미 있습니다.");
    await fsp.rename(r.path, dst).catch((e) => { throw new HttpError(500, `이름을 바꾸지 못했습니다: ${(e as Error).message}`); });
    db.prepare("UPDATE album_files SET path = ? WHERE id = ?").run(dst, r.id);
    return { ok: true, file: name };
  });
  /** 올릴 곳 고르기용 — 연결한 폴더 안의 하위 폴더(3단계·300개까지) */
  app.get<{ Querystring: { root: string } }>("/api/album/dirs", async (req) => {
    const root = albumRoots()[Number(req.query.root)];
    if (!root) throw new HttpError(400, "폴더를 골라 주세요.");
    const out: string[] = [];
    const walk = async (dir: string, rel: string, depth: number) => {
      if (depth > 3 || out.length >= 300) return;
      const ents = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
      for (const e of ents.filter((e) => e.isDirectory() && !SKIP.test(e.name)).sort((a, b) => a.name.localeCompare(b.name, "ko"))) {
        if (out.length >= 300) return;
        const r = rel ? `${rel}/${e.name}` : e.name;
        out.push(r);
        await walk(path.join(dir, e.name), r, depth + 1);
      }
    };
    await walk(path.resolve(root), "", 1);
    return { dirs: out };
  });
  /** 고른 폴더(하위 폴더·새 폴더 포함)로 올리기 — 같은 이름이 있으면 (1), (2)… 를 붙인다 */
  app.post<{ Querystring: { root: string; sub?: string } }>("/api/album/upload", async (req) => {
    const roots = albumRoots();
    const top = roots[Number(req.query.root)];
    if (!top) throw new HttpError(400, "올릴 폴더를 골라 주세요.");
    // 하위 폴더: 이름 조각마다 금지 문자·'..' 거절, 결과가 연결한 폴더 안인지 다시 확인
    const parts = String(req.query.sub ?? "").split(/[\\/]+/).map((x) => x.trim()).filter(Boolean);
    if (parts.some((x) => x === "." || x === ".." || /[<>:"|?*\u0000-\u001f]/.test(x) || SKIP.test(x) || x.length > 80) || parts.length > 6) throw new HttpError(400, "폴더 이름이 올바르지 않습니다.");
    const root = path.join(path.resolve(top), ...parts);
    if (parts.length && !within(root)) throw new HttpError(400, "연결한 폴더 밖으로는 올릴 수 없습니다.");
    await fsp.mkdir(root, { recursive: true });
    const f = await req.file({ limits: { fileSize: 2 * 1024 * 1024 * 1024 } });
    if (!f) throw new HttpError(400, "파일이 없습니다.");
    const x = extOf(f.filename);
    if (!IMG.has(x) && !VID.has(x)) { f.file.resume(); throw new HttpError(400, "사진·동영상 파일만 올릴 수 있습니다."); }
    const base = path.basename(f.filename).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 120) || `photo.${x}`;
    let dst = path.join(root, base);
    for (let i = 1; fs.existsSync(dst); i++) dst = path.join(root, `${path.parse(base).name} (${i})${path.extname(base)}`);
    const h = crypto.createHash("sha256");
    f.file.on("data", (c: Buffer) => h.update(c));
    try { await pipeline(f.file, fs.createWriteStream(dst)); } catch (e) { fs.rmSync(dst, { force: true }); throw e; } // 끊기면 반쪽 파일 지움(리뷰 M9)
    if (f.file.truncated) { fs.rmSync(dst, { force: true }); throw new HttpError(400, "파일이 너무 큽니다(2GB 까지)."); }
    // 이미 올렸던 것(내용이 같은 파일)이면 지우고 알려 준다
    const sha = h.digest("hex");
    const dup = uploadedBefore(sha);
    if (dup) { fs.rmSync(dst, { force: true }); return { ok: true, duplicate: true, file: path.basename(dup) }; }
    const st = fs.statSync(dst);
    const type = IMG.has(x) ? "photo" : "video";
    db.prepare("INSERT OR REPLACE INTO album_files (path, root, type, size, mtime, taken, gen) VALUES (?, ?, ?, ?, ?, ?, 0)").run(dst, top, type, st.size, st.mtimeMs, await takenOf(dst, type, st.mtimeMs));
    rememberUpload(sha, dst);
    return { ok: true, file: path.basename(dst) };
  });
  /**
   * 올리기 전 확인 — 이미 올렸던 사진인지. 내용 지문(sha256)이 같거나, 사진첩에 같은 이름·같은 크기 파일이 있으면 '이미 있음'.
   * 폰 화면(직접 올리기)과 단축어(자동올리기)가 함께 쓴다.
   */
  app.post<{ Body: { items: { name: string; size: number; sha?: string }[] } }>("/api/album/check", async (req) => {
    const items = (req.body.items ?? []).slice(0, 2000);
    return { results: items.map((it) => { const p = alreadyHave(it.name, Number(it.size), it.sha); return { name: it.name, exists: !!p, where: p ? path.basename(path.dirname(p)) : null }; }) };
  });
}
