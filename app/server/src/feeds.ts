/**
 * 뉴스. 토큰을 쓰지 않는다 — 공개 RSS(구글 뉴스 한국판)를 읽어 저장한다.
 * 데이터가 없어도(설치 직후·오프라인) 화면은 빈 상태로 동작한다.
 */
import type { FastifyInstance } from "fastify";
import { db, getSetting, now } from "./db.js";
import { emit } from "./events.js";
import { HttpError } from "./fsguard.js";

db.exec(`CREATE TABLE IF NOT EXISTS feed_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, feed TEXT NOT NULL, title TEXT NOT NULL, link TEXT NOT NULL, source TEXT,
  published TEXT, fetched_at TEXT NOT NULL, UNIQUE(feed, link))`);
// 오늘의 헤드라인용: 구글 주요 뉴스 순위(하루 중 가장 높았던 자리)·같은 기사를 다룬 언론사
for (const col of ["best_pos INTEGER", "pos_day TEXT", "related TEXT"]) { try { db.exec(`ALTER TABLE feed_items ADD COLUMN ${col}`); } catch { /* 이미 있음 */ } }
db.exec(`CREATE TABLE IF NOT EXISTS feed_bookmarks (link TEXT PRIMARY KEY, title TEXT NOT NULL, source TEXT, published TEXT, feed TEXT, memo TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS news_top (day TEXT NOT NULL, rank INTEGER NOT NULL, title TEXT NOT NULL, link TEXT NOT NULL, source TEXT, outlets INTEGER NOT NULL, sources TEXT, score REAL NOT NULL, best_pos INTEGER, PRIMARY KEY (day, rank));`);

const G = (q: string) => `https://news.google.com/rss${q}${q.includes("?") ? "&" : "?"}hl=ko&gl=KR&ceid=KR:ko`;
const topic = (t: string) => G(`/headlines/section/topic/${t}`);
const search = (q: string) => G(`/search?q=${encodeURIComponent(q)}`);

/** 뉴스 분류 — 요구사항(연예 포함, 한국어 전용). */
export const FEEDS: { id: string; label: string; group: "news" | "watch" | "movie"; url: string }[] = [
  { id: "movie-news", label: "영화 소식", group: "movie", url: search("영화 개봉 OR 박스오피스 OR 시사회 when:7d") },
  { id: "movie-ott", label: "OTT 신작", group: "movie", url: search("넷플릭스 OR 디즈니플러스 OR 티빙 OR 쿠팡플레이 신작 공개 when:7d") },
  { id: "headline", label: "주요", group: "news", url: G("") },
  { id: "economy", label: "경제", group: "news", url: topic("BUSINESS") },
  { id: "tech", label: "IT·과학", group: "news", url: topic("TECHNOLOGY") },
  { id: "ai", label: "AI", group: "news", url: search("AI OR 인공지능 OR LLM when:3d") },
  { id: "ent", label: "연예", group: "news", url: topic("ENTERTAINMENT") },
  { id: "sports", label: "스포츠", group: "news", url: topic("SPORTS") },
  { id: "world", label: "세계", group: "news", url: topic("WORLD") },
  { id: "health", label: "건강", group: "news", url: topic("HEALTH") },
  { id: "politics", label: "정치", group: "news", url: search("정치 OR 국회 OR 대통령실 OR 여야 when:2d") },
  { id: "game", label: "게임", group: "news", url: search("게임 출시 OR 게임업계 OR 신작 게임 OR e스포츠 when:3d") },
];

/** 관심 키워드 뉴스(F-081) — 설정에 적은 키워드마다 구글 뉴스 검색 피드를 하나씩 만든다. */
export const newsKeywords = () => getSetting<string[]>("newsKeywords", []);
const kwId = (k: string) => `kw-${Buffer.from(k).toString("base64url").slice(0, 24)}`;
export function allFeeds() {
  return [...FEEDS, ...newsKeywords().map((k) => ({ id: kwId(k), label: k, group: "watch" as const, url: search(`${k} when:7d`) }))];
}

