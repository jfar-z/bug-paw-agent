import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** 仅在实例内还没有密文时允许初始化，文件丢失后不得新建替代密钥。 */
function loadForIssue(path: string, hasCiphertext: () => boolean): Buffer {
  try {
    return readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || hasCiphertext()) throw error;
    const key = randomBytes(32);
    writeFileSync(path, key, { flag: "wx", mode: 0o600 });
    return key;
  }
}

/** 以客户端 ID 绑定密文，按 IV、认证标签、密文的顺序存放。 */
export function encryptMcpKey(path: string, id: string, token: string, hasCiphertext: () => boolean): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", loadForIssue(path, hasCiphertext), iv);
  cipher.setAAD(Buffer.from(id));
  const content = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), content]);
}

/** 复制时只读现有加密文件，认证标签校验通过后才返回原值。 */
export function decryptMcpKey(path: string, id: string, encrypted: Uint8Array): string {
  const cipher = createDecipheriv("aes-256-gcm", readFileSync(path), encrypted.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(encrypted.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([cipher.update(encrypted.subarray(IV_BYTES + TAG_BYTES)), cipher.final()]).toString("utf8");
}
