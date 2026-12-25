// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The kinds of functions that have a constructor (§20.2.1, §27.3, §27.4, §27.7). */

/** The keyword of the functions that a constructor makes: `function` for `Function`, `function*` for `GeneratorFunction`. */
export type FunctionKeyword = `${"" | "async "}function${"" | "*"}`;

/** The name of each constructor. */
export const CONSTRUCTOR_NAMES: Readonly<Record<FunctionKeyword, string>> = {
  function: "Function",
  "function*": "GeneratorFunction",
  "async function": "AsyncFunction",
  "async function*": "AsyncGeneratorFunction",
};
