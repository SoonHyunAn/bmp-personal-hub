---
name: BMP
description: 개인 업무 안내판 — 공항 안내 체계처럼 다음에 정할 것과 방향만 보여 주는 데스크톱 업무 앱
colors:
  sign: "#FFCC00"
  sign-ink: "#0B0B0B"
  sign-soft: "#FFF4C2"
  ink: "#0B0B0B"
  frame: "#1A1A1A"
  paper: "#FFFFFF"
  ground: "#FFFFFF"
  surface: "#E6E6E6"
  hair: "#D2D2CF"
  muted: "#4A4A48"
  faint: "#6B6B68"
  danger: "#C8102E"
  ok: "#0A7A3B"
  board: "#0B0B0B"
  board-ink: "#F2F2F2"
  dark-paper: "#161616"
  dark-ground: "#0E0E0E"
  dark-ink: "#F0F0EE"
  board-edge: "#000000"
  board-line: "#2A2A2A"
  board-muted: "#9A9A9A"
  danger-on-dark: "#FF6B6B"
  toast-muted: "#BBBBBB"
  scrim-dialog: "rgb(0 0 0 / 0.38)"
  scrim-palette: "rgb(0 0 0 / 0.32)"
  shadow-toast: "rgb(0 0 0 / 0.25)"
  shadow-menu: "rgb(0 0 0 / 0.18)"
typography:
  micro:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 700
  caption:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
  body-compact:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
  lead:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 750
  emphasis:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 800
  board-title:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 800
  subject:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "21px"
    fontWeight: 750
  count-small:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 800
  brand:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 800
  page-title:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.02em"
  count:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "34px"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "-0.03em"
  section:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 750
  body:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Source Sans 3 Variable, Noto Sans KR Variable, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
  board:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
rounded:
  frame: "2px"
  badge: "9px"
  stamp: "999px"
spacing:
  gap: "16px"
  gap-compact: "12px"
  page-x: "28px"
  row: "36px"
  row-compact: "30px"
components:
  rail:
    backgroundColor: "{colors.sign}"
    textColor: "{colors.sign-ink}"
    width: "232px"
  rail-link-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.sign}"
  decision-band:
    backgroundColor: "{colors.sign}"
    textColor: "{colors.sign-ink}"
    height: "64px"
  pictogram:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.frame}"
    size: "32px"
  button:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.frame}"
    height: "{spacing.row}"
    padding: "0 12px"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.frame}"
    height: "{spacing.row}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "#FFFFFF"
    rounded: "{rounded.frame}"
  sign-button:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    height: "44px"
  chip-sign:
    backgroundColor: "{colors.sign}"
    textColor: "{colors.sign-ink}"
    rounded: "{rounded.frame}"
    height: "22px"
  live-board:
    backgroundColor: "{colors.board}"
    textColor: "{colors.board-ink}"
    typography: "{typography.board}"
---

# BMP 디자인 시스템

## Overview

공항 안내 체계를 업무 앱에 옮긴 세계. 노란 안내판은 **어디로 가야 하는지**만 말한다: 왼쪽 노란 레일은 모듈, 화면 위 노란 결정 띠는 지금 정해야 할 것(최대 3개). 본문은 흰 판 위 1px 프레임과 표·목록으로 조용하고, 활동 기록만 검은 전광판(고정폭·노란 시각)으로 따로 선다. 아이콘은 늘 검은 사각 칸 안의 흰 픽토그램.

메뉴·버튼·입력·표는 평범한 웹 컨트롤 그대로다. 세계는 색·글꼴·밀도·대표 동작(결정 띠) 네 가지로만 들어온다. 사용자가 강조색(안내판 색)·밀도·라이트/다크를 바꿀 수 있다.

## Colors

- **sign #FFCC00** — 레일, 결정 띠, 체크인 완료 칸, 선택 강조(::selection), 전광판 시각. 다른 곳에 장식으로 쓰지 않는다. 사용자가 바꾸면 `sign-ink` 는 밝기로 자동 결정(#0B0B0B 또는 #FFFFFF).
- **ink #0B0B0B / paper #FFFFFF** — 글자와 판. 활성 메뉴는 검은 띠 위 노란 글자로 뒤집는다.
- **surface #E6E6E6 · hair #D2D2CF** — 표 머리, 호버, 1px 안쪽 구분선.
- **danger #C8102E** — 삭제·영구 삭제·실패에만. **ok #0A7A3B** 는 상태 표시만.
- 다크: ground #0E0E0E, paper #161616, ink #F0F0EE, 레일과 띠는 노랑 그대로, 픽토그램은 밝은 칸에 검은 그림.

## Typography

Source Sans 3(라틴) + Noto Sans KR(한글) — 같은 Source 계열의 휴머니스트 산세리프로, 공항 사인의 Frutiger 계열 음색을 따른다. 앱에 직접 넣어 오프라인에서도 같다. 숫자는 표 정렬 숫자(tabular-nums)를 기본으로 하고, 개수·마일·연속일은 34px 800 으로 크게, 라벨은 문장형 한국어로 작게. 고정폭(JetBrains Mono)은 전광판·경로·로그 같은 데이터에만.

## Layout

