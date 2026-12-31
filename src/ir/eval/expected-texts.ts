// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The comparisons in front of a call of `eval` or `Function` with a text the source does not settle. */

import { usesTypeScriptSyntax } from "../../shared/typescript-syntax.js";
import { ts } from "../../ts-api.js";

interface ExpectedTexts<T> {
  /** The condition that the value at the call is `text`. */
  readonly is: (text: T) => string;
  /** What runs it; undefined where nothing there means the same. */
  readonly run: (text: T) => string | undefined;
  /** The call throws a SyntaxError for it. */
  readonly isRejected: (text: T) => boolean;
  /** What throws that error; undefined where the program has no way to. */
  readonly throws: () => string | undefined;
  /** What orders the texts of a large table, and the condition that the value at the call is before a `key`. */
  readonly keyOf: (text: T) => string;
  readonly isBefore: (key: string) => string;
}

/** Code nests as deep as it has statements that may return, and the passes over it have a stack. */
const MAX_IN_SEQUENCE = 64;

/** `if (value === "a") return …; if (value === "b") return …; `, for {@link bodyWithExpected}. */
export function whereExpected<T>(guesses: readonly T[], expected: ExpectedTexts<T>): string {
  const { is, run, isRejected, throws } = expected;
  const distinct = [...new Map(guesses.map((text) => [is(text), text])).entries()];
  const rejected = distinct.filter(([, text]) => isRejected(text));
  const valid = distinct.filter((guess) => !rejected.includes(guess));
  const thrown = rejected.length > 0 ? throws() : undefined;
  const arms = valid.map(([condition, text]) => ({
    key: expected.keyOf(text),
    code: whereItRuns(condition, run(text)),
  }));
  return whereItRuns(rejected.map(([condition]) => condition).join(" || "), thrown) + inHalves(arms, expected.isBefore);
}

/** The code of `arms` in sequence; of many, in the halves of a search by their keys. */
function inHalves(arms: readonly Arm[], isBefore: (key: string) => string): string {
  const sequence = (some: readonly Arm[]): string => some.map(({ code }) => code).join("");
  if (arms.length <= MAX_IN_SEQUENCE) return sequence(arms);
  const halves = (sorted: readonly Arm[]): string => {
    const { key } = sorted[sorted.length >> 1]!;
    const middle = sorted.findIndex((arm) => arm.key === key);
    if (sorted.length <= MAX_IN_SEQUENCE || middle === 0) return sequence(sorted);
    return `if (${isBefore(key)}) { ${halves(sorted.slice(0, middle))}} else { ${halves(sorted.slice(middle))}} `;
  };
  return halves([...arms].sort((one, other) => (one.key < other.key ? -1 : one.key > other.key ? 1 : 0)));
}

interface Arm {
  readonly key: string;
  readonly code: string;
}

/** The body of an arrow function that starts with the statements of {@link whereExpected}. */
export const bodyWithExpected = (expected: string, otherwise: string): string =>
  expected === "" ? otherwise : `{ ${expected}return ${otherwise}; }`;

/** A program with the guess `text` compiles: one with TypeScript's own syntax would not, even where no call has the text. */
export const fitsProgram = (text: string): boolean =>
  !usesTypeScriptSyntax(ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));

const whereItRuns = (condition: string, code: string | undefined): string =>
  code === undefined ? "" : `if (${condition}) return ${code}; `;
