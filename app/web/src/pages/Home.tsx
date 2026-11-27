import { Link } from "react-router-dom";
import { useMe, useSaveProfile } from "../me";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Inbox, LayoutGrid } from "lucide-react";
import { api, fmtDate, fmtTime } from "../api";
import { linkHidden, useHiddenMenus, type Dashboard } from "../Shell";
import { Btn, Empty, ErrorNote, Loading, Pict, Sheet, useErrorToast, useToast } from "../ui";
import { SortableList } from "../components/Sortable";
import { TopHeadlines } from "./News";
import { BriefCard } from "./Assistant";

const KIND: Record<string, string> = { mail: "메일", file: "파일", settings: "설정" };
const STATUS: Record<string, string> = { in_progress: "진행 중", pending: "대기", reviewing: "검토 중", on_hold: "보류", done: "완료" };
export const statusLabel = (s: string) => STATUS[s] ?? (s.startsWith("waiting_") ? `${s.slice(8)} 대기` : s);

const greeting = () => {
  const h = new Date().getHours();
  return h < 11 ? "아침 확인" : h < 18 ? "오늘 진행" : "저녁 정리";
};

/** 홈: BMP 할 일(안 한 것) — 바로 체크, 링크가 있으면 그 화면으로 */
type HomeTodo = { done_at: string | null; id: number; text: string; due: string | null; source: string | null; link: string | null; overdue: boolean };
function HomeTodos() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const { data } = useQuery({ queryKey: ["todos"], queryFn: () => api.get<HomeTodo[]>("/api/todos") });
  const [more, setMore] = useState(false);
  const reload = () => qc.invalidateQueries({ queryKey: ["todos"] });
  const hiddenM = useHiddenMenus();
  const list = (data ?? []).filter((x) => !x.done_at && !linkHidden((x as { link?: string | null }).link, hiddenM)); // 체크한(했음) 것은 홈에서 빼고, '할 일 전체'에서만 보인다
  const shown = more ? list : list.slice(0, 6);
  const done = async (x: HomeTodo) => {
    try { await api.send("PATCH", `/api/todos/${x.id}`, { done: true }); reload(); toast({ text: "했음으로 표시했습니다", action: { label: "되돌리기", run: () => void api.send("PATCH", `/api/todos/${x.id}`, { done: false }).then(reload) } }); } catch (e) { onError(e); }
  };
  return (
    <section className="section">
      <div className="section-head"><h2><span className="num">{list.length}</span>할 일</h2><Link to="/assistant/todos">할 일 전체</Link></div>
      <ul className="rows">
        {!list.length && <li><Empty title="남은 할 일이 없습니다." /></li>}
        {shown.map((x) => (
          <li key={x.id} className="chore">
            <span>
              {x.source && <span className="chip chip-mini" style={{ marginRight: 6 }}>{x.source}</span>}
              {x.link ? <Link to={x.link}>{x.text}</Link> : x.text}
              {x.due && <span className={`faint${x.overdue ? " err" : ""}`} style={{ fontSize: 12 }}> · {x.due.slice(5).replace("-", ".")}</span>}
            </span>
            <Btn small icon={Check} onClick={() => void done(x)}>했음</Btn>
          </li>
        ))}
      </ul>
      {list.length > 6 && <Btn small variant="ghost" onClick={() => setMore(!more)}>{more ? "접기" : `${list.length - 6}개 더 보기`}</Btn>}
    </section>
  );
}

