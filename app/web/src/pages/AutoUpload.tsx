/** 자동올리기 설정 — 휴대폰 1·2(아이폰·갤럭시). 켜기/끄기·데이터 경고·기기 키·단축어 안내 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Copy, KeyRound, Smartphone } from "lucide-react";
import { api, fmtDate } from "../api";
import { Btn, Loading, Sheet, useConfirm, useErrorToast, useToast } from "../ui";

type Dev = { name: string; phone: "iphone" | "galaxy"; registered: boolean; enabled: boolean; since: string; root: string | null; sub: string; monthly: boolean; photos: boolean; videos: boolean; wifiOnly: boolean; keyAt: string | null; hasKey: boolean; total: number; bytes: number; last: string | null; recent: { name: string; size: number; at: string }[]; nextSince: string; uploading: boolean; disk: { free: number; total: number } | null };
type Conf = { roots: string[]; devices: Record<string, Dev> };
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}GB` : `${(n / 1e6).toFixed(1)}MB`);

function Guide({ id, d, host }: { id: string; d: Dev; host: string }) {
  const base = `https://${host || "<PC주소>.ts.net"}/api/autoupload/${id}`;
  if (d.phone === "galaxy" && !d.registered) return <p className="faint" style={{ margin: 0, fontSize: 13 }}>갤럭시는 아직 등록 전이라 설정만 미리 맞춰 두었습니다(꺼짐). 등록할 때 Tailscale 연결과 자동화 앱을 함께 맞추면, 아이폰과 같은 주소({base}/…)로 올립니다.</p>;
  return (
    <details className="au-guide">
      <summary>아이폰 단축어로 연결하는 방법 (한 번만)</summary>
      <ol>
        <li>아이폰에 <b>Tailscale</b> 이 켜져 있어야 합니다(PC 와 같은 계정).</li>
        <li><b>단축어</b> 앱 → <b>+</b> 새 단축어, 이름 "BMP 자동올리기".</li>
        <li><b>네트워크 세부사항 가져오기</b>(Wi-Fi 네트워크 이름) → <b>만약</b> '값이 있음' 이면 텍스트 <code>wifi</code>, 아니면 <code>cellular</code> 를 변수 <b>망</b>에 넣기.{d.wifiOnly ? <> 'Wi-Fi 에서만'이 켜져 있으니 <b>망</b>이 <code>cellular</code> 면 <b>단축어 중단</b>(BMP 도 Wi-Fi 가 아니면 받지 않습니다).</> : null}</li>
        <li><b>URL 내용 가져오기</b>: <code>{base}/since</code>, 헤더 <code>X-BMP-Upload-Key</code> = 위에서 만든 키 → <b>사전 값 가져오기</b> 키 <code>since</code> → <b>텍스트에서 날짜 가져오기</b>.</li>
        <li><b>사진 찾기</b>: 필터 <i>촬영일</i> <i>이후</i> [위 날짜], 정렬 촬영일 오래된 순. (동영상도 '사진 찾기'에 포함됩니다)</li>
        <li><b>각 항목을 반복</b> 안에서 먼저 <b>이미 올린 사진인지 확인</b>: <b>URL 내용 가져오기</b> <code>{base}/check</code>, 헤더 <code>X-BMP-Upload-Key</code>=키, <code>X-Name</code>=[반복 항목의 파일 이름], <code>X-Size</code>=[반복 항목의 파일 크기(바이트)] → <b>사전 값 가져오기</b> <code>upload</code> → <b>만약</b> 거짓이면 다음 항목으로(<b>아무것도 안 함</b>). <span className="faint">(같은 사진은 PC 에 이미 있으면 보내지 않아 데이터·시간 절약. 보내도 BMP 가 내용 지문으로 한 번 더 걸러 냅니다)</span></li>
        <li>참이면 <b>URL 내용 가져오기</b>: <code>{base}/file</code>, 방법 <b>POST</b>, 헤더 <code>X-BMP-Client</code>=<code>1</code>, <code>X-BMP-Upload-Key</code>=키, <code>X-Network</code>=[변수 <b>망</b>], <code>X-Taken</code>=[반복 항목의 촬영일, ISO 8601], 요청 본문 <b>양식</b>: 필드 <code>file</code> = 파일 [반복 항목].</li>
        <li>반복이 끝나면 <b>URL 내용 가져오기</b>: <code>{base}/done</code>, POST, 같은 헤더 두 개.</li>
        <li><b>자동화</b> 탭 → 새 개인용 자동화 → <b>충전기 연결 시</b>(또는 매일 새벽 3시) → <b>즉시 실행</b> → 위 단축어.</li>
      </ol>
      <p className="faint" style={{ margin: 0, fontSize: 12 }}>아이폰 사진(HEIC)은 원본 그대로 저장합니다. BMP 는 꺼져 있으면 거절하고, 같은 파일은 다시 받지 않습니다. 이 단축어 단계는 아이폰에서 직접 확인하지 못했으니, 처음엔 사진 몇 장으로 시험해 보세요.</p>
    </details>
  );
}

export function AutoUploadSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const { data } = useQuery({ queryKey: ["autoupload"], queryFn: () => api.get<Conf>("/api/autoupload"), refetchInterval: 15_000 });
  const remote = useQuery({ queryKey: ["remote"], queryFn: () => api.get<{ host: string }>("/api/remote") });
  const [keys, setKeys] = useState<Record<string, string>>({});
  const put = async (id: string, b: Partial<Dev>) => { try { await api.send("PUT", `/api/autoupload/${id}`, b); qc.invalidateQueries({ queryKey: ["autoupload"] }); } catch (e) { onError(e); } };
  if (!data) return <Sheet title="자동올리기" onClose={onClose}><Loading /></Sheet>;
  return (
    <Sheet title="자동올리기" onClose={onClose} wide>
      <div className="stack">
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>정한 날짜 이후 폰으로 찍은 사진·동영상을 PC 사진 폴더로 자동으로 올립니다(네이버 MYBOX 자동 올리기처럼). 폰 쪽은 아이폰 '단축어' 자동화가 보내고, BMP 는 받기만 합니다. 결과는 BMP 알림(폰 앱 알림)으로 보냅니다.</p>
        {!data.roots.length && <p className="notice">먼저 사진첩에서 PC 사진 폴더를 연결해 주세요(PC 앞에서). 그 안에 '자동올리기/이름' 폴더로 저장합니다.</p>}
        {Object.entries(data.devices).map(([id, d]) => (
          <section key={id} className={`panel stack au-dev${d.enabled ? " on" : ""}`}>
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <h2 className="h2" style={{ margin: 0 }}><Smartphone size={17} aria-hidden /> {d.name}의 자동올리기 <span className="faint" style={{ fontSize: 13, fontWeight: 400 }}>{d.phone === "iphone" ? "아이폰" : "갤럭시"}{d.registered ? "" : " · 아직 미등록"}</span></h2>
              <button type="button" role="switch" aria-checked={d.enabled} className={`au-switch${d.enabled ? " on" : ""}`} onClick={async () => {
                if (d.enabled) { if (await confirm({ title: `${d.name} 자동올리기를 끌까요?`, body: "끄면 폰이 보내도 BMP 가 받지 않습니다.", confirmLabel: "끄기" })) void put(id, { enabled: false }); return; }
                if (!(await confirm({ title: `${d.name} 자동올리기를 켤까요?`, body: `${d.wifiOnly ? "✓ 'Wi-Fi 에서만 올리기'가 켜져 있습니다 — Wi-Fi 가 아니면 BMP 가 받지 않습니다." : "⚠ 'Wi-Fi 에서만 올리기'가 꺼져 있습니다. Wi-Fi 가 아닐 때 올리면 휴대폰 데이터(LTE·5G)를 씁니다 — 사진 1장 2~5MB, 동영상 1분 100~400MB."}\n이미 올린 사진은 걸러 내고 ${d.since} 이후 찍은 ${[d.photos && "사진", d.videos && "동영상"].filter(Boolean).join("·")}만 '${d.sub}' 에 올립니다.`, confirmLabel: d.wifiOnly ? "켜기" : "데이터 사용을 알고 켜기" }))) return;
                void put(id, { enabled: true }).then(() => toast({ text: `${d.name} 자동올리기를 켰습니다` }));
              }}><span className="au-knob" />{d.enabled ? "켜짐" : "꺼짐"}</button>
            </div>
            <p className={d.enabled ? "au-state on" : "au-state"}>{d.enabled ? `켜짐 — 폰이 보내면 받습니다${d.uploading ? " · 지금 올리는 중" : ""}.` : "꺼짐 — 폰이 보내도 BMP 가 거절합니다."}</p>
            <label className="check au-wifi" style={{ fontSize: 14 }}><input type="checkbox" checked={d.wifiOnly} onChange={async (e) => {
              if (!e.target.checked && !(await confirm({ title: "Wi-Fi 가 아닐 때도 올릴까요?", body: "LTE·5G 에서도 올리면 휴대폰 데이터가 나갑니다 — 동영상은 1분에 100~400MB.", confirmLabel: "데이터 사용을 알고 끄기", danger: true }))) return;
              void put(id, { wifiOnly: e.target.checked });
            }} /> <b>Wi-Fi 에서만 올리기</b> <span className="faint" style={{ fontSize: 12.5 }}>— 켜 두면 단축어가 Wi-Fi 라고 알려 준 것만 받습니다</span></label>
            {!d.wifiOnly && <div className="au-warn"><AlertTriangle size={15} aria-hidden /> 데이터 주의: Wi-Fi 가 아니어도 올립니다. 휴대폰 데이터가 나갈 수 있습니다(동영상 1분에 100~400MB).</div>}
            <div className="grid2">
              <label className="field"><span>이 날짜 이후 찍은 것부터</span><input type="date" value={d.since} onChange={(e) => e.target.value && void put(id, { since: e.target.value })} /></label>
              <label className="field"><span>저장할 PC 폴더</span>
                <select value={d.root ?? ""} onChange={(e) => void put(id, { root: e.target.value || null })} disabled={!data.roots.length}>{data.roots.map((r) => <option key={r} value={r}>{r.split(/[\\/]/).pop() || r}</option>)}</select>
              </label>
            </div>
            <label className="field"><span>그 안의 폴더 <small>월별로 나누면 '{d.sub}/2026-11' 처럼</small></span>
              <input defaultValue={d.sub} key={d.sub} onBlur={(e) => { if (e.target.value.trim() && e.target.value.trim() !== d.sub) void put(id, { sub: e.target.value.trim() }); }} />
            </label>
            <div className="row" style={{ gap: 14, flexWrap: "wrap", fontSize: 14 }}>
              <label className="check"><input type="checkbox" checked={d.photos} onChange={(e) => void put(id, { photos: e.target.checked })} /> 사진</label>
              <label className="check"><input type="checkbox" checked={d.videos} onChange={(e) => void put(id, { videos: e.target.checked })} /> 동영상</label>
              <label className="check"><input type="checkbox" checked={d.monthly} onChange={(e) => void put(id, { monthly: e.target.checked })} /> 월별 폴더</label>
              {d.phone === "galaxy" && <label className="check"><input type="checkbox" checked={d.registered} onChange={(e) => void put(id, { registered: e.target.checked })} /> 갤럭시 등록함</label>}
            </div>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <Btn small icon={KeyRound} onClick={async () => {
                if (d.hasKey && !(await confirm({ title: "기기 키를 새로 만들까요?", body: "예전 키는 바로 못 쓰게 됩니다. 단축어의 키도 바꿔야 합니다.", confirmLabel: "새로 만들기" }))) return;
                try { const r = await api.send<{ key: string }>("POST", `/api/autoupload/${id}/key`); setKeys({ ...keys, [id]: r.key }); qc.invalidateQueries({ queryKey: ["autoupload"] }); } catch (e) { onError(e); }
              }}>{d.hasKey ? "기기 키 다시 만들기" : "기기 키 만들기"}</Btn>
              {d.hasKey && !keys[id] && <span className="faint" style={{ fontSize: 12.5 }}>키 있음 · {d.keyAt ? fmtDate(d.keyAt) : ""}</span>}
              {keys[id] && <span className="au-key"><code>{keys[id]}</code><Btn small variant="ghost" icon={Copy} aria-label="키 복사" onClick={() => { void navigator.clipboard?.writeText(keys[id]); toast({ text: "복사했습니다 — 단축어 헤더에 붙여 넣으세요" }); }} /><small className="faint">지금만 보입니다</small></span>}
            </div>
            <div className="au-all">
              <b>처음 한 번 전부 올리기</b>
              <p className="faint" style={{ margin: "2px 0 6px", fontSize: 12.5 }}>폰에 있는 예전 사진까지 모두 올리려면 시작 날짜를 아주 예전으로 돌립니다. 같은 파일은 다시 받지 않고, 끊겨도 마지막으로 받은 사진 다음부터 이어 받습니다(단축어에서 '오래된 순' 정렬 필요).
                {d.disk ? ` PC 남은 공간 ${(d.disk.free / 1e9).toFixed(0)}GB.` : ""}</p>
              <p className="au-tip">📌 만 장이 넘으면 <b>케이블로 PC 에 한 번 복사</b>하는 게 훨씬 빠릅니다(몇 분~몇십 분). 갤럭시는 USB 연결 → '파일 전송' → 내 PC › Galaxy › DCIM › Camera, 아이폰은 USB 연결 → '신뢰' → 내 PC › Apple iPhone › DCIM 폴더를 사진 폴더 안 '{d.sub}' 로 복사하세요. 그 뒤엔 시작 날짜를 오늘로 두고 새로 찍는 것만 자동으로 올리면 됩니다.</p>
              <Btn small onClick={async () => {
                if (!(await confirm({ title: `${d.name} 폰의 사진을 전부 올릴까요?`, body: `⚠ 데이터·시간이 많이 듭니다. 만 장이면 사진·동영상 합쳐 30~60GB 정도입니다 — 반드시 Wi-Fi·충전 중에 하세요. 단축어가 한 번에 다 못 하면 여러 번(또는 여러 밤) 이어서 올립니다.${d.disk ? `
PC 남은 공간: ${(d.disk.free / 1e9).toFixed(0)}GB` : ""}`, confirmLabel: "예전 사진부터 전부 올리기" }))) return;
                void put(id, { since: "2000-01-01" }).then(() => toast({ text: "시작 날짜를 2000-01-01 로 바꿨습니다 — 단축어를 실행하면 오래된 사진부터 올라옵니다" }));
              }}>예전 사진부터 전부 올리기로 바꾸기</Btn>
            </div>
            <div className="faint" style={{ fontSize: 13 }}>지금까지 {d.total.toLocaleString()}개 · {mb(d.bytes)}{d.last ? ` · 마지막 ${fmtDate(d.last)}` : ""} · 다음엔 {new Date(d.nextSince).toLocaleString("ko-KR")} 이후 찍은 것부터</div>
            {d.recent.length > 0 && <ul className="brief-list" style={{ fontSize: 13 }}>{d.recent.map((r, i) => <li key={i}>{r.name} <span className="faint">{mb(r.size)} · {fmtDate(r.at)}</span></li>)}</ul>}
            <Guide id={id} d={d} host={remote.data?.host ?? ""} />
          </section>
        ))}
      </div>
    </Sheet>
  );
}