const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim();
const tag = (xml: string, t: string) => { const m = xml.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return m ? decode(m[1]) : null; };

async function fetchFeed(f: (typeof FEEDS)[number]) {
  const r = await fetch(f.url, { headers: { "user-agent": "BMP/0.1 (personal desktop app)" }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${f.label} ${r.status}`);
  const xml = await r.text();
  const ins = db.prepare("INSERT INTO feed_items (feed, title, link, source, published, fetched_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(feed, link) DO NOTHING");
  const day = kstDay();
  const posUp = db.prepare("UPDATE feed_items SET best_pos = CASE WHEN pos_day = ? AND best_pos IS NOT NULL AND best_pos <= ? THEN best_pos ELSE ? END, pos_day = ?, related = ? WHERE feed = ? AND link = ?");
  let added = 0, idx = 0;
  for (const it of xml.split("<item>").slice(1).map((x) => x.split("</item>")[0])) {
    idx++;
    const link = tag(it, "link");
    let title = tag(it, "title");
    if (!link || !title) continue;
    const source = tag(it, "source");
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    const pub = tag(it, "pubDate");
    added += Number(ins.run(f.id, title, link, source, pub ? new Date(pub).toISOString() : null, now()).changes);
    // 설명 안의 '관련 기사' 목록 = 같은 소식을 다룬 다른 언론사
    const desc = tag(it, "description") ?? "";
    const rel = [...decode(desc).matchAll(/<font[^>]*>([^<]+)<\/font>/g)].map((m) => m[1].trim());
    posUp.run(day, idx, idx, day, rel.length ? JSON.stringify([...new Set(rel)]) : null, f.id, link);
  }
  // 분류마다 최근 300개만 남긴다
  db.prepare("DELETE FROM feed_items WHERE feed = ? AND id NOT IN (SELECT id FROM feed_items WHERE feed = ? ORDER BY COALESCE(published, fetched_at) DESC LIMIT 300)").run(f.id, f.id);
  return added;
}

export async function refreshFeeds(group?: "news") {
  const res = await Promise.allSettled(allFeeds().filter((f) => !group || f.group === group || (group === "news" && f.group === "watch")).map(fetchFeed));
  try { saveTopToday(); } catch { /* 순위 저장 실패해도 뉴스는 받음 */ }
  emit({ type: "activity" });
  const failed = res.filter((r) => r.status === "rejected");
  if (failed.length === res.length && res.length) throw new Error((failed[0] as PromiseRejectedResult).reason?.message ?? "뉴스를 받지 못했습니다");
  return res.reduce((s, r) => s + (r.status === "fulfilled" ? r.value : 0), 0);
}

// ───────── 오늘의 헤드라인 20 (내용 중복 없이, 홈은 앞 10개만)
// 조회수는 포털이 공개하지 않고(네이버·네이트·줌 뉴스는 robots 로 자동 수집 금지) → 화제성으로 대신 줄 세운다:
//  ① 구글 뉴스 '주요' 순위(오늘 가장 높았던 자리) ② 같은 소식을 다룬 서로 다른 언론사 수 ③ 여러 분류에 함께 올라온 횟수
const kstDay = (d = new Date()) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
const STOP = new Set(["속보", "단독", "종합", "오늘", "기자", "뉴스", "영상", "사진", "포토", "현장", "이슈", "전문", "인터뷰", "관련", "발표", "공개", "오전", "오후"]);
function tokens(title: string) {
  return new Set(title.replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)/g, " ").replace(/[“”"‘’'…·,.!?~:;|/\\<>《》「」『』-]/g, " ").split(/\s+/)
    .map((w) => (w.length >= 3 ? w.replace(/(은|는|이|가|을|를|의|에|에서|으로|로|와|과|도|만|까지|부터|에게|께)$/, "") : w))
    .filter((w) => w.length >= 2 && !STOP.has(w)));
}
const sim = (a: Set<string>, b: Set<string>) => { let n = 0; for (const x of a) if (b.has(x)) n++; return { n, j: n / (a.size + b.size - n || 1) }; };

type Row = { feed: string; title: string; link: string; source: string | null; published: string | null; best_pos: number | null; pos_day: string | null; related: string | null };
export function topHeadlines(day = kstDay()) {
  const from = new Date(`${day}T00:00:00+09:00`).toISOString(), to = new Date(new Date(`${day}T00:00:00+09:00`).getTime() + 86_400_000).toISOString();
  const groups = new Set(allFeeds().filter((f) => f.group === "news" || f.group === "watch").map((f) => f.id));
  const rows = (db.prepare("SELECT feed, title, link, source, published, best_pos, pos_day, related FROM feed_items WHERE COALESCE(published, fetched_at) >= ? AND COALESCE(published, fetched_at) < ?").all(from, to) as Row[]).filter((r) => groups.has(r.feed));
  type C = { items: Row[]; tok: Set<string>; sources: Set<string>; feeds: Set<string>; best: number | null };
  const cs: C[] = [];
  for (const r of rows.sort((a, b) => (a.best_pos ?? 999) - (b.best_pos ?? 999))) {
    const t = tokens(r.title);
    if (t.size < 2) continue;
    const hit = cs.find((c) => { const x = sim(c.tok, t); return x.j >= 0.34 || x.n >= 4; });
    const rel: string[] = r.related ? JSON.parse(r.related) : [];
    const pos = r.feed === "headline" && r.pos_day === day ? r.best_pos : null;
    if (hit) {
      hit.items.push(r); for (const w of t) hit.tok.add(w); hit.feeds.add(r.feed);
      for (const s of [r.source, ...rel]) if (s) hit.sources.add(s);
      if (pos != null && (hit.best == null || pos < hit.best)) hit.best = pos;
    } else cs.push({ items: [r], tok: t, sources: new Set([r.source, ...rel].filter(Boolean) as string[]), feeds: new Set([r.feed]), best: pos });
  }
  const scored = cs.map((c) => {
    const score = c.sources.size * 1.5 + (c.best != null ? Math.max(0, 36 - c.best) / 2 : 0) + (c.feeds.size - 1) * 2;
    const rep = c.items.find((i) => i.feed === "headline") ?? c.items.sort((a, b) => (a.published ?? "").localeCompare(b.published ?? ""))[0];
    return { title: rep.title, link: rep.link, source: rep.source, published: rep.published, outlets: c.sources.size, sources: [...c.sources].slice(0, 8), bestPos: c.best, score: Math.round(score * 10) / 10, tok: c.tok };
  }).sort((a, b) => b.score - a.score);
  // 뽑힌 것끼리도 한 번 더 겹침 확인(같은 사건 다른 각도)
  const out: typeof scored = [];
  for (const x of scored) { if (out.some((o) => sim(o.tok, x.tok).j >= 0.25)) continue; out.push(x); if (out.length === 20) break; }
  return out.map(({ tok, ...x }, i) => ({ rank: i + 1, ...x }));
}
/** 뉴스를 받을 때마다 오늘 순위를 저장 → 지난 날도 그날 순위로 볼 수 있다 */
export function saveTopToday() {
  const day = kstDay();
  const top = topHeadlines(day);
  if (!top.length) return;
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM news_top WHERE day = ?").run(day);
    const ins = db.prepare("INSERT INTO news_top (day, rank, title, link, source, outlets, sources, score, best_pos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const t of top) ins.run(day, t.rank, t.title, t.link, t.source, t.outlets, JSON.stringify(t.sources), t.score, t.bestPos);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}

export function registerFeeds(app: FastifyInstance) {
  app.get<{ Querystring: { day?: string } }>("/api/news/top", async (req) => {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day ?? "") ? req.query.day! : kstDay();
    const saved = db.prepare("SELECT * FROM news_top WHERE day = ? ORDER BY rank").all(day) as { link: string; sources: string | null }[];
    const items = day === kstDay() || !saved.length ? topHeadlines(day) : saved.map((r) => ({ ...r, sources: r.sources ? JSON.parse(r.sources) : [] }));
    const marked = new Set((db.prepare("SELECT link FROM feed_bookmarks").all() as { link: string }[]).map((r) => r.link));
    return { day, items: items.map((x) => ({ ...x, bookmarked: marked.has((x as { link: string }).link) })), days: (db.prepare("SELECT DISTINCT day FROM news_top ORDER BY day DESC LIMIT 30").all() as { day: string }[]).map((r) => r.day) };
  });
  // 북마크 — 원본은 300개 넘으면 지워지므로 제목·출처를 따로 남긴다
  app.get("/api/feeds/bookmarks", async () => db.prepare("SELECT * FROM feed_bookmarks ORDER BY created_at DESC").all());
  app.post<{ Body: { link: string; title: string; source?: string | null; published?: string | null; feed?: string | null } }>("/api/feeds/bookmarks", async (req) => {
    const b = req.body;
    if (!/^https?:\/\//.test(b.link ?? "") || !b.title?.trim()) throw new HttpError(400, "기사 주소와 제목이 필요합니다.");
    db.prepare("INSERT OR IGNORE INTO feed_bookmarks (link, title, source, published, feed, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(b.link, b.title.trim(), b.source ?? null, b.published ?? null, b.feed ?? null, now());
    return { ok: true };
  });
  app.patch<{ Body: { link: string; memo: string } }>("/api/feeds/bookmarks", async (req) => { db.prepare("UPDATE feed_bookmarks SET memo = ? WHERE link = ?").run(req.body.memo?.trim() || null, req.body.link); return { ok: true }; });
  app.delete<{ Querystring: { link: string } }>("/api/feeds/bookmarks", async (req) => { db.prepare("DELETE FROM feed_bookmarks WHERE link = ?").run(req.query.link); return { ok: true }; });

  app.get("/api/feeds", async () => allFeeds().map(({ id, label, group }) => {
    const r = db.prepare("SELECT COUNT(*) AS n, MAX(fetched_at) AS last FROM feed_items WHERE feed = ?").get(id) as { n: number; last: string | null };
    return { id, label, group, count: r.n, lastFetched: r.last };
  }));

  app.get<{ Querystring: { feed?: string; q?: string; limit?: string } }>("/api/feeds/items", async (req) => {
    const where: string[] = [], args: (string | number)[] = [];
    if (req.query.feed) { where.push("f.feed = ?"); args.push(req.query.feed); }
    if (req.query.q) { where.push("f.title LIKE ?"); args.push(`%${req.query.q}%`); }
    return db.prepare(`SELECT f.id, f.feed, f.title, f.link, f.source, f.published, (b.link IS NOT NULL) AS bookmarked FROM feed_items f LEFT JOIN feed_bookmarks b ON b.link = f.link ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY COALESCE(f.published, f.fetched_at) DESC LIMIT ?`).all(...args, Math.min(Number(req.query.limit ?? 100), 300));
  });

  app.get("/api/feeds/keywords", async () => newsKeywords());
  app.put<{ Body: { keywords: string[] } }>("/api/feeds/keywords", async (req) => {
    const ks = [...new Set((req.body.keywords ?? []).map((k) => String(k).trim()).filter(Boolean))].slice(0, 20);
    db.prepare("INSERT INTO settings (key, value) VALUES ('newsKeywords', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(ks));
    void refreshFeeds().catch(() => {});
    return ks;
  });

  app.post<{ Body: { group?: "news" } }>("/api/feeds/refresh", async (req) => {
    try { return { added: await refreshFeeds(req.body?.group) }; }
    catch (e) { throw new HttpError(502, `뉴스를 받지 못했습니다: ${(e as Error).message}. 인터넷 연결을 확인하세요.`, "FEED"); }
  });
}
