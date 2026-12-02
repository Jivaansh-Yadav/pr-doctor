#!/usr/bin/env node
// Moves the `v1` tag — the pin the documentation tells consumers to write — onto the newest release.
//
// Why a script and not a workflow: GitHub refuses to let `GITHUB_TOKEN` create or update a ref whose
// old and new commits differ in `.github/workflows/` ("refusing to allow a GitHub App to create or
// update workflow … without `workflows` permission"), and every release crosses a change to this
// repository's workflows eventually. A `release: published` trigger has a second problem: release-please
// publishes the release with `GITHUB_TOKEN`, and events caused by that token start no workflows at all.
// Both were tried and both failed in CI; the move needs a maintainer's token, so it is a step here.
//
// Usage:
//   pnpm tag:major            # v1 → newest release tag
//   pnpm tag:major v0.2.4     # v1 → a specific tag (a repair, or a re-point)
import { execFileSync } from "node:child_process";

const git = (args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const die = (message) => {
  console.error(`tag-major: ${message}`);
  process.exit(1);
};

try {
  git(["rev-parse", "--is-inside-work-tree"]);
} catch {
  die("run this inside the repository");
}

const requested = process.argv[2];

// `v1` itself sorts above `v0.2.5`, hence the two dots: only `vX.Y.Z` tags are candidates.
// Pre-releases are skipped — someone pinning `v1` wants released code.
const releases = git(["tag", "--list", "v[0-9]*.[0-9]*.[0-9]*", "--sort=-v:refname"])
  .split("\n")
  .filter((tag) => tag && !tag.includes("-"));

const tag = requested ?? releases[0];
if (!tag) die("no vX.Y.Z release tag found — fetch tags first (`git fetch --tags`)");
if (!releases.includes(tag) && requested) die(`${tag} is not a vX.Y.Z release tag`);

const target = git(["rev-parse", `${tag}^{commit}`]);

let current = "";
try {
  current = git(["rev-parse", "--verify", "refs/tags/v1^{commit}"]);
} catch {
  // No `v1` yet: the first run creates it.
}

if (current === target) {
  console.log(`v1 already points at ${tag} (${target.slice(0, 7)})`);
  process.exit(0);
}

git(["tag", "--force", "v1", target]);
git(["push", "--force", "origin", "refs/tags/v1"]);

console.log(`v1 moved from ${current ? current.slice(0, 7) : "nothing"} to ${tag} (${target.slice(0, 7)})`);
