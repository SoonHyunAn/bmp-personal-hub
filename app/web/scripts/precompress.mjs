// 빌드 뒤 dist 의 큰 글자 파일을 미리 br·gz 로 압축해 둔다 — 서버(@fastify/static preCompressed)가 그대로 내줌(폰·원격 첫 로딩 단축)
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
const dist = path.resolve(import.meta.dirname, "..", "dist");
const EXT = /\.(js|css|html|svg|wasm|json|mjs|bin)$/; // bin: 운동 3D 몸 메시(body3d)
let n = 0, before = 0, after = 0;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!EXT.test(e.name)) continue;
    const buf = fs.readFileSync(p);
    if (buf.length < 1024) continue;
    const br = zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } });
    fs.writeFileSync(`${p}.br`, br);
    fs.writeFileSync(`${p}.gz`, zlib.gzipSync(buf, { level: 9 }));
    n++; before += buf.length; after += br.length;
  }
};
walk(dist);
console.log(`precompress: ${n}개 ${(before / 1e6).toFixed(1)}MB → br ${(after / 1e6).toFixed(1)}MB`);
