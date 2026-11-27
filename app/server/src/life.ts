/**
 * 영화·일기 — 내 기록(이 PC 에만). 토큰 0.
 * - 영화: 보고 싶은 영화 / 본 영화(별점·한줄평·본 날·어디서). 영화 소식은 뉴스 피드(구글 뉴스 '영화' 검색).
 * - 일기: 날짜마다 한 편(기분·날씨·본문·태그), 검색.
 *   꾸미기: 종이(배경)·사진(모양: 네모·둥근·원·폴라로이드·테이프)·스티커·글상자를 자유롭게 놓는다(layout JSON). 사진은 이 PC 데이터 폴더에.
 *   위치: 장소 이름 직접 적기 또는 브라우저 위치 → OpenStreetMap(Nominatim) 으로 주소 찾기(요청할 때만, 초당 1회 이하).
 * - 메뉴 순서·숨김 설정도 여기서.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance } from "fastify";
import { config } from "./config.js";
import { db, getSetting, now, setSetting } from "./db.js";
import { HttpError } from "./fsguard.js";
import { folderItems } from "./albumfolders.js";
import { ownerLogin, profileFor, whoOf } from "./profiles.js";

db.exec(`
CREATE TABLE IF NOT EXISTS movies (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, year INTEGER, status TEXT NOT NULL DEFAULT 'want', rating REAL, review TEXT, watched_on TEXT, place TEXT, genre TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS diary (day TEXT PRIMARY KEY, mood TEXT, weather TEXT, body TEXT NOT NULL DEFAULT '', tags TEXT, updated_at TEXT NOT NULL);
`);
for (const col of ["layout TEXT", "paper TEXT", "place TEXT", "lat REAL", "lng REAL", "media TEXT"]) { try { db.exec(`ALTER TABLE diary ADD COLUMN ${col}`); } catch { /* 이미 있음 */ } }
// 일기는 사람별(2026-11-19): (day, who) 한 칸. 예전 일기는 주인 것으로 옮김
if (!(db.prepare("PRAGMA table_info(diary)").all() as { name: string }[]).some((c) => c.name === "who")) {
  db.exec("BEGIN");
  try {
    db.exec(`CREATE TABLE diary_new (day TEXT NOT NULL, who TEXT NOT NULL, mood TEXT, weather TEXT, body TEXT NOT NULL DEFAULT '', tags TEXT, updated_at TEXT NOT NULL,
      layout TEXT, paper TEXT, place TEXT, lat REAL, lng REAL, media TEXT, PRIMARY KEY (day, who))`);
    db.prepare("INSERT INTO diary_new (day, who, mood, weather, body, tags, updated_at, layout, paper, place, lat, lng, media) SELECT day, ?, mood, weather, body, tags, updated_at, layout, paper, place, lat, lng, media FROM diary").run(ownerLogin());
    db.exec("DROP TABLE diary; ALTER TABLE diary_new RENAME TO diary; COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}
/** 일기 쓴 사람 이름(프로필 이름, 없으면 주인 "나"·그 밖 "가족") */
const diaryName = (login: string) => profileFor(login)?.name?.trim() || (login === ownerLogin() ? "나" : "가족");
const diaryView = (r: Record<string, unknown>, me: string) => ({ ...r, mine: r.who === me, whoName: diaryName(String(r.who)) });
const photoDir = path.join(config.dataDir, "diary-photos");
fs.mkdirSync(photoDir, { recursive: true });
let lastGeo = 0;
let geoChain: Promise<unknown> = Promise.resolve();
/** 지오코딩은 한 번에 하나씩, 1.1초 간격(동시 요청이 같은 시각을 읽어 깨지지 않게, 리뷰 m10) */
function geoTurn() {
  const p = geoChain.then(async () => { const wait = 1100 - (Date.now() - lastGeo); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); lastGeo = Date.now(); });
  geoChain = p.catch(() => {});
  return p;
}
/** 사진·동영상 확장자 ↔ 형식 */
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic", "image/heif": "heif", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-m4v": "m4v", "video/3gpp": "3gp" };
const MIME: Record<string, string> = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
const isVideo = (name: string) => (MIME[path.extname(name).slice(1).toLowerCase()] ?? "").startsWith("video/");
type Att = { src: string; type: "photo" | "video" };

export function registerLife(app: FastifyInstance) {
  // 영화
  app.get<{ Querystring: { status?: string; q?: string } }>("/api/movies", async (req) => {
    const w: string[] = [], a: string[] = [];
    if (req.query.status) { w.push("status = ?"); a.push(req.query.status); }
    if (req.query.q) { w.push("(title LIKE ? OR review LIKE ?)"); a.push(`%${req.query.q}%`, `%${req.query.q}%`); }
    return db.prepare(`SELECT * FROM movies ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY status = 'watched', COALESCE(watched_on, created_at) DESC`).all(...a);
  });
  type MBody = { title: string; year?: number | null; status?: string; rating?: number | null; review?: string; watchedOn?: string | null; place?: string; genre?: string };
  const mcheck = (b: MBody) => {
    if (!b.title?.trim()) throw new HttpError(400, "영화 제목을 적어 주세요.");
    if (b.status && !["want", "watched"].includes(b.status)) throw new HttpError(400, "상태가 올바르지 않습니다.");
    if (b.rating != null && !(b.rating >= 0 && b.rating <= 5)) throw new HttpError(400, "별점은 0~5 입니다.");
  };
  app.post<{ Body: MBody }>("/api/movies", async (req) => {
    const b = req.body; mcheck(b);
    const r = db.prepare("INSERT INTO movies (title, year, status, rating, review, watched_on, place, genre, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(b.title.trim(), b.year || null, b.status ?? "want", b.rating ?? null, b.review?.trim() || null, b.watchedOn || null, b.place?.trim() || null, b.genre?.trim() || null, now());
    return { id: Number(r.lastInsertRowid) };
  });
  app.put<{ Params: { id: string }; Body: MBody }>("/api/movies/:id", async (req) => {
    const b = req.body; mcheck(b);
    db.prepare("UPDATE movies SET title = ?, year = ?, status = ?, rating = ?, review = ?, watched_on = ?, place = ?, genre = ? WHERE id = ?")
      .run(b.title.trim(), b.year || null, b.status ?? "want", b.rating ?? null, b.review?.trim() || null, b.watchedOn || null, b.place?.trim() || null, b.genre?.trim() || null, Number(req.params.id));
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>("/api/movies/:id", async (req) => { db.prepare("DELETE FROM movies WHERE id = ?").run(Number(req.params.id)); return { ok: true }; });

  // 일기
  /** 두 사람 일기를 같이 본다(mine = 내 것, whoName = 쓴 사람) */
  app.get<{ Querystring: { month?: string; q?: string } }>("/api/diary", async (req) => {
    const me = whoOf(req);
    if (req.query.q) return (db.prepare("SELECT * FROM diary WHERE body LIKE ? OR tags LIKE ? ORDER BY day DESC LIMIT 200").all(`%${req.query.q}%`, `%${req.query.q}%`) as Record<string, unknown>[]).map((r) => diaryView(r, me));
    const m = /^\d{4}-\d{2}$/.test(req.query.month ?? "") ? req.query.month! : new Date().toISOString().slice(0, 7);
    return (db.prepare("SELECT * FROM diary WHERE substr(day, 1, 7) = ? ORDER BY day DESC").all(m) as Record<string, unknown>[]).map((r) => diaryView(r, me));
  });
  /** 일기 지우기 — 사진·동영상 파일은 사진첩에 남긴다 */
  app.delete<{ Params: { day: string } }>("/api/diary/:day", async (req) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.day)) throw new HttpError(400, "날짜가 올바르지 않습니다.");
    db.prepare("DELETE FROM diary WHERE day = ? AND who = ?").run(req.params.day, whoOf(req)); // 내 일기만
    return { ok: true };
  });
  app.put<{ Params: { day: string }; Body: { mood?: string; weather?: string; body: string; tags?: string; layout?: unknown[]; paper?: string; place?: string; lat?: number | null; lng?: number | null; media?: Att[] } }>("/api/diary/:day", async (req) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.day)) throw new HttpError(400, "날짜가 올바르지 않습니다.");
    const b = req.body;
    const layout = Array.isArray(b.layout) ? b.layout.slice(0, 80) : [];
    const media = (Array.isArray(b.media) ? b.media : []).filter((m) => typeof m?.src === "string" && /^\/api\/diary-photo\/[\w.-]+$/.test(m.src)).slice(0, 500).map((m) => ({ src: m.src, type: m.type === "video" ? "video" : "photo" }));
    const me = whoOf(req);
    if (!b.body?.trim() && !b.mood && !layout.length && !media.length) { db.prepare("DELETE FROM diary WHERE day = ? AND who = ?").run(req.params.day, me); return { deleted: true }; }
    const lj = JSON.stringify(layout);
    if (lj.length > 200_000) throw new HttpError(400, "꾸미기 내용이 너무 큽니다.");
    db.prepare(`INSERT INTO diary (day, who, mood, weather, body, tags, layout, paper, place, lat, lng, media, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, who) DO UPDATE SET mood = excluded.mood, weather = excluded.weather, body = excluded.body, tags = excluded.tags, layout = excluded.layout, paper = excluded.paper, place = excluded.place, lat = excluded.lat, lng = excluded.lng, media = excluded.media, updated_at = excluded.updated_at`)
      .run(req.params.day, me, b.mood || null, b.weather || null, b.body ?? "", b.tags?.trim() || null, lj, b.paper || null, b.place?.trim() || null, typeof b.lat === "number" ? b.lat : null, typeof b.lng === "number" ? b.lng : null, JSON.stringify(media), now());
    return { ok: true };
  });
  /** 일기·사진첩 사진/동영상 올리기 — 디스크로 바로 흘려 저장(동영상 2GB 까지) → 주소를 돌려준다. */
  app.post<{ Params: { day: string } }>("/api/diary/:day/photo", async (req) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.day)) throw new HttpError(400, "날짜가 올바르지 않습니다.");
    const f = await req.file({ limits: { fileSize: 2 * 1024 * 1024 * 1024 } });
    const ext = f ? EXT[f.mimetype] : undefined;
    if (!f || !ext) { f?.file.resume(); throw new HttpError(400, "사진(jpg·png·webp·gif·heic)이나 동영상(mp4·mov·webm)만 넣을 수 있습니다."); }
    const name = `${req.params.day}-${crypto.randomBytes(5).toString("hex")}.${ext}`;
    const dst = path.join(photoDir, name);
    try { await pipeline(f.file, fs.createWriteStream(dst)); } catch (e) { fs.rmSync(dst, { force: true }); throw e; } // 끊기면 반쪽 파일 지움(리뷰 M9)
    if (f.file.truncated) { fs.rmSync(dst, { force: true }); throw new HttpError(400, "파일이 너무 큽니다(2GB 까지)."); }
    return { url: `/api/diary-photo/${name}`, type: ext && MIME[ext].startsWith("video/") ? "video" : "photo" };
  });
  /** 보기 — 동영상은 구간 요청(Range)을 받아 넘겨 보기·이어 보기가 된다 */
  app.get<{ Params: { name: string } }>("/api/diary-photo/:name", async (req, reply) => {
    if (!/^[\w.-]+$/.test(req.params.name)) return reply.status(400).send();
    const f = path.join(photoDir, req.params.name);
    if (!fs.existsSync(f)) return reply.status(404).send();
    const size = fs.statSync(f).size;
    reply.type(MIME[path.extname(f).slice(1).toLowerCase()] ?? "application/octet-stream").header("cache-control", "private, max-age=31536000").header("accept-ranges", "bytes").header("x-content-type-options", "nosniff");
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start >= size || start > end) return reply.status(416).header("content-range", `bytes */${size}`).send();
      start = Math.max(0, start); end = Math.max(start, end);
      return reply.status(206).header("content-range", `bytes ${start}-${end}/${size}`).header("content-length", end - start + 1).send(fs.createReadStream(f, { start, end }));
    }
    return reply.header("content-length", size).send(fs.createReadStream(f));
  });
  /** 사진첩 — 올린 사진·동영상 전부(날짜순), 일기에 쓰였는지 함께 */
  type AlbumItem = { name: string; url: string; type: string; day: string; size: number; at: string; diary: string | null; id?: number; thumb?: string; rootIdx?: number; dir?: string };
  const albumAll = (): AlbumItem[] => {
    const used = new Map<string, string>();
    for (const r of db.prepare("SELECT day, media, layout FROM diary").all() as { day: string; media: string | null; layout: string | null }[])
      for (const n of `${r.media ?? ""} ${r.layout ?? ""}`.matchAll(/\/api\/diary-photo\/([\w.-]+)/g)) used.set(n[1], r.day);
    const mine: AlbumItem[] = fs.readdirSync(photoDir).filter((n) => /^\d{4}-\d{2}-\d{2}-[\w]+\.\w+$/.test(n)).map((n) => {
      const st = fs.statSync(path.join(photoDir, n));
      return { name: n, url: `/api/diary-photo/${n}`, type: isVideo(n) ? "video" : "photo", day: n.slice(0, 10), size: st.size, at: st.mtime.toISOString(), diary: used.get(n) ?? null };
    });
    return [...mine, ...folderItems()].sort((a, b) => b.day.localeCompare(a.day) || b.at.localeCompare(a.at));
  };
  // shortcut: 매번 전체를 만들어 서버에서 거른다(폰으로 보내는 양만 줄임) — 서버가 느려지면 SQL 로 거르기
  /** ?month=YYYY-MM → 그 달만, ?root=번호&dir=하위경로 → 그 폴더 바로 안만(root=-1 은 BMP 일기용), 없으면 전부 */
  app.get<{ Querystring: { month?: string; root?: string; dir?: string } }>("/api/album", async (req) => {
    const { month, root, dir = "" } = req.query;
    const xs = albumAll();
    if (month) return xs.filter((x) => x.day.startsWith(`${month}-`));
    if (root != null) { const r = Number(root); return xs.filter((x) => (r === -1 ? x.id == null : x.rootIdx === r && x.dir === dir)); }
    return xs;
  });
  /** 사진첩 요약 — 달별·폴더별 개수와 폴더 표지(목록은 위에서 나눠 받는다) */
  app.get("/api/album/summary", async () => {
    const months = new Map<string, { m: string; photo: number; video: number }>();
    const folders = new Map<string, { root: number; dir: string; photo: number; video: number; cover: { url: string; thumb?: string; type: string } }>();
    for (const x of albumAll()) {
      const k = x.type === "video" ? "video" : "photo";
      const m = x.day.slice(0, 7);
      if (!months.has(m)) months.set(m, { m, photo: 0, video: 0 });
      months.get(m)![k]++;
      const root = x.rootIdx ?? -1, dir = x.dir ?? "", fk = `${root}|${dir}`;
      if (!folders.has(fk)) folders.set(fk, { root, dir, photo: 0, video: 0, cover: { url: x.url, thumb: x.thumb, type: x.type } });
      folders.get(fk)![k]++;
    }
    return { months: [...months.values()], folders: [...folders.values()] }; // 둘 다 최신순(albumAll 순서)
  });
  /** 지우기 — 파일과 함께 일기 첨부·꾸미기에서도 뺀다 */
  app.delete<{ Params: { name: string } }>("/api/diary-photo/:name", async (req) => {
    if (!/^[\w.-]+$/.test(req.params.name)) throw new HttpError(400, "이름이 올바르지 않습니다.");
    const src = `/api/diary-photo/${req.params.name}`;
    for (const r of db.prepare("SELECT day, media, layout FROM diary WHERE media LIKE ? OR layout LIKE ?").all(`%${req.params.name}%`, `%${req.params.name}%`) as { day: string; media: string | null; layout: string | null }[]) {
      const media = (JSON.parse(r.media || "[]") as Att[]).filter((m) => m.src !== src);
      const layout = (JSON.parse(r.layout || "[]") as { src?: string }[]).filter((e) => e.src !== src);
      db.prepare("UPDATE diary SET media = ?, layout = ?, updated_at = ? WHERE day = ?").run(JSON.stringify(media), JSON.stringify(layout), now(), r.day);
    }
    fs.rmSync(path.join(photoDir, req.params.name), { force: true });
    return { ok: true };
  });
  /** 좌표 → 주소(요청할 때만). */
  app.get<{ Querystring: { lat: string; lng: string } }>("/api/diary/geocode", async (req) => {
    const lat = Number(req.query.lat), lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new HttpError(400, "좌표가 올바르지 않습니다.");
    await geoTurn();
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=ko&zoom=16&lat=${lat}&lon=${lng}`, { headers: { "user-agent": "BMP-personal-diary/0.1" }, signal: AbortSignal.timeout(12_000) }).catch(() => null);
    const j = r?.ok ? ((await r.json()) as { display_name?: string; name?: string; address?: Record<string, string> }) : null;
    const a = j?.address ?? {};
    const short = [a.city ?? a.county ?? a.state, a.borough ?? a.suburb ?? a.city_district, a.quarter ?? a.neighbourhood ?? a.road].filter(Boolean).join(" ");
    return { place: j?.name || short || j?.display_name || null, full: j?.display_name ?? null };
  });

  // 메뉴 순서·숨김
  app.get("/api/settings/nav", async () => getSetting<{ order: string[]; hidden: string[] }>("navLayout", { order: [], hidden: [] }));
  app.put<{ Body: { order: string[]; hidden: string[] } }>("/api/settings/nav", async (req) => {
    const clean = (a: unknown) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && x.startsWith("/")).slice(0, 40) : []);
    const next = { order: clean(req.body.order), hidden: clean(req.body.hidden).filter((x) => x !== "/" && x !== "/settings") };
    setSetting("navLayout", next);
    return next;
  });
}
