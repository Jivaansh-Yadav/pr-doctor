/**
 * Agent safety: the failure modes that only appear when a model writes the change.
 *
 * Not "is there a mistake" — the other packs cover that — but the mistakes that a person is unlikely
 * to make and unlikely to notice: a rule rewritten in a file that looks like documentation, a
 * character nobody can see, a hook turned off so the check would pass, a package that does not
 * exist, code replaced by a comment, a model answer handed to a shell.
 *
 * One rule per file. They share the small helpers in `files.ts` and nothing else.
 */

import type { Rule } from "@repo-doctor/core";
import { AGT_001 } from "./instruction-change.js";
import { AGT_002 } from "./hidden-unicode.js";
import { AGT_003 } from "./checks-disabled.js";
import { AGT_004 } from "./hallucinated-package.js";
import { AGT_005 } from "./suppressed-ci.js";
import { AGT_007 } from "./elision.js";
import { AGT_016 } from "./change-size.js";
import { AGT_022 } from "./model-sink.js";
import { AGT_024 } from "./ignore-audit.js";

export const AGT_RULES: readonly Rule[] = [
  AGT_001,
  AGT_002,
  AGT_003,
  AGT_004,
  AGT_005,
  AGT_007,
  AGT_016,
  AGT_022,
  AGT_024,
];

export { AGT_001, AGT_002, AGT_003, AGT_004, AGT_005, AGT_007, AGT_016, AGT_022, AGT_024 };
