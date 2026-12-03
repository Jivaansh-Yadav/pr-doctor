/** Small helpers shared by the secrets analyzer and the redaction layer. */

/** Shannon entropy in bits per character. */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const char of value) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

const PLACEHOLDER_MARKERS = [
  "your",
  "xxx",
  "example",
  "changeme",
  "change_me",
  "change-me",
  "placeholder",
  "replace",
  "dummy",
  "redacted",
  "sample",
  "fake",
  "todo",
  "fixme",
  "localhost",
  "secret_here",
  // `postgres://user:password@host` is documentation, not a connection string. A password drawn
  // from this short list cannot be a real credential: anyone who types "password" as a password
  // has a different problem, and scanning for it is not this tool's job.
  "password",
  "passwd",
];

/**
 * The credential part of a URL: the password plus the path and query. The host is deliberately
 * excluded, because `db.example.com` is a perfectly ordinary place to point a real database at and
 * must not make the password look like a placeholder.
 */
function credentialPartOf(value: string): string | null {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/\s]*)(\S*)$/i.exec(value);
  if (!match) return null;
  const authority = match[1] ?? "";
  const rest = match[2] ?? "";
  const at = authority.lastIndexOf("@");
  if (at === -1) return "";
  const userinfo = authority.slice(0, at);
  const colon = userinfo.indexOf(":");
  const password = colon === -1 ? "" : userinfo.slice(colon + 1);
  return `${password}${rest}`;
}

/** Values that are obviously not real credentials: docs, env templates, fixtures. */
export function looksLikePlaceholder(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 8) return true;
  if (/^(.)\1+$/.test(trimmed)) return true; // "aaaaaaa"
  if (/^[<{$]/.test(trimmed)) return true; // template syntax
  if (trimmed.includes(" ")) return true;
  const credentialPart = credentialPartOf(trimmed);
  const haystack = (credentialPart ?? trimmed).toLowerCase();
  if (PLACEHOLDER_MARKERS.some((marker) => haystack.includes(marker))) return true;
  const lower = trimmed.toLowerCase();
  if (/^test[_-]/.test(lower)) return true; // test_api_key_..., test-token
  if (/\*{4,}/.test(trimmed)) return true;
  if (/^[./~]/.test(trimmed)) return true; // paths
  return false;
}

/** Never echo a credential: four characters is enough to let a human find it. */
export function maskValue(value: string): string {
  if (value.length <= 8) return "...";
  return `${value.slice(0, 4)}...`;
}

/** `serviceRoleKey` -> `SERVICE_ROLE_KEY` */
export function toEnvName(identifier: string): string {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
}
