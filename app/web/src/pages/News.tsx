import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bookmark, BookmarkCheck, ExternalLink, Flame, Plus, RefreshCw, X } from "lucide-react";
import { api, fmtDate, qs } from "../api";
import { Btn, Empty, ErrorNote, Loading, useErrorToast, useToast } from "../ui";

export type Feed = { id: string; label: string; group: "news" | "tax" | "watch" | "movie"; count: number; lastFetched: string | null };
export type Item = { id: number; feed: string; title: string; link: string; source: string | null; published: string | null; bookmarked?: number | boolean };

/** 북마크 별 — 누르면 넣고/빼기 */
export function MarkBtn({ it }: { it: { link: string; title: string; source: string | null; published: string | null; feed?: string; bookmarked?: number | boolean } }) {
  const qc = useQueryClient();
  const onError = useErrorToast();
  const toast = useToast();
  const on = !!it.bookmarked;
  const toggle = async (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    try {
      if (on) await api.send("DELETE", `/api/feeds/bookmarks${qs({ link: it.link })}`);
      else { await api.send("POST", "/api/feeds/bookmarks", { link: it.link, title: it.title, source: it.source, published: it.published, feed: it.feed }); toast({ text: "북마크에 넣었습니다" }); }
      qc.invalidateQueries({ queryKey: ["feeds"] }); qc.invalidateQueries({ queryKey: ["news-top"] }); qc.invalidateQueries({ queryKey: ["bookmarks"] });
    } catch (er) { onError(er); }
  };
  return <button type="button" className={`mark-btn${on ? " on" : ""}`} onClick={toggle} aria-label={on ? "북마크 빼기" : "북마크"} title={on ? "북마크 빼기" : "북마크"}>{on ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}</button>;
}

