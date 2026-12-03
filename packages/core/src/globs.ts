/**
 * A deliberately small glob matcher. We only need the subset people actually write in
 * `.repo-doctor.yml`: `**`, `*`, `?` and a leading/trailing slash.
 */

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

export function globToRegExp(glob: string): RegExp {
  let pattern = glob.trim();
  if (!pattern) return /$^/;

  pattern = pattern.replace(/^\.\//, "").replace(/^\//, "");
  if (pattern.endsWith("/")) pattern += "**";

  const hasSlash = pattern.includes("/");
  let out = "";

  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        // "**/" may match zero directories; a bare "**" matches everything.
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else if (char !== undefined) {
      out += escapeRegex(char);
    }
  }

  // A pattern without a slash matches at any depth, like .gitignore.
  const prefix = hasSlash ? "" : "(?:.*/)?";
  return new RegExp(`^${prefix}${out}$`);
}

/** True when `path` matches at least one of the configured patterns. */
export function isIgnored(path: string, patterns: readonly string[]): boolean {
  const normalized = path.replace(/^\.\//, "").replace(/^\/+/, "");
  return patterns.some((pattern) => {
    if (!pattern.trim()) return false;
    return globToRegExp(pattern).test(normalized);
  });
}
