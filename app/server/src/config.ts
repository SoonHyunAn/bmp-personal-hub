import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const config = {
  host: process.env.BMP_HOST ?? "127.0.0.1",
  port: Number(process.env.BMP_PORT ?? 4800),
  dataDir: path.resolve(process.env.BMP_DATA_DIR ?? path.join(here, "..", "..", "..", "data")),
  webDist: path.resolve(process.env.BMP_WEB_DIST ?? path.join(here, "..", "..", "web", "dist")),
  /** Docker 안에서 도는지(/api/health 로 알려 준다). */
  inContainer: fs.existsSync("/.dockerenv") || process.env.BMP_IN_CONTAINER === "1",
};

fs.mkdirSync(config.dataDir, { recursive: true });
