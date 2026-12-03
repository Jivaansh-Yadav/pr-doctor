/**
 * Test integrity: a change that makes the suite green without making the code better.
 *
 * The whole pack reads one question — did this change remove a check and call it a fix? A deleted
 * test, a skip, a missing assertion, a lowered coverage bar, a compiler told to stop checking. Each
 * of them leaves a repository that passes and covers less, and each of them is a small diff.
 *
 * These rules read a change, not a repository: a scheduled scan would report every test that was
 * skipped years ago, which is history, not a review.
 */

import type { Rule } from "@repo-doctor/core";
import { TST_001 } from "./tests-deleted.js";
import { TST_002 } from "./tests-skipped.js";
import { TST_003 } from "./assertions-removed.js";
import { TST_004 } from "./coverage-lowered.js";
import { TST_005 } from "./config-relaxed.js";

export const TST_RULES: readonly Rule[] = [TST_001, TST_002, TST_003, TST_004, TST_005];

export { TST_001, TST_002, TST_003, TST_004, TST_005 };
