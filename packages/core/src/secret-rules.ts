/**
 * The secret rule table. Ordered most-specific first: the first rule that matches an added line
 * wins, so a Stripe key is reported as a Stripe key rather than as "high entropy string".
 */

import type { Severity } from "./types.js";
import { shannonEntropy, looksLikePlaceholder } from "./entropy.js";
import { JWT_SOURCE, jwtRole } from "./jwt.js";

export interface SecretRule {
  /** Stable rule id, also used in `[REDACTED:<rule>]` markers. */
  id: string;
  title: string;
  severity: Severity;
  /** Must carry the `g` and `d` flags so we can locate the value precisely. */
  re: RegExp;
  /** Capture group holding the secret itself (defaults to the whole match). */
  valueGroup?: number;
  /** Extra predicate on the captured value, e.g. ignore public Supabase anon keys. */
  accept?: (value: string) => boolean;
  /** Explanation tail; the analyzer adds the masked preview. */
  hint: string;
}

const JWT_ASSIGNMENT = new RegExp(
  `(?:secret|token|api[_-]?key|password|passwd|pwd|credential|auth)[A-Za-z0-9_]*["']?\\s*[:=]\\s*["'\`](${JWT_SOURCE})["'\`]`,
  "gdi",
);

export const SECRET_RULES: readonly SecretRule[] = [
  {
    id: "secrets/aws-access-key",
    title: "AWS access key id committed",
    severity: "critical",
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gd,
    hint: "Deactivate the key in IAM, then load it from a secret manager or CI secret.",
  },
  {
    id: "secrets/github-token",
    title: "GitHub token committed",
    severity: "critical",
    re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/gd,
    hint: "Revoke the token in GitHub settings; tokens in git history stay valid until revoked.",
  },
  {
    id: "secrets/private-key",
    title: "Private key committed",
    severity: "critical",
    re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/gd,
    hint: "Rotate the key pair and keep the private half outside the repository.",
  },
  {
    id: "secrets/slack-token",
    title: "Slack token committed",
    severity: "critical",
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gd,
    hint: "Revoke the token in the Slack app configuration.",
  },
  {
    id: "secrets/stripe-live-key",
    title: "Stripe live secret key committed",
    severity: "critical",
    re: /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/gd,
    hint: "Roll the key in the Stripe dashboard immediately; live keys can move money.",
  },
  {
    id: "secrets/google-api-key",
    title: "Google API key committed",
    severity: "critical",
    re: /\bAIza[0-9A-Za-z_-]{35}\b/gd,
    hint: "Restrict or rotate the key in the Google Cloud console.",
  },
  {
    id: "secrets/supabase-secret-key",
    title: "Supabase secret key committed",
    severity: "critical",
    re: /\bsb_secret_[A-Za-z0-9_-]{20,}\b/gd,
    hint: "Rotate the key in Supabase; secret keys bypass Row Level Security.",
  },
  {
    id: "secrets/supabase-service-role",
    title: "Supabase service-role JWT committed",
    severity: "critical",
    re: new RegExp(`(${JWT_SOURCE})`, "gd"),
    valueGroup: 1,
    accept: (value) => jwtRole(value) === "service_role",
    hint: "This key bypasses Row Level Security. Rotate the JWT secret in Supabase and keep the key server-side.",
  },
  {
    id: "secrets/db-url-with-password",
    title: "Database URL with an inline password",
    severity: "high",
    re: /\b(?:postgres|postgresql|mysql|mongodb|mongodb\+srv|redis|rediss):\/\/[^\s:@/"']+:[^\s@/"']+@[^\s/"'`]+/gd,
    hint: "Move the password into a secret and use a connection string assembled at runtime.",
  },
  {
    id: "secrets/jwt-in-secret-variable",
    title: "JWT assigned to a secret-named variable",
    severity: "high",
    re: JWT_ASSIGNMENT,
    valueGroup: 1,
    // Public anon keys are meant to be shipped to browsers; service-role keys have their own rule.
    accept: (value) => jwtRole(value) !== "anon",
    hint: "Treat tokens as secrets and read them from the environment.",
  },
];

/** Identifier-assigned string literal, used by the entropy rule. */
const ASSIGNMENT = /([A-Za-z_$][\w$]*)\s*[:=]\s*["'`]([^"'`\n]{20,})["'`]/g;
const SENSITIVE_NAME = /(secret|token|api[_-]?key|passw(or)?d|credential|private[_-]?key)/i;

export interface EntropyMatch {
  value: string;
  start: number;
  end: number;
  identifier: string;
  entropy: number;
  rule: SecretRule;
}

export const ENTROPY_RULE: SecretRule = {
  id: "secrets/high-entropy",
  title: "High-entropy string assigned to a sensitive name",
  severity: "high",
  re: /a^/gd, // never used directly; the scan below is contextual
  hint: "This looks like a credential. Load it from the environment instead of committing it.",
};

/** Find high-entropy literals assigned to names like `apiKey`, `password` or `clientSecret`. */
export function findEntropyMatch(line: string): EntropyMatch | null {
  for (const match of line.matchAll(ASSIGNMENT)) {
    const identifier = match[1];
    const value = match[2];
    if (!identifier || !value) continue;
    if (!SENSITIVE_NAME.test(identifier)) continue;
    if (looksLikePlaceholder(value)) continue;
    const entropy = shannonEntropy(value);
    if (entropy <= 4.0) continue;
    const start = (match.index ?? 0) + match[0].lastIndexOf(value);
    return { value, start, end: start + value.length, identifier, entropy, rule: ENTROPY_RULE };
  }
  return null;
}
