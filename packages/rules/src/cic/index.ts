/**
 * The CI/CD pack.
 *
 * Rules are listed in id order; the ids are permanent and the list is the registry's input. Each rule
 * owns its fixture directory under `packages/rules/fixtures/<id>/`, and `pnpm rules:docs` projects this
 * list into `docs/Rules.md`.
 */

import type { Rule } from "@repo-doctor/core";
import { unpinnedAction } from "./unpinned-action.js";
import { missingPermissions } from "./missing-permissions.js";
import { writeAllPermissions } from "./write-all-permissions.js";
import { pullRequestTargetHead } from "./pull-request-target-head.js";
import { scriptInjection } from "./script-injection.js";
import { secretsInherit } from "./secrets-inherit.js";
import { selfHostedRunner } from "./self-hosted-runner.js";
import { missingTimeout } from "./missing-timeout.js";
import { persistedCredentials } from "./persisted-credentials.js";
import { artifactSecrets } from "./artifact-secrets.js";
import { curlPipeShell } from "./curl-pipe-shell.js";
import { runnerFromInput } from "./runner-from-input.js";

export const CIC_RULES: readonly Rule[] = [
  unpinnedAction,
  missingPermissions,
  writeAllPermissions,
  pullRequestTargetHead,
  scriptInjection,
  secretsInherit,
  selfHostedRunner,
  missingTimeout,
  persistedCredentials,
  artifactSecrets,
  curlPipeShell,
  runnerFromInput,
];

export {
  unpinnedAction,
  missingPermissions,
  writeAllPermissions,
  pullRequestTargetHead,
  scriptInjection,
  secretsInherit,
  selfHostedRunner,
  missingTimeout,
  persistedCredentials,
  artifactSecrets,
  curlPipeShell,
  runnerFromInput,
};
