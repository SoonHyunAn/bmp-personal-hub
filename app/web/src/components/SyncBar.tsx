import { useQuery } from "@tanstack/react-query";
import { api, type SyncProgress } from "../api";

type Fill = { accountId: number; account: string; running: boolean; folders: Record<string, { total: number; have: number }> };
const FOLDER: Record<string, string> = { INBOX: "받은편지함" };
const folderName = (f: string) => FOLDER[f] ?? f.replace(/^\[Gmail\]\//, "");

/** 메일 동기화 진행 바 — 계정마다 한 줄. 끝난 지 오래된 줄은 감춘다. */
export function SyncBar() {
  const { data } = useQuery({ queryKey: ["mailSync"], queryFn: () => api.get<SyncProgress[]>("/api/mail/sync/status"), staleTime: Infinity });
  const shown = (data ?? []).filter((p) => p.phase !== "done" || Date.now() - Date.parse(p.at) < 8000);
  // 옛 메일 채우기(뒤에서 조금씩) — 다 받은 폴더는 감춘다
  const fill = useQuery({ queryKey: ["mailBackfill"], queryFn: () => api.get<Fill[]>("/api/mail/backfill"), refetchInterval: (q) => (q.state.data?.some((f) => f.running) ? 4000 : 60_000) });
  // 계정마다 한 줄(모든 폴더 합계)
  const fills = (fill.data ?? []).map((f) => { const vs = Object.values(f.folders); return { key: String(f.accountId), account: f.account, folder: `전체 폴더 ${vs.length}개`, running: f.running, have: vs.reduce((x, v) => x + v.have, 0), total: vs.reduce((x, v) => x + v.total, 0) }; }).filter((f) => f.have < f.total);
  if (!shown.length && !fills.length) return null;
  return (
    <div className="syncbars" aria-live="polite">
      {fills.map((f) => (
        <div key={f.key} className="syncbar">
          <div className="syncbar-text"><b>{f.account}</b><span>{folderName(f.folder)} 옛 메일 {f.running ? "받는 중" : "이어 받기 대기(10분마다)"} {f.have.toLocaleString()} / {f.total.toLocaleString()}</span></div>
          <div className="syncbar-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((f.have / f.total) * 100)} aria-label={`${f.account} 옛 메일 받기`}><i style={{ width: `${Math.round((f.have / f.total) * 100)}%` }} /></div>
        </div>
      ))}
      {shown.map((p) => {
        const running = p.phase === "connect" || p.phase === "list" || p.phase === "preview";
        const pct = p.phase === "done" ? 100 : p.total ? Math.round((p.done / p.total) * 100) : 0;
        const label =
          p.phase === "connect" ? "메일 서버에 연결하는 중"
          : p.phase === "list" ? `${folderName(p.folder)} 목록 받는 중 ${p.done.toLocaleString()} / ${p.total.toLocaleString()}`
          : p.phase === "preview" ? `${folderName(p.folder)} 미리보기 받는 중 ${p.done.toLocaleString()} / ${p.total.toLocaleString()}`
          : p.phase === "done" ? `다 받았습니다 · 새 메일 ${p.fresh.toLocaleString()}통`
          : `동기화 실패: ${p.error ?? ""}`;
        return (
          <div key={p.accountId} className={`syncbar${p.phase === "error" ? " is-error" : ""}`}>
            <div className="syncbar-text"><b>{p.account}</b><span>{label}</span></div>
            <div className={`syncbar-track${running && !p.total ? " indeterminate" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${p.account} 동기화`}>
              <i style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
