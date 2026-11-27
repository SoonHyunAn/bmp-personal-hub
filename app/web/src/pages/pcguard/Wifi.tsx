import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Gauge, RefreshCw } from "lucide-react";
import { api, fmtDate } from "../../api";
import { Btn, Empty, ErrorNote, Loading, useErrorToast, useToast } from "../../ui";

/** PC 지킴이 · 와이파이 탭 — 지금 연결 상태·지연·속도·주변 혼잡·개선 방안(서버 wifi.ts). 측정만 하고 설정은 바꾸지 않는다 */
type Ping = { host: string; sent: number; got: number; loss: number; avg: number | null; max: number | null; jitter: number | null };
type Speed = { id: number; at: string; down: number | null; up: number | null; kind: string | null; band: string | null; channel: number | null; signal: number | null; rx: number | null };
type Tip = { level: "높음" | "보통" | "낮음"; title: string; why: string; how: string };
type Wifi = {
  at: string; kind: "wifi" | "wired" | "none"; label: string; speeding: boolean; gateway: string | null; gw: Ping | null; net: Ping | null; dns: number | null; nearby: number; speeds: Speed[]; tips: Tip[];
  wifi: { ssid: string | null; band: string | null; channel: number | null; radio: string | null; auth: string | null; rx: number | null; tx: number | null; signal: number | null; rssi: number | null } | null;
  cong: { same: number; near: number; level: "낮음" | "보통" | "높음"; best: number | null; util: number | null; channels: { ch: number; n: number; mine: boolean }[] } | null;
};

/** '이게 뭔가요' 한 줄 — 제목 바로 아래 쉬운 설명 */
export const What = ({ children }: { children: ReactNode }) => <p className="faint" style={{ fontSize: 13, margin: "2px 0 8px", lineHeight: 1.5 }}>{children}</p>;

const tnum = { fontVariantNumeric: "tabular-nums" } as const;
/** 무선 방식 → 와이파이 세대(쉬운 이름) */
const GEN: Record<string, string> = { "802.11be": "와이파이 7", "802.11ax": "와이파이 6", "802.11ac": "와이파이 5", "802.11n": "와이파이 4", "802.11g": "와이파이 3", "802.11a": "와이파이 2", "802.11b": "와이파이 1" };
const signalWord = (s: number) => (s >= 80 ? "아주 좋음" : s >= 60 ? "좋음" : s >= 40 ? "보통" : "약함");

function SignalBars({ value }: { value: number }) {
  const on = value >= 80 ? 4 : value >= 60 ? 3 : value >= 40 ? 2 : value > 0 ? 1 : 0;
  return (
    <span role="meter" aria-label="와이파이 신호" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={`${value}% ${signalWord(value)}`} style={{ display: "inline-flex", alignItems: "flex-end", gap: 3, height: 22 }}>
      {[0, 1, 2, 3].map((i) => <i key={i} style={{ width: 7, height: 7 + i * 5, border: "1px solid var(--frame)", background: i < on ? (on === 1 ? "var(--danger)" : "var(--ink)") : "transparent" }} />)}
    </span>
  );
}

function PingRow({ label, p }: { label: string; p: Ping | null }) {
  if (!p) return null;
  return (
    <li className="log-row"><span style={{ minWidth: 0, whiteSpace: "normal" }}><b>{label}</b> <span className="faint" style={{ fontSize: 12 }}>{p.host}</span>
      <div className="faint" style={{ fontSize: 13, ...tnum }}>{p.got ? <>평균 <b>{p.avg}ms</b> · 최대 {p.max}ms · 흔들림 {p.jitter}ms · </> : "응답 없음 · "}<span className={p.loss ? "danger-text" : ""}>손실 {p.loss}%</span></div></span></li>
  );
}

