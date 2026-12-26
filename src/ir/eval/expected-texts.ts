// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The comparisons in front of a call of `eval` or `Function` with a text the source does not settle. */

import { usesTypeScriptSyntax } from "../../shared/typescript-syntax.js";
import { ts } from "../../ts-api.js";

/** Each text that runs joins the program, once for every site that expects it. Test262's list of intrinsics has 84. */
const MAX_TEXTS = 128;

export interface ExpectedTexts<T> {
  /** The condition that the value at the call is `text`. */
  readonly is: (text: T) => string;
  /** What runs it; undefined where nothing there means the same. */
  readonly run: (text: T) => string | undefined;
  /** The call throws a SyntaxError for it. */
  readonly isRejected: (text: T) => boolean;
  /** What throws that error; undefined where the program has no way to. */
  readonly throws: () => string | undefined;
}

/** `value === "a" ? … : value === "b" ? … : `, the start of a conditional expression that ends with any other text. */
export function whereExpected<T>(guesses: readonly T[], { is, run, isRejected, throws }: ExpectedTexts<T>): string {
  const distinct = [...new Map(guesses.map((text) => [is(text), text])).entries()];
  const rejected = distinct.filter(([, text]) => isRejected(text));
  const valid = distinct.filter((guess) => !rejected.includes(guess)).slice(0, MAX_TEXTS);
  const thrown = rejected.length > 0 ? throws() : undefined;
  return [
    whereItRuns(rejected.map(([condition]) => condition).join(" || "), thrown),
    ...valid.map(([condition, text]) => whereItRuns(condition, run(text))),
  ].join("");
}

/** A program with the guess `text` compiles: one with TypeScript's own syntax would not, even where no call has the text. */
export const fitsProgram = (text: string): boolean =>
  !usesTypeScriptSyntax(ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));

const whereItRuns = (condition: string, code: string | undefined): string =>
  code === undefined ? "" : `${condition} ? ${code} : `;