type Top = { rank: number; title: string; link: string; source: string | null; published?: string | null; outlets: number; sources: string[]; bestPos: number | null; score: number; bookmarked: boolean };
/** 오늘의 헤드라인 20(홈은 limit 10) — 화제성(구글 주요 순위·다룬 언론사 수·여러 분류) 순, 같은 소식은 하나로 */
/** 뉴스 날짜는 연도까지: 2026.11.16 14:30 */
const ymd = (iso: string | null | undefined) => { if (!iso) return ""; const d = new Date(iso); if (Number.isNaN(d.getTime())) return ""; const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
/** 오전 8시 전에는 어제 헤드라인을 보여 준다(밤사이 기사가 적어 순위가 불안정) */
const beforeEight = () => new Date().getHours() < 8;
const yesterday = () => { const d = new Date(Date.now() - 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export function TopHeadlines({ compact, day, limit }: { compact?: boolean; day?: string; limit?: number }) {
  const useDay = day ?? (beforeEight() ? yesterday() : undefined);
  const { data, isLoading } = useQuery({ queryKey: ["news-top", useDay ?? ""], queryFn: () => api.get<{ day: string; items: Top[]; days: string[] }>(`/api/news/top${qs({ day: useDay })}`), refetchInterval: 600_000 });
  if (isLoading) return <Loading />;
  if (!data?.items.length) return <Empty title={beforeEight() ? "오늘 헤드라인은 오전 8시에 불러옵니다." : "오늘 헤드라인을 모으는 중입니다."}>{beforeEight() ? "그 전에는 어제 헤드라인을 보여 드립니다." : "뉴스는 1시간마다 받아 옵니다."}</Empty>;
  return (
    <>
    {!day && useDay && <p className="faint" style={{ fontSize: 12, margin: "0 0 6px" }}>어제({useDay.slice(5).replace("-", ".")}) 헤드라인 — 오늘 것은 오전 8시에 불러옵니다.</p>}
    <ol className="top-news">
      {data.items.slice(0, limit ?? data.items.length).map((t) => (
        <li key={t.link}>
          <span className="top-rank">{t.rank}</span>
          <a href={t.link} target="_blank" rel="noreferrer noopener" className="top-title">{t.title}</a>
          <span className="top-meta" title={t.sources.join(", ")}>{t.source ?? ""}{t.outlets > 1 ? ` 외 ${t.outlets - 1}곳` : ""}{t.published ? ` · ${ymd(t.published)}` : ""}{!compact && t.bestPos ? ` · 구글 주요 ${t.bestPos}위` : ""}</span>
          <MarkBtn it={{ ...t, published: t.published ?? null }} />
        </li>
      ))}
    </ol>
    </>
  );
}

function Bookmarks() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["bookmarks"], queryFn: () => api.get<{ link: string; title: string; source: string | null; published: string | null; memo: string | null; created_at: string }[]>("/api/feeds/bookmarks") });
  const [q, setQ] = useState("");
  if (isLoading) return <Loading />;
  const list = (data ?? []).filter((b) => !q || b.title.includes(q) || (b.memo ?? "").includes(q));
  return (
    <div className="stack">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="북마크 검색(제목·메모)" aria-label="북마크 검색" style={{ maxWidth: 320 }} />
      {!list.length ? <Empty title="북마크한 기사가 없습니다.">기사 오른쪽 책갈피를 누르면 여기 남습니다(원래 목록에서 지워져도 남음).</Empty> : (
        <ul className="rows news-list">
          {list.map((b) => (
            <li key={b.link} className="news-row">
              <a className="rowlink" href={b.link} target="_blank" rel="noreferrer noopener" style={{ gridTemplateColumns: "1fr auto" }}>
                <span style={{ minWidth: 0 }}>
                  <span className="title" style={{ display: "block", whiteSpace: "normal" }}>{b.title}</span>
                  <span className="sub">{b.source ?? ""} · 북마크 {fmtDate(b.created_at)}</span>
                </span>
                <span className="meta">{ymd(b.published)} <ExternalLink size={12} aria-hidden /></span>
              </a>
              <input className="bm-memo" defaultValue={b.memo ?? ""} placeholder="메모" aria-label="메모" onBlur={async (e) => { if (e.target.value !== (b.memo ?? "")) { await api.send("PATCH", "/api/feeds/bookmarks", { link: b.link, memo: e.target.value }); qc.invalidateQueries({ queryKey: ["bookmarks"] }); } }} />
              <MarkBtn it={{ ...b, bookmarked: true }} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 뉴스 목록 — 분류 줄 + 제목·출처·시각. 링크는 원문 사이트로 연다. */
export function FeedList({ group, emptyHint }: { group: "news" | "tax" | "movie"; emptyHint: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const [feed, setFeed] = useState<string>("");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const { data: feeds } = useQuery({ queryKey: ["feeds"], queryFn: () => api.get<Feed[]>("/api/feeds") });
  const mine = (feeds ?? []).filter((f) => f.id !== "headline" && (f.group === group || (group === "news" && f.group === "watch")));
  const active = feed || mine[0]?.id || "";
  const items = useQuery({ queryKey: ["feeds", "items", active, q], queryFn: () => api.get<Item[]>(`/api/feeds/items${qs({ feed: active, q: q || undefined, limit: 150 })}`), enabled: !!active });
  const refresh = async () => {
    setBusy(true);
    try { const r = await api.send<{ added: number }>("POST", "/api/feeds/refresh", { group }); toast({ text: `새 소식 ${r.added}건` }); qc.invalidateQueries({ queryKey: ["feeds"] }); }
    catch (e) { onError(e); } finally { setBusy(false); }
  };
  const last = mine.map((f) => f.lastFetched).filter(Boolean).sort().at(-1);
  return (
    <div className="stack">
      <div className="row">
        <div className="seg" role="tablist" aria-label="분류">
          {mine.map((f) => <button key={f.id} type="button" role="tab" aria-selected={active === f.id} className={active === f.id ? "on" : undefined} onClick={() => setFeed(f.id)}>{f.label}</button>)}
        </div>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="제목 검색" aria-label="제목 검색" style={{ marginLeft: "auto", minWidth: 200 }} />
        <Btn icon={RefreshCw} onClick={() => void refresh()} disabled={busy}>{busy ? "받는 중" : "새로 받기"}</Btn>
      </div>
      <p className="faint" style={{ fontSize: 12 }}>구글 뉴스(한국) 공개 RSS · {last ? `마지막으로 받은 시각 ${fmtDate(last)}` : "아직 받은 적 없음"} · 1시간마다 자동으로 받습니다(설정 &gt; 자동 수집).</p>
      {items.isLoading ? <Loading /> : items.error ? <ErrorNote error={items.error} /> : !items.data?.length ? (
        <Empty title="아직 받은 소식이 없습니다." action={<Btn variant="primary" icon={RefreshCw} onClick={() => void refresh()} disabled={busy}>지금 받기</Btn>}>{emptyHint}</Empty>
      ) : (
        <ul className="rows news-list">
          {items.data.map((it) => (
            <li key={it.id} className="news-row">
              <a className="rowlink" href={it.link} target="_blank" rel="noreferrer noopener" style={{ gridTemplateColumns: "1fr auto" }}>
                <span style={{ minWidth: 0 }}>
                  <span className="title" style={{ display: "block", whiteSpace: "normal" }}>{it.title}</span>
                  <span className="sub">{it.source ?? ""}</span>
                </span>
                <span className="meta">{ymd(it.published)} <ExternalLink size={12} aria-hidden /></span>
              </a>
              <MarkBtn it={it} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 관심 키워드(F-081) — 키워드마다 뉴스 분류 하나가 생긴다. */
function Keywords() {
  const qc = useQueryClient();
  const onError = useErrorToast();
  const { data = [] } = useQuery({ queryKey: ["feeds", "keywords"], queryFn: () => api.get<string[]>("/api/feeds/keywords") });
  const [v, setV] = useState("");
  const save = async (ks: string[]) => {
    try { await api.send("PUT", "/api/feeds/keywords", { keywords: ks }); qc.invalidateQueries({ queryKey: ["feeds"] }); } catch (e) { onError(e); }
  };
  return (
    <form className="row" style={{ flexWrap: "wrap", gap: 6 }} onSubmit={(e) => { e.preventDefault(); if (v.trim()) { void save([...data, v.trim()]); setV(""); } }}>
      <span className="faint" style={{ fontSize: 13 }}>관심 키워드</span>
      {data.map((k) => (
        <span key={k} className="chip">{k} <button type="button" className="chip-x" aria-label={`${k} 빼기`} onClick={() => void save(data.filter((x) => x !== k))}><X size={12} /></button></span>
      ))}
      <input value={v} onChange={(e) => setV(e.target.value)} placeholder="예: 소상공인 지원, 엔비디아" aria-label="관심 키워드 추가" style={{ minWidth: 200 }} />
      <Btn small type="submit" icon={Plus} disabled={!v.trim()}>추가</Btn>
    </form>
  );
}

export function NewsPage() {
  const [tab, setTab] = useState<"top" | "all" | "marks">("top");
  const [day, setDay] = useState("");
  const days = useQuery({ queryKey: ["news-top", ""], queryFn: () => api.get<{ days: string[] }>("/api/news/top") });
  return (
    <>
      <div className="page-head">
        <div>
          <h1>뉴스</h1>
          <p>경제·IT·AI·연예·스포츠·세계·건강·정치·게임 헤드라인과 내 관심 키워드.</p>
        </div>
      </div>
      <nav className="tabs" aria-label="뉴스 보기">
        <button type="button" className={`tab${tab === "top" ? " active" : ""}`} onClick={() => setTab("top")}><Flame size={14} /> 오늘의 헤드라인 20</button>
        <button type="button" className={`tab${tab === "all" ? " active" : ""}`} onClick={() => setTab("all")}>분류별</button>
        <button type="button" className={`tab${tab === "marks" ? " active" : ""}`} onClick={() => setTab("marks")}>북마크</button>
      </nav>
      {tab === "top" && (
        <div className="stack">
          <div className="row">
            <select value={day} onChange={(e) => setDay(e.target.value)} aria-label="날짜"><option value="">오늘</option>{(days.data?.days ?? []).slice(1).map((d) => <option key={d} value={d}>{d}</option>)}</select>
            <span className="faint" style={{ fontSize: 12.5 }}>포털 조회수는 공개되지 않고 네이버·네이트·줌 뉴스는 자동 수집을 막아 두어, <b>화제성</b>으로 줄 세웁니다 — 구글 뉴스 '주요' 순위 + 같은 소식을 다룬 언론사 수 + 여러 분류에 함께 오른 정도. 같은 소식은 하나로 묶습니다.</span>
          </div>
          <TopHeadlines day={day || undefined} />
        </div>
      )}
      {tab === "all" && (
        <div className="stack">
          <Keywords />
          <FeedList group="news" emptyHint="인터넷이 연결돼 있으면 '지금 받기'로 바로 받아 옵니다." />
        </div>
      )}
      {tab === "marks" && <Bookmarks />}
    </>
  );
}
