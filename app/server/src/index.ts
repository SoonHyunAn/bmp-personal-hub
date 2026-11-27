import fs from "node:fs";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import multipart from "@fastify/multipart";
import { config } from "./config.js";
// 마지막 방어: 놓친 오류 하나로 BMP 서버 전체가 꺼지지 않게 기록만 하고 계속(리뷰 M1)
process.on("uncaughtException", (e) => { console.error("[uncaught]", e); });
process.on("unhandledRejection", (e) => { console.error("[unhandled]", e); });
import { registerRemote, remoteConf, remoteGate } from "./remote.js";
import "./db.js";
import { bus, type BusEvent } from "./events.js";
import { HttpError } from "./fsguard.js";
import { registerMail } from "./mail.js";
import { registerHome, startScheduler } from "./home.js";
import { registerFeeds } from "./feeds.js";
import { registerGoogle } from "./google.js";
import { registerCalSync } from "./calsync.js";
import { registerAssist, startAssistScheduler } from "./assist.js";
import { registerNotes } from "./notes.js";
import { registerPush, startPush } from "./push.js";
import { registerPcGuard } from "./pcguard.js";
import { registerLife } from "./life.js";
import { registerAutoUpload } from "./autoupload.js";
import { registerProfiles } from "./profiles.js";
import { registerAlbumFolders } from "./albumfolders.js";

const app = Fastify({ logger: { level: process.env.BMP_LOG ?? "warn" }, bodyLimit: 20 * 1024 * 1024 });

await app.register(multipart, { limits: { fileSize: 200 * 1024 * 1024, files: 50 } });

app.setErrorHandler((err, _req, reply) => {
  if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, code: err.code });
  const e = err as NodeJS.ErrnoException & { statusCode?: number };
  if (e.code === "ENOENT") return reply.status(404).send({ error: "파일이나 폴더를 찾을 수 없습니다.", code: "ENOENT" });
  if (e.code === "EACCES" || e.code === "EPERM") return reply.status(403).send({ error: "권한이 없거나 다른 프로그램이 사용 중입니다.", code: e.code });
  if (e.code === "EBUSY") return reply.status(409).send({ error: "다른 프로그램이 사용 중인 파일입니다.", code: e.code });
  if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: e.message });
  app.log.error(err);
  return reply.status(500).send({ error: "서버 오류가 났습니다. 잠시 뒤 다시 시도해 주세요." });
});

/**
 * 로컬 API 보호 (REQ-SE-003).
 * - Host 검사: DNS 리바인딩으로 다른 사이트가 이 서버를 자기 주소처럼 부르는 것을 막는다.
 * - 상태를 바꾸는 요청은 X-BMP-Client 헤더를 요구한다. 다른 사이트의 폼·단순 요청은 이 헤더를 붙일 수 없고,
 *   붙이려면 CORS 사전 요청이 필요한데 이 서버는 CORS 를 허용하지 않는다.
 * - Origin 이 있으면 같은 출처여야 한다.
 */
const allowedHosts = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`, ...(process.env.BMP_ALLOWED_HOSTS?.split(",").map((h) => h.trim()) ?? [])]);
app.addHook("onRequest", async (req, reply) => {
  const host = (req.headers.host ?? "").toLowerCase();
  // 외부 접속: 설정한 Tailscale 주소(tailscale serve 가 https 로 받아 이 PC 안에서 넘겨줌)
  const rhost = remoteConf().host;
  const viaTs = !!rhost && host === rhost;
  if (!allowedHosts.has(host) && !viaTs) return reply.status(421).send({ error: "허용하지 않은 주소로 들어온 요청입니다." });
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}` && !(viaTs && origin === `https://${host}`)) return reply.status(403).send({ error: "다른 사이트에서 온 요청은 받지 않습니다." });
  const gate = remoteGate(req);
  if (gate) return reply.status(gate[0]).send({ error: gate[1], code: "REMOTE" });
  if (req.method !== "GET" && req.method !== "HEAD" && req.url.startsWith("/api/") && req.headers["x-bmp-client"] !== "1")
    return reply.status(403).send({ error: "BMP 화면에서 온 요청이 아닙니다." });
});

app.get("/api/health", async () => ({ ok: true, version: "0.1.0", inContainer: config.inContainer }));

// 화면으로 실시간 이벤트 전달(SSE)
app.get("/api/events", (req, reply) => {
  reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const send = (e: BusEvent) => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
  const ping = setInterval(() => reply.raw.write(": ping\n\n"), 25_000);
  bus.on("event", send);
  req.raw.on("close", () => {
    clearInterval(ping);
    bus.off("event", send);
  });
});

registerRemote(app);
registerMail(app);
registerHome(app);
registerFeeds(app);
registerGoogle(app);
registerCalSync(app);
registerAssist(app);
registerPush(app);
registerPcGuard(app);
registerLife(app);
registerAutoUpload(app);
registerProfiles(app);
registerAlbumFolders(app);
registerNotes(app);

if (fs.existsSync(config.webDist)) {
  // wildcard(기본값) 모드: 서버 시작 뒤 다시 빌드된 파일도 내준다. 없는 경로는 아래 SPA 대체로 간다.
  // 미리 압축해 둔 .br/.gz 를 내주고(폰·원격 첫 로딩), 이름에 해시가 붙은 assets 는 오래 캐시, index.html 은 매번 확인
  await app.register(fastifyStatic, {
    root: config.webDist, preCompressed: true, cacheControl: false,
    setHeaders: (res, p) => { res.setHeader("Cache-Control", /[\\/]assets[\\/]/.test(p) ? "public, max-age=31536000, immutable" : "no-cache"); },
  });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api/")) return reply.status(404).send({ error: "없는 API 입니다." });
    return reply.sendFile("index.html");
  });
}

startScheduler();
startAssistScheduler();
startPush();

await app.listen({ host: config.host, port: config.port });
console.log(`BMP server: http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${config.port}  (data: ${config.dataDir})`);
