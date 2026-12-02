/**
 * CVSS v3.x base score. OSV returns vectors, not numbers, and the severity buckets in `deps.ts` need
 * a number, so we compute it exactly as the specification describes.
 */

type Metric = Record<string, string>;

function parseVector(vector: string): Metric | null {
  if (!/^CVSS:3\.[01]\//.test(vector)) return null;
  const metrics: Metric = {};
  for (const part of vector.trim().split("/").slice(1)) {
    const [key, value] = part.split(":");
    if (key && value) metrics[key] = value;
  }
  return metrics;
}

const AV: Record<string, number> = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 };
const AC: Record<string, number> = { L: 0.77, H: 0.44 };
const UI: Record<string, number> = { N: 0.85, R: 0.62 };
const CIA: Record<string, number> = { H: 0.56, L: 0.22, N: 0 };

function roundUp(value: number): number {
  // CVSS uses "round up" to one decimal: ceil(x * 10) / 10, with float noise removed.
  const shifted = value * 10;
  const rounded = Math.ceil(Number(shifted.toFixed(4)));
  return rounded / 10;
}

/** Base score for a CVSS v3.0/v3.1 vector, or null for anything else (v4, v2, garbage). */
export function cvssBaseScore(vector: string): number | null {
  const metrics = parseVector(vector);
  if (!metrics) return null;

  const scopeChanged = metrics.S === "C";
  const av = AV[metrics.AV ?? ""];
  const ac = AC[metrics.AC ?? ""];
  const ui = UI[metrics.UI ?? ""];
  const c = CIA[metrics.C ?? ""];
  const i = CIA[metrics.I ?? ""];
  const a = CIA[metrics.A ?? ""];
  const prTable = scopeChanged ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 };
  const pr = prTable[(metrics.PR ?? "") as keyof typeof prTable];

  if ([av, ac, ui, c, i, a, pr].some((value) => value === undefined)) return null;

  const impactBase = 1 - (1 - (c as number)) * (1 - (i as number)) * (1 - (a as number));
  const impact = scopeChanged
    ? 7.52 * (impactBase - 0.029) - 3.25 * Math.pow(impactBase - 0.02, 15)
    : 6.42 * impactBase;
  const exploitability = 8.22 * (av as number) * (ac as number) * (pr as number) * (ui as number);

  if (impact <= 0) return 0;
  const base = scopeChanged
    ? roundUp(Math.min(1.08 * (impact + exploitability), 10))
    : roundUp(Math.min(impact + exploitability, 10));
  return base;
}