/** 홈 꾸미기 — 칸마다 위치(위 넓게·왼쪽·오른쪽)·순서·보이기를 이 기기에 기억 */
type Col = "top" | "left" | "right";
type Slot = { id: string; col: Col; hidden?: boolean };
export const BLOCKS: { id: string; label: string; col: Col }[] = [
  { id: "brief", label: "오늘 브리핑", col: "top" },
  { id: "news", label: "오늘의 헤드라인 10", col: "top" },
  { id: "mail", label: "안 읽은 메일", col: "left" },
  { id: "todos", label: "할 일", col: "right" },
  { id: "board", label: "최근 활동", col: "right" },
];
const LAYOUT_KEY = "bmp-home-layout";
const defaultLayout = (): Slot[] => BLOCKS.map((b) => ({ id: b.id, col: b.col }));
function loadLayout(fromProfile?: Slot[] | null): Slot[] {
  try {
    // 휴대폰 계정이 정한 홈이 있으면 그걸, 없으면 이 기기에 저장한 것
    const saved = (fromProfile ?? JSON.parse(localStorage.getItem(LAYOUT_KEY) || "null")) as Slot[] | null;
    if (!Array.isArray(saved)) return defaultLayout();
    const ok = saved.filter((x) => BLOCKS.some((b) => b.id === x.id));
    // 새로 생긴 칸은 원래 자리 기본값으로 뒤에 붙인다
    return [...ok, ...BLOCKS.filter((b) => !ok.some((x) => x.id === b.id)).map((b) => ({ id: b.id, col: b.col }))];
  } catch { return defaultLayout(); }
}
const COL_LABEL: Record<Col, string> = { top: "위 넓게", left: "왼쪽", right: "오른쪽" };
/** 홈 칸 → 그 칸이 속한 메뉴. 설정에서 메뉴를 숨기면 그 칸(알림)도 홈에 안 나온다 */
export const BLOCK_MENU: Record<string, string> = { brief: "/assistant", news: "/news", mail: "/mail", todos: "/assistant" };

function LayoutSheet({ layout, onChange, onClose }: { layout: Slot[]; onChange: (l: Slot[]) => void; onClose: () => void }) {
  const label = (id: string) => BLOCKS.find((b) => b.id === id)?.label ?? id;
  return (
    <Sheet title="홈 꾸미기" onClose={onClose}>
      <div className="stack">
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>⋮⋮ 를 끌어 순서를 바꾸고, 칸마다 보일지·어디에 둘지 정합니다. 이 기기(브라우저)에 저장되니 휴대폰과 PC 를 따로 꾸밀 수 있습니다. 휴대폰에서는 왼쪽·오른쪽이 위아래 한 줄로 이어집니다.</p>
        <SortableList className="home-layout-list" items={layout} keyOf={(x) => x.id} onChange={onChange} render={(x, handle) => (
          <div className={`home-layout-row${x.hidden ? " off" : ""}`}>
            {handle}
            <label className="check" style={{ flex: 1, minWidth: 0 }}><input type="checkbox" checked={!x.hidden} onChange={(e) => onChange(layout.map((y) => (y.id === x.id ? { ...y, hidden: !e.target.checked } : y)))} /> {label(x.id)}</label>
            <select value={x.col} onChange={(e) => onChange(layout.map((y) => (y.id === x.id ? { ...y, col: e.target.value as Col } : y)))} aria-label={`${label(x.id)} 위치`}>
              {(Object.keys(COL_LABEL) as Col[]).map((c) => <option key={c} value={c}>{COL_LABEL[c]}</option>)}
            </select>
          </div>
        )} />
        <div className="row"><Btn variant="ghost" onClick={() => onChange(defaultLayout())}>기본값으로</Btn><span style={{ flex: 1 }} /><Btn variant="primary" onClick={onClose}>다 했음</Btn></div>
      </div>
    </Sheet>
  );
}

