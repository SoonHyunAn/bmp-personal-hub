import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ExternalLink } from "lucide-react";

/** 설정 > 사용설명서 — 메뉴마다 쓰는 법(img 를 주면 public/manual/<img>.png 를 함께 보여 준다) */
type Sec = { id: string; title: string; to: string; img?: string; what: string; how: string[]; tip?: string; more?: { img: string; cap: string }[] };

const START: Sec[] = [
  {
    id: "start", title: "처음 쓰기", to: "/",
    what: "BMP 는 내 PC 에서 도는 개인 생활 안내판입니다. 왼쪽 메뉴로 화면을 옮기고, 위 띠에는 지금 확인할 것(안 읽은 메일·연결 실패 등)이 나옵니다. 오른쪽 위 종 모양은 알림입니다.",
    how: [
      "홈에서 오늘 브리핑·헤드라인 10·안 읽은 메일·할 일을 한 번에 봅니다.",
      "어느 화면에서든 Ctrl+K 로 메뉴를 찾아 바로 갑니다.",
      "메뉴 순서·숨김과 테마는 설정에서 바꿉니다.",
    ],
    tip: "서버가 꺼져 있으면 화면이 열리지 않습니다. PC 를 켜 두고 절전은 끄세요.",
  },
  {
    id: "phone", title: "휴대폰으로 쓰기", to: "/",
    what: "휴대폰 폭에서는 왼쪽 메뉴 대신 아래 탭(4개 + 전체)이 나옵니다.",
    how: [
      "아래 '전체'를 누르면 모든 메뉴가 올라옵니다.",
      "'전체' → '아래 탭 고치기'에서 자주 쓰는 4개를 누르는 순서대로 고르고 저장합니다. 휴대폰마다 따로 저장됩니다.",
      "밖에서 쓰려면 설정 > 외부 접속(Tailscale)을 먼저 설정합니다.",
    ],
  },
];

