/**
 * Verification: the repository's own commands, run once, reported honestly.
 *
 * The other packs guess from a diff. This one compiles the code. That is why it is the only pack
 * that needs a shell, the only one that is `slow`, and the only one that never runs in a hosted
 * pass: a Worker has no `child_process`, and a rule that cannot run should say so rather than
 * pretend it checked.
 */

import { VER_RULES } from "./steps.js";

export { VER_RULES };
export { verifyReport, redact, firstError, VERIFY_ORDER } from "./verify.js";
export type { VerifyReport, VerifyStep, StepResult } from "./verify.js";