232px 노란 레일 + 본문. 위쪽 64px 고정 띠(결정 띠 + 알림). 본문 여백 28px, 목록 줄 높이 36px(촘촘 30px). 홈은 2열(왼쪽 오늘 목록, 오른쪽 탑승권 패널 + 전광판). 탐색기·메일은 여백 없이 화면을 꽉 채운다(2단 패널, 3단 메일). 820px 아래에서 레일은 64px 아이콘+작은 라벨, 탐색기는 한 패널, 메일은 한 열.

## Elevation & Depth

평면. 깊이는 1px 프레임과 색 반전으로 만든다. 그림자는 화면 위에 뜨는 것(오른쪽 패널, 확인 창, 명령 팔레트, 우클릭 메뉴, 토스트)에만 오프셋+번짐으로. 카드 그림자·유리 효과 없음.

## Shapes

모서리 2px(거의 직각). 여권 스탬프만 둥근 알약 + 받은 스탬프는 -1.5° 기울임(찍힌 도장). 선택 강조는 노란 바탕, 포커스는 2px 실선.

## Components

- **결정 띠** — 항목마다 44px 검은 화살표 칸 + 큰 숫자 + 제목·설명. 바뀌면 위에서 뒤집히며 교체(감속 모션 설정이면 즉시). 오류 항목은 검은 바탕 노란 글자.
- **레일 링크** — 32px 픽토그램 칸 + 이름 + 개수. 활성은 검은 띠.
- **안내판 버튼(SignButton)** — 왼쪽 44px 검은 화살표 칸 + 문장. 화면의 주 동작 하나에만.
- **전광판** — 검은 판, 고정폭, 노란 시각 6ch · 종류 · 내용.
- **탑승권(오늘의 체크인)** — 검은 머리(등급 노랑, 연속일 큰 숫자) · 점선 절취선 · 체크 칸 3개 · 여권 스탬프.
- **표·목록** — 회색 머리, 1px 줄, 선택 행은 sign-soft.
- **확인 창** — 대상 목록을 회색 칸에 보여 주고, 영구 삭제는 문구 입력 후에만 빨간 버튼 활성.

## Do's and Don'ts

- Do: 노랑은 길 안내(레일·결정 띠·완료 표시)에만. 화면당 주 동작은 안내판 버튼 하나.
- Do: 숫자는 크게, 라벨은 작게 — 상자 대신 크기로 위계를 만든다.
- Do: 되돌리기 어려운 동작은 확인 창에 대상 목록을 보여 준다.
- Don't: 보라색 그라데이션, 반짝이(✨) AI 아이콘, 유리 효과, 장식 이모지, 카드 그림자.
- Don't: 글자 위 작은 영문 라벨(eyebrow), 고정폭을 '기술 느낌' 장식으로 쓰기.
- Don't: 외부 서비스(Aside 등)의 로고·브랜드 요소 복제.

## 개정 2026-11-15 — 캐주얼·깔끔

사용자 요청("좀 더 캐주얼하고 깔끔하게")으로 톤을 낮췄다. 안내판 세계관(노랑=지금 할 일)은 유지하되:
- 굵은 검은 테두리 → 옅은 선(`--frame #e3e2dc`)과 둥근 모서리(`--radius 10px`), 카드에 아주 옅은 그림자
- 노란 사이드바 → 흰 바탕, 선택 항목만 노란 알약
- 상자형 탭 → 밑줄 탭, 칩은 둥근 알약, 홈 검은 안내판 → 밝은 카드
- 구현: `app/web/src/styles.css` 끝의 "2026-11-15 개정" 블록(토큰·컴포넌트 덮어쓰기)


## 개정 2026-11-15 — 테마 4종

설정 > 모양에서 고른다. `<html data-style>` 값으로 토큰만 덮어쓰고, 각 테마는 밝게·어둡게를 모두 가진다. 테마를 고르면 어울리는 강조색으로 바뀌고, 강조색은 따로 다시 고를 수 있다. 마지막 선택은 localStorage 에 남겨 다음 실행 때 깜빡임 없이 먼저 입힌다.

| 테마 | data-style | 바탕·면 | 모양 | 글꼴 | 기본 강조색 | 어둡게 |
|---|---|---|---|---|---|---|
| 기본 | basic | 따뜻한 회백 + 흰 카드 | 옅은 선, 모서리 10px | Source Sans 3 + Noto Sans KR | #FFCC00 | 무채색 어둠 |
| 파스텔 | pastel | 크림 #fbf5ee | 테두리 없는 카드, 모서리 18px, 알약 버튼·탭 | 기본 | #FF9E7A | 따뜻한 갈색 어둠 |
| 팝 | pop | 연노랑 #fff8e6 | 2px 검은 테두리, 3px 튀어나온 그림자, 눌리는 버튼 | 제목만 Jua | #5CC8FF | 남색 어둠, 그림자는 강조색 |
| 종이 노트 | paper | 미색 + 32px 줄 노트 | 점선 테두리, 모서리 6px, 형광펜 제목 | Gowun Dodum | #8DBF5A | 칠판 초록 |

- 글꼴은 모두 OFL 무료(@fontsource), 한글은 쓰는 글자만 그때 받는다(unicode-range).
- 금지 목록(보라 그라데이션·반짝이 아이콘·유리 효과)은 테마에서도 그대로 지킨다.