const MENUS: Sec[] = [
  { id: "assistant", title: "비서", to: "/assistant", what: "아침 브리핑·할 일·사이트 감시를 모은 화면입니다.",
    how: ["브리핑: 오늘 일정·할 일·급한 메일을 한 줄씩 정리합니다.", "할 일: 적고, 기한·알림을 정하고, 끝나면 체크합니다. 메모·메일에서도 '할 일로'를 누르면 여기로 옵니다.", "감시: 사이트 주소와 키워드를 넣으면 바뀌거나 키워드가 나올 때 알려 줍니다."] },
  { id: "mail", title: "메일", to: "/mail", what: "Gmail·네이버 등 여러 계정을 한 곳에서 읽고 씁니다. 광고·위험 메일은 따로 표시하거나 걸러 냅니다.",
    how: ["위 '전체 / 광고 빼기 / 광고 / 위험·의심'으로 거릅니다.", "같은 이름의 폴더를 계정 구분 없이 합쳐 보는 보기로 바꿀 수 있습니다.", "자동 필터(규칙): 보낸 사람·제목·본문 조건을 직접 적어 옮기기·보관·삭제·읽음·별표를 자동으로 합니다.", "가르치기: 보낸 사람별로 한 통씩 보고 처리 방법을 고르면 그 사람 메일을 한꺼번에 정리하고, 다음부터 자동으로 하도록 규칙을 남깁니다.", "처리 기록: 규칙·지킴이가 한 일을 모아 보고 되돌립니다.", "구독·청구: 청구서·구독 메일을 모아 금액 변화를 봅니다.", "메일 보호(지킴이): 광고는 표시만/스팸으로, 위험 메일(피싱 도메인 DB·실행 파일 첨부·사칭)은 스팸함으로 보낼지 정합니다."] },
  { id: "news", title: "뉴스", to: "/news", what: "분야별 헤드라인과 그날 화제 헤드라인 20개(같은 소식은 하나로)를 보여 줍니다.",
    how: ["별 모양으로 북마크하고 '북마크' 탭에서 모아 봅니다.", "포털 조회수는 공개되지 않아 여러 언론사가 함께 다룬 정도로 '화제성'을 셉니다."] },
  { id: "memo", title: "메모", to: "/memo", what: "색·고정·검색·휴지통이 있는 메모장입니다. 이 PC 에 저장되고 휴대폰에서도 같은 메모가 보입니다.",
    how: ["'할 일로'를 누르면 BMP 할 일에 들어갑니다.", "제목·첫 줄에 날짜·시간이 있으면 '일정으로 넣기'가 나옵니다.", "마크다운으로 내보낼 수 있습니다."] },
  { id: "calendar", title: "캘린더", to: "/calendar", what: "일정·공휴일·기한 있는 할 일을 한 달력에 보여 줍니다. 네이버·구글 캘린더도 읽어서 함께 보여 줍니다.",
    how: ["구글 캘린더는 설정 > 구글 캘린더에서 계정을 연결한 뒤 켭니다(읽기 전용).", "위 칸에 '내일 오후 3시 치과'처럼 적으면 바로 일정이 됩니다.", ".ics 가져오기·내보내기가 됩니다."] },
  { id: "diary", title: "일기", to: "/diary", what: "하루 한 편. 사진·위치·스티커·글상자로 다이어리처럼 꾸밉니다. 이 PC 에만 저장됩니다.",
    how: ["날짜를 누르고 '쓰기'에서 글, '꾸미기'에서 사진·스티커를 놓습니다.", "'지금 위치'로 장소를 붙입니다."] },
  { id: "photos", title: "사진첩", to: "/photos", what: "이 PC 의 사진·동영상 폴더를 모아 봅니다. 휴대폰 사진 자동 올리기를 설정할 수 있습니다.",
    how: ["보여 줄 폴더를 고르면 날짜별로 모아 보여 줍니다."] },
  { id: "notifications", title: "알림", to: "/notifications", what: "BMP 알림(브리핑·급한 메일·할 일·감시·PC 지킴이·오류)을 모아 봅니다.",
    how: ["오른쪽 위 종 모양에서 바로 보고 읽음 처리합니다.", "알림 화면에서 폰 잠금 화면으로 받을 알림 종류와 조용한 시간을 정합니다. 사람마다 따로입니다."] },
  { id: "pc", title: "PC 지킴이", to: "/pc", what: "이 PC 의 상태와 보안 이벤트, 시작 프로그램, Wi-Fi 를 살펴봅니다.",
    how: ["새로 생긴 위험 신호는 알림으로도 옵니다."] },
  { id: "settings", title: "설정", to: "/settings", what: "테마·밀도, 메일 계정, 구글 캘린더 연결, 메뉴 순서·숨김, 읽기 전용 스위치, 외부 접속, 자동 수집 주기입니다.",
    how: ["메뉴 순서·숨김에서 왼쪽 메뉴를 정리합니다.", "읽기 전용을 켜면 메일 지우기·옮기기·보내기가 막힙니다.", "자동 수집 목록에서 수집별로 멈추거나 지금 실행합니다."] },
];

const ALL = [...START, ...MENUS];

function Shot({ img, cap }: { img: string; cap: string }) {
  return (
    <figure className="man-shot">
      <a href={`/manual/${img}.png`} target="_blank" rel="noreferrer"><img src={`/manual/${img}.png`} alt={cap} loading="lazy" /></a>
      <figcaption>{cap}</figcaption>
    </figure>
  );
}

export function ManualPage() {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <div className="page-head">
        <div><Link to="/settings" className="linkish" style={{ fontSize: 13 }}><ArrowLeft size={13} aria-hidden /> 설정</Link><h1>사용설명서</h1><p>메뉴마다 쓰는 법.</p></div>
      </div>
      <div className="man">
        <nav className="man-toc" aria-label="목차">
          {ALL.map((s) => <a key={s.id} href={`#m-${s.id}`} onClick={() => setOpen(s.id)} className={open === s.id ? "on" : ""}>{s.title}</a>)}
        </nav>
        <div className="man-body">
          {ALL.map((s) => (
            <section key={s.id} id={`m-${s.id}`} className="panel man-sec">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h2 style={{ margin: 0 }}>{s.title}</h2>
                <Link to={s.to} className="btn btn-sm"><ExternalLink size={14} aria-hidden /> <span>열기</span></Link>
              </div>
              <p className="man-what">{s.what}</p>
              <div className="man-grid" style={s.img ? undefined : { gridTemplateColumns: "1fr" }}>
                {s.img && <Shot img={s.img} cap={s.title} />}
                <div>
                  <ul className="man-how">{s.how.map((h, i) => <li key={i}>{h}</li>)}</ul>
                  {s.tip && <p className="man-tip">팁 · {s.tip}</p>}
                </div>
              </div>
              {s.more && <div className="man-more">{s.more.map((m) => <Shot key={m.img} img={m.img} cap={m.cap} />)}</div>}
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
