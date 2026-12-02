/**
 * Reading dependency changes out of a `package.json` patch. The section (`dependencies`,
 * `devDependencies`, `optionalDependencies`) is tracked from hunk context so a rename of the
 * package's own `"name"` field is never mistaken for a dependency.
 */

import type { DiffFile } from "./types.js";

const DEP_SECTIONS = new Set(["dependencies", "devDependencies", "optionalDependencies"]);
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const SECTION_HEADER = /"([A-Za-z]+)"\s*:\s*\{/;
const DEP_LINE = /^\s*"([^"]+)"\s*:\s*"([^"]+)"/;

export interface DepCandidate {
  file: string;
  line: number;
  name: string;
  spec: string;
  section: string;
}

/** Every dependency added by the pull request, with its new-file line number. */
export function collectDependencies(files: readonly DiffFile[]): DepCandidate[] {
  const candidates: DepCandidate[] = [];

  for (const file of files) {
    if (!/(^|\/)package\.json$/.test(file.path)) continue;
    if (!file.patch) continue;

    let newLine = 0;
    let inHunk = false;
    let section: string | null = null;
    let depth = 0;

    for (const rawLine of file.patch.split("\n")) {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

      const header = HUNK.exec(line);
      if (header) {
        newLine = Number(header[1]);
        inHunk = true;
        continue;
      }
      if (!inHunk) continue;

      const marker = line.charAt(0);
      if (marker !== "+" && marker !== " " && marker !== "-") {
        inHunk = false;
        continue;
      }

      const content = line.slice(1);
      const currentLine = newLine;
      if (marker !== "-") newLine += 1;

      const sectionMatch = SECTION_HEADER.exec(content);
      if (sectionMatch?.[1] && DEP_SECTIONS.has(sectionMatch[1])) {
        section = sectionMatch[1];
        depth = 0;
        continue;
      }
      if (!section) continue;

      for (const char of content) {
        if (char === "{") depth += 1;
        else if (char === "}") depth -= 1;
      }
      if (depth < 0) {
        section = null;
        depth = 0;
        continue;
      }

      if (marker !== "+") continue;
      const dep = DEP_LINE.exec(content);
      if (!dep?.[1] || !dep[2]) continue;
      candidates.push({
        file: file.path,
        line: currentLine,
        name: dep[1],
        spec: dep[2],
        section,
      });
    }
  }

  return candidates;
}

export interface VersionResolution {
  version: string;
  /** True when the version comes from a lockfile or was already exact in package.json. */
  exact: boolean;
}

/** `^4.17.20` -> 4.17.20 (approximate); `4.17.20` -> exact; ranges we cannot pin -> null. */
export function exactVersionFromSpec(spec: string): VersionResolution | null {
  const trimmed = spec.trim();
  if (!trimmed) return null;
  if (/^(workspace|file|link|portal|patch|git|github|https?|npm):/i.test(trimmed)) return null;
  if (/[|<>*]/.test(trimmed)) return null;
  const match = /^([\^~]?)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(trimmed);
  if (!match?.[2]) return null;
  return { version: match[2], exact: match[1] === "" };
}

function escape(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fromPackageLock(name: string, file: DiffFile): string | null {
  const entry = new RegExp(`"node_modules/${escape(name)}"\\s*:\\s*\\{`);
  for (let i = 0; i < file.additions.length; i += 1) {
    const line = file.additions[i];
    if (!line || !entry.test(line.text)) continue;
    for (let j = i; j < Math.min(i + 12, file.additions.length); j += 1) {
      const version = /"version"\s*:\s*"([^"]+)"/.exec(file.additions[j]?.text ?? "");
      if (version?.[1]) return version[1];
    }
  }
  return null;
}

function fromPnpmLock(name: string, file: DiffFile): string | null {
  const entry = new RegExp(`^\\s{2,}(?:'|")?${escape(name)}@([^:'"\\s(]+)`);
  for (const line of file.additions) {
    const match = entry.exec(line.text);
    if (match?.[1]) return match[1];
  }
  return null;
}

function fromYarnLock(name: string, file: DiffFile): string | null {
  const entry = new RegExp(`^(?:'|")?${escape(name)}@[^:'"]*(?:'|")?:`);
  for (let i = 0; i < file.additions.length; i += 1) {
    if (!entry.test(file.additions[i]?.text ?? "")) continue;
    for (let j = i + 1; j < Math.min(i + 6, file.additions.length); j += 1) {
      const version = /^\s+version\s+"?([^"\s]+)"?/.exec(file.additions[j]?.text ?? "");
      if (version?.[1]) return version[1];
    }
  }
  return null;
}

const LOCKFILE_READERS: Array<{ pattern: RegExp; read: (name: string, file: DiffFile) => string | null }> = [
  { pattern: /(^|\/)package-lock\.json$/, read: fromPackageLock },
  { pattern: /(^|\/)pnpm-lock\.yaml$/, read: fromPnpmLock },
  { pattern: /(^|\/)yarn\.lock$/, read: fromYarnLock },
];

/** Prefer an exact lockfile version; fall back to the (possibly approximate) declared range. */
export function resolveVersion(candidate: DepCandidate, files: readonly DiffFile[]): VersionResolution | null {
  for (const reader of LOCKFILE_READERS) {
    const lock = files.find((file) => reader.pattern.test(file.path));
    if (!lock) continue;
    const version = reader.read(candidate.name, lock);
    if (version) return { version, exact: true };
  }
  return exactVersionFromSpec(candidate.spec);
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function compareVersions(a: string, b: string): number {
  const left = SEMVER.exec(a);
  const right = SEMVER.exec(b);
  if (!left || !right) return 0;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(left[i]) - Number(right[i]);
    if (diff !== 0) return diff;
  }
  if (left[4] && !right[4]) return -1;
  if (!left[4] && right[4]) return 1;
  return 0;
}

/** Lowest `fixedIn` across a set of vulnerabilities, ignoring prerelease-only fixes. */
export function lowestFixedVersion(vulns: ReadonlyArray<{ fixedIn?: string }>): string | undefined {
  const versions = vulns
    .map((vuln) => vuln.fixedIn)
    .filter((value): value is string => typeof value === "string" && SEMVER.test(value));
  if (versions.length === 0) return undefined;
  return versions.sort(compareVersions)[0];
}
