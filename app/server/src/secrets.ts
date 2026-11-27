import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

/**
 * 비밀값(메일 비밀번호·API 키) 암호화 저장 (REQ-SE-001).
 * 지금은 데이터 폴더의 키 파일(AES-256-GCM)을 쓴다. 설치형(Electron)으로 감쌀 때
 * OS 보안 저장소(safeStorage)가 이 키를 감싸도록 바꾼다 — 이 파일만 고치면 된다.
 */
const keyFile = path.join(config.dataDir, "secret.key");

function key(): Buffer {
  if (!fs.existsSync(keyFile)) {
    fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });
  }
  return fs.readFileSync(keyFile);
}

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}

export function decrypt(token: string): string {
  const [iv, tag, enc] = token.split(".").map((s) => Buffer.from(s, "base64"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

/** 로그·오류 메시지에 비밀값이 섞여 나가지 않게 가린다. */
export function redact(text: string, ...secrets: (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("****");
  return out;
}
