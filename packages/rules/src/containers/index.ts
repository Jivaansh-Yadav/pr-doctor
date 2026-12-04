/**
 * The container pack.
 *
 * Dockerfiles and compose files decide what the image contains and what the container may touch. The
 * rules are listed in id order; each owns `packages/rules/fixtures/<id>/`.
 */

import type { Rule } from "@repo-doctor/core";
import { secretInImage } from "./secret-in-image.js";
import { rootUser } from "./root-user.js";
import { mutableBaseImage } from "./mutable-base-image.js";
import { copyContext } from "./copy-context.js";
import { runPipeShell } from "./run-pipe-shell.js";
import { remoteAdd } from "./remote-add.js";
import { composePrivilege } from "./compose-privilege.js";
import { composeSecret } from "./compose-secret.js";

export const DOC_RULES: readonly Rule[] = [
  secretInImage,
  rootUser,
  mutableBaseImage,
  copyContext,
  runPipeShell,
  remoteAdd,
  composePrivilege,
  composeSecret,
];

export {
  secretInImage,
  rootUser,
  mutableBaseImage,
  copyContext,
  runPipeShell,
  remoteAdd,
  composePrivilege,
  composeSecret,
};
