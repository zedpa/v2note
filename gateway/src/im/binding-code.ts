/**
 * 绑定码工具函数
 * spec: im-gateway.md 场景 1.1
 *
 * 生成 8 位大写字母数字绑定码
 */

import crypto from "node:crypto";

const CODE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const CODE_LENGTH = 8;

/** 生成 8 位随机绑定码 */
export function generateBindingCode(): string {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  }
  return code;
}

/** 验证绑定码格式（8 位大写字母数字） */
export function isValidBindingCode(code: string): boolean {
  return /^[A-Z0-9]{8}$/.test(code);
}
