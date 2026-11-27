/**
 * 모든 표의 열 너비를 끌어서 바꾸기 — 머리 칸(없으면 첫 줄) 오른쪽 끝을 끌면 그 열만 넓어지고(표가 가로로 늘어남),
 * 두 번 누르면 원래대로. 너비는 이 브라우저에 화면·표 순서별로 기억한다.
 * React 가 그린 표를 건드리지 않도록 DOM 에 손잡이만 덧붙이고, 너비는 style 로만 바꾼다.
 */
const KEY = "bmp-colw";
type Saved = Record<string, number[]>;
const load = (): Saved => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } };
const save = (s: Saved) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 저장 못 해도 동작 */ } };

function headCells(t: HTMLTableElement): HTMLTableCellElement[] {
  const row = t.tHead?.rows[0]; // 머리 없는 표는 데이터 칸에 손잡이를 달지 않는다(리뷰 m17)
  return row ? [...row.cells] : [];
}
/** 화면 + 머리글 글자로 표를 구별(순번은 조건부 표 때문에 바뀜, 리뷰 m17) */
const tableKey = (t: HTMLTableElement, n: number) => `${location.pathname}#${headCells(t).map((c) => (c.textContent ?? "").trim().slice(0, 20)).join("|")}:${n}`;
function cols(t: HTMLTableElement) { return t.querySelector("colgroup") ? [...t.querySelectorAll<HTMLTableColElement>("colgroup > col")] : null; }

/** 지금 보이는 너비로 모든 열을 고정 — 그 뒤로는 끈 열만 바뀐다 */
function freeze(t: HTMLTableElement, cells: HTMLTableCellElement[]) {
  const ws = cells.map((c) => Math.round(c.getBoundingClientRect().width));
  apply(t, cells, ws);
  return ws;
}
function apply(t: HTMLTableElement, cells: HTMLTableCellElement[], ws: number[]) {
  const cg = cols(t);
  t.style.tableLayout = "fixed";
  t.style.width = `${ws.reduce((a, b) => a + b, 0)}px`;
  t.style.minWidth = "100%";
  ws.forEach((w, i) => {
    if (cg && cg[i]) cg[i].style.width = `${w}px`;
    if (cells[i]) cells[i].style.width = `${w}px`;
  });
}

function attach(t: HTMLTableElement) {
  const cells = headCells(t);
  if (cells.length < 2 || cells.some((c) => c.colSpan > 1)) return;
  if (cells.every((c) => c.querySelector(":scope > .col-rz"))) return;
  const k = tableKey(t, cells.length);
  const saved = load()[k];
  // React 가 머리 칸을 다시 만들면 너비가 빠지므로, 빠져 있으면 다시 적용
  if (saved?.length === cells.length && cells.some((c) => !c.style.width)) apply(t, cells, saved);
  cells.forEach((cell, i) => {
    if (i === cells.length - 1 || cell.querySelector(":scope > .col-rz")) return;
    if (getComputedStyle(cell).position === "static") cell.style.position = "relative";
    const h = document.createElement("span");
    h.className = "col-rz";
    h.title = "끌어서 열 너비 바꾸기 · 두 번 누르면 원래대로";
    h.addEventListener("click", (e) => e.stopPropagation());
    h.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      const s = load(); delete s[k]; save(s);
      t.style.tableLayout = t.style.width = t.style.minWidth = "";
      headCells(t).forEach((c) => (c.style.width = ""));
      cols(t)?.forEach((c) => (c.style.width = ""));
    });
    h.addEventListener("pointerdown", (e) => {
      e.preventDefault(); e.stopPropagation();
      const cs = headCells(t);
      const ws = freeze(t, cs);
      const x0 = e.clientX, w0 = ws[i];
      h.setPointerCapture(e.pointerId);
      document.body.classList.add("col-rz-drag");
      const move = (ev: PointerEvent) => { ws[i] = Math.max(40, Math.round(w0 + ev.clientX - x0)); apply(t, cs, ws); };
      const up = () => {
        h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up);
        document.body.classList.remove("col-rz-drag");
        const s = load(); s[k] = ws; save(s);
      };
      h.addEventListener("pointermove", move); h.addEventListener("pointerup", up);
    });
    cell.appendChild(h);
  });
}

let started = false;
export function startColumnResize() {
  if (started) return;
  started = true;
  let pending = 0;
  const scan = () => { pending = 0; document.querySelectorAll<HTMLTableElement>("main table, .content table").forEach(attach); };
  new MutationObserver(() => { if (!pending) pending = window.setTimeout(scan, 150); }).observe(document.body, { childList: true, subtree: true });
  scan();
}
