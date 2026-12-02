/**
 * Turns `docs/` into wiki pages.
 *
 * The documentation is authored once, in `docs/`, and rendered twice: as files in the repository and
 * as the GitHub wiki. The only differences are the index page (GitHub calls it `Home`) and link
 * targets, because the wiki resolves `Quick-Start` where the repository needs `Quick-Start.md`.
 *
 *   pnpm wiki                     write the pages to `.wiki/`
 *   pnpm wiki --push              also push them to <repo>.wiki.git (needs a wiki token)
 */

import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const DOCS = "docs";
const OUT = ".wiki";
const PAGES = new Map([["README.md", "Home.md"]]);

async function render() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  const entries = (await readdir(DOCS)).filter((name) => name.endsWith(".md")).sort();
  for (const entry of entries) {
    const target = PAGES.get(entry) ?? entry;
    const text = await readFile(join(DOCS, entry), "utf8");
    const wiki = text.replace(/\]\(([A-Za-z0-9_-]+)\.md(#[^)]*)?\)/g, (_match, page, hash) => {
      const name = page === "README" ? "Home" : page;
      return `](${name}${hash ?? ""})`;
    });
    await writeFile(join(OUT, target), wiki);
  }
  return entries.length;
}

async function push() {
  const remote = process.env.WIKI_REMOTE;
  if (!remote) throw new Error("set WIKI_REMOTE to the wiki git URL before using --push");
  await run("git", ["init", "-q", "-b", "master"], { cwd: OUT });
  await run("git", ["add", "-A"], { cwd: OUT });
  await run("git", ["-c", "user.name=PR Doctor", "-c", "user.email=prdoctor@users.noreply.github.com", "commit", "-q", "-m", "docs: sync the wiki from docs/"], { cwd: OUT });
  await run("git", ["push", "-q", "-f", remote, "master"], { cwd: OUT });
}

const pages = await render();
console.log(`wrote ${pages} pages to ${OUT}/`);
if (process.argv.includes("--push")) {
  await push();
  console.log("pushed to the wiki");
}
