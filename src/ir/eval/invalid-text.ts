// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What stands in place of a call whose text is no program: it throws the realm's SyntaxError. */
import { type EvalRewrite, heldBuiltin } from "./eval-rewrite.js";
import { hidesGlobal } from "./sloppy-function-call.js";

/** Where the call certainly has the text: a literal eval, which the later stages know to throw. */
export const INVALID_TEXT = `(0, eval)("(")`;

/**
 * Where a comparison decides that it has: any number of guesses share this one, and none joins the program. Undefined
 * where the script hides the realm's own constructor.
 */
export const thrownSyntaxError = (rewrite: EvalRewrite): string | undefined =>
  hidesGlobal(rewrite.file, "SyntaxError") ? undefined : throwsSyntaxError(rewrite);

/** The same in a script that has the realm's constructor by its name. */
export const throwsSyntaxError = (rewrite: EvalRewrite): string =>
  `(() => { throw new ${heldBuiltin(rewrite, "SyntaxError")}("Invalid text of dynamic code"); })()`;
