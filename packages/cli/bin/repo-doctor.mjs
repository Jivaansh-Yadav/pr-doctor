#!/usr/bin/env node
/**
 * The published entry point. `npx repo-doctor` runs this file; it reads the bundle next to it and
 * says what to run when a checkout has not been built yet.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bundle = join(here, "..", "dist", "index.cjs");

if (!existsSync(bundle)) {
  process.stderr.write(
    "repo-doctor: dist/index.cjs is missing. Run `pnpm --filter @repo-doctor/cli build` (or `npm run build` in a published install).\n",
  );
  process.exit(3);
}

const module = await import(pathToFileURL(bundle).href);
await module.main(process.argv.slice(2));