function ChannelBars({ cong }: { cong: NonNullable<Wifi["cong"]> }) {
  const max = Math.max(1, ...cong.channels.map((c) => c.n));
  return (
    <ul aria-label="채널별 주변 공유기 수" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
      {cong.channels.map((c) => (
        <li key={c.ch} style={{ display: "grid", gridTemplateColumns: "52px 1fr auto", alignItems: "center", gap: 8, fontSize: 13, ...tnum }}>
          <span style={{ fontWeight: c.mine ? 750 : 500 }}>{c.ch}번</span>
          <span aria-hidden style={{ height: 12, border: "1px solid var(--hair)", background: "var(--surface)" }}><i style={{ display: "block", height: "100%", width: `${(c.n / max) * 100}%`, background: c.mine ? "var(--sign)" : "var(--muted)", borderRight: c.n ? "1px solid var(--frame)" : 0 }} /></span>
          <span>{c.mine ? <span className="chip chip-sign">내 채널 · 다른 {c.n}</span> : `${c.n}개`}</span>
        </li>
      ))}
    </ul>
  );
}

export function WifiTab({ remote }: { remote: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const q = useQuery({ queryKey: ["pc", "wifi"], queryFn: () => api.get<Wifi>("/api/pc/wifi"), staleTime: 5 * 60_000 });
  const [busy, setBusy] = useState(false);
  const measure = async () => {
    setBusy(true);
    try { const r = await api.send<Speed>("POST", "/api/pc/wifi/speed"); toast({ text: `내려받기 ${r.down ?? "—"}Mbps · 올리기 ${r.up ?? "—"}Mbps` }); await qc.invalidateQueries({ queryKey: ["pc", "wifi"], exact: true }); }
    catch (e) { onError(e); } finally { setBusy(false); }
  };
  const running = busy || !!q.data?.speeding;

  if (q.isLoading) return <Loading label="신호·지연을 재는 중(10초쯤)" />;
  if (q.error || !q.data) return <ErrorNote error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data, w = d.wifi, last = d.speeds[0];

  return (
    <section className="stack" style={{ gap: 12 }} aria-busy={q.isFetching}>
      <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <What>지금 연결된 와이파이가 얼마나 튼튼하고 빠른지 재 보고, 느린 이유와 고치는 방법을 알려 줍니다. 재기만 하고 설정은 바꾸지 않습니다.</What>
        <Btn small variant="ghost" icon={RefreshCw} disabled={q.isFetching} onClick={() => void q.refetch()}>{q.isFetching ? "재는 중…" : "다시 재기"}</Btn>
      </div>

      <div className="grid2">
        <section className="panel stack" style={{ gap: 6 }}>
          <h2 style={{ margin: 0 }}>지금 연결</h2>
          {!w ? (
            <p style={{ margin: 0 }}>{d.kind === "wired" ? <><b>유선 연결</b> — 와이파이가 아니라 랜선으로 연결돼 있어 신호·채널 걱정이 없습니다.</> : <><b>연결 없음</b> — 인터넷에 연결돼 있지 않습니다.</>}</p>
          ) : (
            <>
              <div className="row" style={{ gap: 10, alignItems: "center" }}>
                {w.signal != null && <SignalBars value={w.signal} />}
                <span style={{ minWidth: 0 }}><b style={{ overflowWrap: "anywhere" }}>{w.ssid ?? "이름 숨김"}</b> <span className="faint" style={{ ...tnum, fontSize: 13 }}>신호 {w.signal ?? "—"}% {w.signal != null ? signalWord(w.signal) : ""}</span></span>
              </div>
              <div style={{ fontSize: 14, ...tnum }}>{w.band ?? "—"} · {w.channel ?? "—"}번 채널 · {w.radio ? `${GEN[w.radio] ?? w.radio} (${w.radio})` : "—"}</div>
              <div style={{ fontSize: 14, ...tnum }}>연결 속도 받기 <b>{w.rx ?? "—"}</b> · 보내기 <b>{w.tx ?? "—"}</b> Mbps</div>
              <What>연결 속도는 PC 와 공유기 사이 최고 속도입니다. 쉬고 있을 땐 낮게 보이다가 일할 때 올라갑니다. 2.4GHz 는 멀리 가지만 느리고, 5GHz 는 빠르지만 벽에 약합니다.</What>
            </>
          )}
        </section>

        <section className="panel stack" style={{ gap: 6 }}>
          <h2 style={{ margin: 0 }}>응답 시간</h2>
          <What>신호가 갔다 오는 시간(핑)입니다. 짧고 고를수록 화상 회의·게임이 매끄럽습니다. 손실은 중간에 사라진 비율이라 0% 여야 합니다.</What>
          <ul className="rows" style={{ margin: 0 }}>
            <PingRow label="공유기까지" p={d.gw} />
            <PingRow label="인터넷까지" p={d.net} />
            <li className="log-row"><span style={{ minWidth: 0, whiteSpace: "normal" }}><b>주소 찾기(DNS)</b><div className="faint" style={{ fontSize: 13, ...tnum }}>{d.dns == null ? "응답 없음" : `${d.dns}ms`} — 사이트 이름을 주소로 바꾸는 시간</div></span></li>
          </ul>
        </section>
      </div>

      <section className="panel stack" style={{ gap: 6 }}>
        <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0 }}>인터넷 속도</h2>
          {!remote && <Btn small icon={Gauge} disabled={running} onClick={() => void measure()}>{running ? "재는 중…(30초쯤)" : "속도 재기"}</Btn>}
        </div>
        <What>실제로 파일을 받아 보고(25MB) 보내 봐서(5MB, 빈 데이터) 잰 속도입니다. 영상 통화는 5Mbps, 4K 영상은 25Mbps 쯤이면 충분합니다.</What>
        {!last ? <p className="faint" style={{ margin: 0 }}>아직 잰 기록이 없습니다{remote ? " — PC 앞에서 '속도 재기'를 눌러 주세요." : ". '속도 재기'를 눌러 보세요."}</p> : (
          <ul className="rows" style={{ margin: 0 }}>
            {d.speeds.map((s) => (
              <li key={s.id} className="log-row"><span style={{ minWidth: 0, whiteSpace: "normal", ...tnum }}>받기 <b>{s.down ?? "—"}</b> · 보내기 <b>{s.up ?? "—"}</b> Mbps <span className="faint" style={{ fontSize: 12 }}>{fmtDate(s.at)}{s.kind === "wifi" ? ` · ${s.band ?? ""} ${s.channel ?? ""}번 · 신호 ${s.signal ?? "—"}%` : " · 유선"}</span></span></li>
            ))}
          </ul>
        )}
      </section>

      {d.cong && (
        <section className="panel stack" style={{ gap: 6 }}>
          <h2 style={{ margin: 0 }}>주변 혼잡도 <span className={`chip${d.cong.level === "높음" ? " chip-danger" : ""}`}>{d.cong.level}</span></h2>
          <What>근처 공유기가 같은 채널(무선 길)을 쓰면 서로 순서를 기다려 느려집니다. 주변 와이파이 {d.nearby}개를 봤고, 같은 채널 {d.cong.same}개 · 겹치는 옆 채널 {d.cong.near}개입니다.{d.cong.best != null && ` 가장 한산한 채널은 ${d.cong.best}번입니다.`}</What>
          <ChannelBars cong={d.cong} />
        </section>
      )}

      <section className="stack" style={{ gap: 6 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>이렇게 하면 나아집니다</h2>
        <What>잰 값을 보고 급한 것부터 골랐습니다.</What>
        {!d.tips.length ? <Empty title="지금은 고칠 게 없습니다.">{last ? "신호·지연·속도 모두 괜찮습니다." : "속도를 한 번 재면 인터넷 회선 쪽도 함께 살펴봅니다."}</Empty> : (
          <ul className="rows">
            {d.tips.map((t) => (
              <li key={t.title} className="log-row" style={{ alignItems: "flex-start", padding: "10px 12px" }}>
                <span style={{ minWidth: 0, whiteSpace: "normal" }}>
                  <span className={`chip${t.level === "높음" ? " chip-sign" : ""}`}>급함 {t.level}</span> <b>{t.title}</b>
                  <div className="faint" style={{ marginTop: 4, fontSize: 13.5 }}>왜: {t.why}</div>
                  <div style={{ marginTop: 2, fontSize: 14 }}>어떻게: {t.how}</div>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="faint" style={{ fontSize: 12, margin: 0 }}>마지막으로 잰 때 {fmtDate(d.at)}</p>
    </section>
  );
}