export function HomePage() {
  const { data, error, refetch, isLoading } = useQuery({ queryKey: ["dashboard"], queryFn: () => api.get<Dashboard>("/api/dashboard") });
  const me = useMe();
  const saveProfile = useSaveProfile();
  const [layout, setLayoutRaw] = useState<Slot[]>(() => loadLayout(me.data?.profile?.home));
  useEffect(() => { if (me.data?.profile?.home) setLayoutRaw(loadLayout(me.data.profile.home)); }, [me.data?.profile?.home]);
  const [editing, setEditing] = useState(false);
  const hiddenMenus = useHiddenMenus();
  const setLayout = (l: Slot[]) => {
    setLayoutRaw(l);
    if (me.data?.login) { void saveProfile({ home: l }).catch(() => {}); return; } // 휴대폰 계정은 계정에 저장(같은 계정의 다른 기기도 같게)
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(l)); } catch { /* 저장 못 해도 이번엔 적용 */ }
  };
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorNote error={error} onRetry={() => refetch()} />;
  const t = data.today;
  const d = new Date();
  const block: Record<string, () => React.ReactNode> = {
    brief: () => <BriefCard />,
    news: () => (
      <section className="section home-top-news">
        <div className="section-head"><h2>오늘의 헤드라인 10</h2><Link to="/news">뉴스 · 북마크</Link></div>
        <TopHeadlines compact limit={10} />
      </section>
    ),
    mail: () => (
      <section className="section">
        <div className="section-head">
          <h2><span className="num">{t.unreadMail}</span>안 읽은 메일</h2>
          <Link to="/mail?unread=1">메일함</Link>
        </div>
        <ul className="rows">
          {!t.mailAccounts && (
            <li><Empty title="연결된 메일 계정이 없습니다." action={<Link to="/settings#mail" className="btn">계정 연결</Link>}>설정에서 Gmail·네이버·다음 계정을 앱 비밀번호로 연결하세요.</Empty></li>
          )}
          {!!t.mailAccounts && !t.recentMail.length && <li><Empty title="안 읽은 메일이 없습니다." /></li>}
          {t.recentMail.map((m) => (
            <li key={m.id}>
              <Link className="rowlink" to={`/mail?open=${m.id}`}>
                <Pict icon={Inbox} size={28} />
                <span style={{ minWidth: 0 }}>
                  <span className="title" style={{ display: "block" }}>{m.subject}</span>
                  <span className="sub" style={{ display: "block" }}>{m.from_name || m.from_addr} · {m.account_name}</span>
                </span>
                <span className="meta">{fmtDate(m.date)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    ),
    todos: () => <HomeTodos />,
    board: () => (
      <section className="board" aria-label="최근 활동">
        <div className="board-head"><h2>최근 활동</h2></div>
        {!data.board.length ? (
          <p className="empty-board">아직 기록된 활동이 없습니다. 파일을 옮기거나 메일을 받으면 여기에 쌓입니다.</p>
        ) : (
          <ol>
            {data.board.map((b, i) => (
              <li key={i}>
                <time dateTime={b.at}>{fmtTime(b.at)}</time>
                <span className="kind">{KIND[b.kind] ?? b.kind}</span>
                {b.link ? <Link to={b.link}>{b.text}</Link> : <span>{b.text}</span>}
              </li>
            ))}
          </ol>
        )}
      </section>
    ),
  };
  const shown = (c: Col) => layout.filter((x) => x.col === c && !x.hidden && block[x.id] && !(BLOCK_MENU[x.id] && hiddenMenus.has(BLOCK_MENU[x.id])));
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{greeting()}</h1>
          <p>{d.getMonth() + 1}월 {d.getDate()}일 · 메일 계정 {t.mailAccounts}개</p>
        </div>
        <Btn small variant="ghost" icon={LayoutGrid} onClick={() => setEditing(true)}>홈 꾸미기</Btn>
      </div>
      {shown("top").map((x) => <div key={x.id} className="home-top-block">{block[x.id]()}</div>)}
      <div className="home">
        <div className="stack" style={{ gap: 24 }}>{shown("left").map((x) => <div key={x.id}>{block[x.id]()}</div>)}</div>
        <div className="stack" style={{ gap: 24 }}>{shown("right").map((x) => <div key={x.id}>{block[x.id]()}</div>)}</div>
      </div>
      {editing && <LayoutSheet layout={layout} onChange={setLayout} onClose={() => setEditing(false)} />}
    </>
  );
}
