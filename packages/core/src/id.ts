/**
 * Finding ids. Stable across runs and across whitespace-only edits so that an `/repodoctor ignore`
 * keeps working after a formatter pass.
 */

const encoder = new TextEncoder();

export function normalizeLineText(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** First 16 hex chars of sha256(rule|file|normalizedLineText). */
export async function findingId(rule: string, file: string, lineText: string): Promise<string> {
  const hash = await sha256Hex(`${rule}|${file}|${normalizeLineText(lineText)}`);
  return hash.slice(0, 16);
}

const SAFE_ID = /^[a-f0-9]{16}$/;

/** Ids arrive from PR comments, so validate before using one as a map key. */
export function isFindingId(value: string): boolean {
  return SAFE_ID.test(value.trim().toLowerCase());
}
