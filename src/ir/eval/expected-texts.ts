// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The comparisons in front of a call of `eval` or `Function` with a text the source does not settle. */

import { THROWN_SYNTAX_ERROR } from "./guarded-eval-call.js";

/** Each text that runs joins the program, once for every site that expects it. */
const MAX_TEXTS = 64;

export interface ExpectedTexts<T> {
  /** The condition that the value at the call is `text`. */
  readonly is: (text: T) => string;
  /** What runs it; undefined where nothing there means the same. */
  readonly run: (text: T) => string | undefined;
  /** The call throws a SyntaxError for it. */
  readonly isRejected: (text: T) => boolean;
}

/** `value === "a" ? … : value === "b" ? … : `, the start of a conditional expression that ends with any other text. */
export function whereExpected<T>(guesses: readonly T[], { is, run, isRejected }: ExpectedTexts<T>): string {
  const rejected = guesses.filter(isRejected);
  const valid = guesses.filter((text) => !rejected.includes(text)).slice(0, MAX_TEXTS);
  const throws = rejected.length > 0 ? `${rejected.map(is).join(" || ")} ? ${THROWN_SYNTAX_ERROR} : ` : "";
  return throws + valid.map((text) => whereItRuns(is(text), run(text))).join("");
}

const whereItRuns = (condition: string, code: string | undefined): string =>
  code === undefined ? "" : `${condition} ? ${code} : `;
