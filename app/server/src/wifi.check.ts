/**
 * 와이파이 분석 자가검사 — netsh·ping 출력 샘플(한국어·영어)로 파서·혼잡도·개선 규칙 단언. 임시 DB 에서만.
 * 실행: BMP_DATA_DIR=<빈 임시 폴더> npx tsx src/wifi.check.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";

const dir = process.env.BMP_DATA_DIR;
if (!dir || /[\/]data[\/]?$/.test(dir)) throw new Error("BMP_DATA_DIR 에 임시 폴더를 주세요(실제 data/ 금지).");
fs.mkdirSync(dir, { recursive: true });

const { parseInterfaces, parseNetworks, parseRadios, parsePing, parseGateway, congestion, advise, decode } = await import("./wifi.js");

// ── 한국어 Windows(2.4GHz · 802.11n)
const KO_IF = `시스템에 1 인터페이스가 있습니다.

    이름                   : Wi-Fi
    설명                   : Intel(R) Wi-Fi 7 BE201 320MHz
    물리적 주소            : 30:00:00:00:00:01
    상태                   : 연결됨
    SSID                   : HomeNet
    AP BSSID               : aa:aa:aa:aa:aa:01
    밴드                   : 2.4GHz
    채널                : 6
    연결된 Akm-cipher : [ akm = 00-0f-ac:02, 암호 = 00-0f-ac:04 ]
    송수신 장치 종류       : 802.11n
    인증                   : WPA2-개인
    수신 속도(Mbps)        : 117
    전송 속도(Mbps)        : 43.3
    신호                   : 42%
    Rssi                   : -71
    프로필                : HomeNet
`;
const KO_NET = `인터페이스 이름: Wi-Fi
현재 4개 네트워크를 볼 수 있습니다.

SSID 1 : Neighbor
    인증          : WPA2-개인
    BSSID 1                 : bb:bb:bb:bb:bb:01
         신호             : 65%
         무선 송수신 장치 유형         : 802.11 ax
         밴드               : 2.4GHz
         채널            : 6
         Bss 로드:
             연결되는 스테이션: 2
             채널 사용률: 33 (12 %)

SSID 2 : Other
    BSSID 1                 : cc:cc:cc:cc:cc:01
         신호             : 40%
         밴드               : 2.4GHz
         채널            : 3

SSID 3 : HomeNet
    BSSID 1                 : aa:aa:aa:aa:aa:01
         신호             : 80%
         무선 송수신 장치 유형         : 802.11ac
         밴드               : 2.4GHz
         채널            : 6
         Bss 로드:
             채널 사용률: 128 (50 %)

SSID 4 : HomeNet_5G
    BSSID 1                 : aa:aa:aa:aa:aa:02
         신호             : 60%
         무선 송수신 장치 유형         : 802.11ac
         밴드               : 5GHz
         채널            : 149
`;
const KO_DRV = `    지원되는 주파수 형식     : 802.11b 802.11g 802.11n 802.11a 802.11ac 802.11 ax 802.11be`;
const KO_PING = `Ping 172.30.1.254 32바이트 데이터 사용:
172.30.1.254의 응답: 바이트=32 시간=3ms TTL=64
172.30.1.254의 응답: 바이트=32 시간=40ms TTL=64
요청 시간이 만료되었습니다.
172.30.1.254의 응답: 바이트=32 시간<1ms TTL=64
`;

const [k] = parseInterfaces(KO_IF);
assert.equal(k.connected, true);
assert.equal(k.ssid, "HomeNet"); assert.equal(k.bssid, "aa:aa:aa:aa:aa:01");
assert.equal(k.band, "2.4GHz"); assert.equal(k.channel, 6); assert.equal(k.radio, "802.11n");
assert.equal(k.rx, 117); assert.equal(k.tx, 43.3); assert.equal(k.signal, 42); assert.equal(k.rssi, -71); assert.equal(k.auth, "WPA2-개인");

const kn = parseNetworks(KO_NET);
assert.equal(kn.length, 4);
assert.deepEqual(kn[0], { ssid: "Neighbor", bssid: "bb:bb:bb:bb:bb:01", signal: 65, radio: "802.11ax", band: "2.4GHz", channel: 6, util: 12 });
assert.equal(kn[2].util, 50);
assert.deepEqual(parseRadios(KO_DRV), ["802.11b", "802.11g", "802.11n", "802.11a", "802.11ac", "802.11ax", "802.11be"]);

const kp = parsePing("gw", KO_PING, 4);
assert.deepEqual(kp, { host: "gw", sent: 4, got: 3, loss: 25, avg: 15, max: 40, jitter: 38 });

const kc = congestion(k, kn)!;
assert.equal(kc.same, 1); assert.equal(kc.near, 1); assert.equal(kc.level, "낮음"); assert.equal(kc.util, 50);
assert.equal(kc.best, 11, "1·6 번은 주변과 겹치므로 11번 추천");
assert.deepEqual(kc.channels, [{ ch: 3, n: 1, mine: false }, { ch: 6, n: 1, mine: true }]);

const kt = advise({ wifi: k, nets: kn, radios: parseRadios(KO_DRV), cong: kc, gw: kp, net: null, dns: 180, speed: { id: 1, at: "", down: 20, up: 10, kind: "wifi", band: "2.4GHz", channel: 6, signal: 42, rx: 117 } });
const titles = kt.map((t) => t.title);
assert.ok(titles.includes("신호가 약합니다"));
assert.ok(titles.includes("5GHz 와이파이로 바꿔 보세요"));
assert.equal(kt.find((t) => t.title.startsWith("5GHz"))!.level, "높음", "같은 이름의 5G 가 보이면 높음");
assert.ok(titles.includes("공유기까지 가는 신호가 중간에 사라집니다"));
assert.ok(titles.includes("응답 시간이 들쭉날쭉합니다"));
assert.ok(titles.includes("와이파이는 빠른데 인터넷이 느립니다"));
assert.ok(titles.includes("주소 찾기(DNS)가 느립니다"));
assert.ok(!titles.some((t) => t.includes("오래된 방식")), "랜카드·공유기가 ac 이상이면 노후 아님(2.4GHz 라 n 으로 붙은 것)");
assert.ok(!titles.includes("주변 와이파이와 채널이 겹칩니다"), "혼잡 낮음이면 채널 방안 없음");
assert.deepEqual(kt.map((t) => t.level), [...kt.map((t) => t.level)].sort((a, b) => ["높음", "보통", "낮음"].indexOf(a) - ["높음", "보통", "낮음"].indexOf(b)), "급한 순 정렬");
for (const t of kt) assert.ok(t.why && t.how, "모든 방안에 왜·어떻게");

// ── 영어 Windows(5GHz · 802.11ax · 혼잡)
const EN_IF = `There is 1 interface on the system:

    Name                   : Wi-Fi
    Description            : Intel(R) Wi-Fi 6 AX201 160MHz
    State                  : connected
    SSID                   : Office
    AP BSSID               : 11:11:11:11:11:11
    Band                   : 5 GHz
    Channel                : 36
    Radio type             : 802.11ax
    Authentication         : WPA3-Personal
    Receive rate (Mbps)    : 1201
    Transmit rate (Mbps)   : 960.5
    Signal                 : 92%
    Rssi                   : -48
`;
const EN_NET = ["A", "B", "C", "D"].map((s, i) => `SSID ${i + 1} : ${s}
    BSSID 1                 : 22:22:22:22:22:0${i}
         Signal             : 70%
         Radio type         : 802.11ac
         Band               : 5 GHz
         Channel            : ${i < 3 ? 36 : 40}
         Bss Load:
             Connected Stations:        3
             Channel Utilization:       40 (15 %)
`).join("\n");
const EN_PING = `Reply from 1.1.1.1: bytes=32 time=12ms TTL=56\nReply from 1.1.1.1: bytes=32 time=14ms TTL=56\nReply from 1.1.1.1: bytes=32 time<1ms TTL=56`;

const [e] = parseInterfaces(EN_IF);
assert.equal(e.connected, true); assert.equal(e.band, "5GHz"); assert.equal(e.channel, 36); assert.equal(e.radio, "802.11ax"); assert.equal(e.rx, 1201); assert.equal(e.tx, 960.5); assert.equal(e.signal, 92);
const en = parseNetworks(EN_NET);
assert.equal(en.length, 4); assert.equal(en[0].band, "5GHz"); assert.equal(en[0].util, 15);
assert.deepEqual(parseRadios("    Radio types supported     : 802.11n 802.11g 802.11b"), ["802.11n", "802.11g", "802.11b"]);
assert.deepEqual(parsePing("1.1.1.1", EN_PING, 3), { host: "1.1.1.1", sent: 3, got: 3, loss: 0, avg: 9, max: 14, jitter: 8 });
const ec = congestion(e, en)!;
assert.equal(ec.same, 3); assert.equal(ec.near, 1); assert.equal(ec.level, "보통"); assert.equal(ec.best, 44);
const et = advise({ wifi: e, nets: en, radios: ["802.11ax"], cong: ec, gw: { host: "g", sent: 10, got: 10, loss: 0, avg: 2, max: 4, jitter: 1 }, net: null, dns: 20, speed: null });
assert.deepEqual(et.map((t) => t.title), ["주변 와이파이와 채널이 겹칩니다"]);
assert.match(et[0].how, /44번/);

// 유선: 와이파이 없음 → 와이파이 규칙 없음, 오래된 랜카드 규칙
assert.equal(parseInterfaces("There is 0 interface on the system:").length, 0);
assert.deepEqual(advise({ wifi: null, nets: [], radios: [], cong: null, gw: null, net: null, dns: null, speed: null }), []);
const old = advise({ wifi: { ...e, band: "2.4GHz", channel: 1, radio: "802.11g" }, nets: [], radios: ["802.11g", "802.11b"], cong: null, gw: null, net: null, dns: null, speed: null });
assert.deepEqual(old.map((t) => t.title), ["랜카드가 오래된 방식입니다"]);

// 게이트웨이·인코딩
assert.equal(parseGateway(`          0.0.0.0          0.0.0.0     172.30.1.254      172.30.1.63     60\n          0.0.0.0          0.0.0.0     10.0.0.1      10.0.0.5     25`), "10.0.0.1");
assert.equal(parseGateway("활성 경로:\n없음"), null);
assert.equal(decode(Buffer.from([0xbd, 0xc3, 0xb0, 0xa3])), "시간", "cp949 바이트도 읽음");
assert.equal(decode(Buffer.from("시간", "utf8")), "시간");

// 와이파이 비밀번호를 읽는 명령이 없어야 한다
assert.ok(!/key\s*=\s*clear/i.test(fs.readFileSync(new URL("./wifi.ts", import.meta.url), "utf8").replace(/\/\/.*|\/\*[\s\S]*?\*\/|`key=clear`/g, "")));

console.log("wifi.check OK");
