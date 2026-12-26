// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The kinds of functions that have a constructor (§20.2.1, §27.3, §27.4, §27.7). */

import { functionSourceText } from "../../shared/contracts/function-source-text.js";
import type { ts } from "../../ts-api.js";
import { hasAsyncModifier } from "../async/promise-delay.js";

/** The keyword of the functions that a constructor makes: `function` for `Function`, `function*` for `GeneratorFunction`. */
export type FunctionKeyword = `${"" | "async "}function${"" | "*"}`;

/** That of the function `node`. */
export const keywordOf = (node: ts.FunctionLikeDeclaration): FunctionKeyword =>
  `${hasAsyncModifier(node) ? "async " : ""}function${node.asteriskToken ? "*" : ""}`;

/** The name of each constructor. */
export const CONSTRUCTOR_NAMES: Readonly<Record<FunctionKeyword, string>> = {
  function: "Function",
  "function*": "GeneratorFunction",
  "async function": "AsyncFunction",
  "async function*": "AsyncGeneratorFunction",
};

const KEYWORDS = new Map(
  Object.entries(CONSTRUCTOR_NAMES).map(([keyword, name]) => [name, keyword as FunctionKeyword]),
);

/** The keyword of the functions that the constructor `name` makes. */
export const keywordOfName = (name: string): FunctionKeyword | undefined => KEYWORDS.get(name);

/** The text that a function made of `texts` answers (§20.2.1.1.1 step 17). */
export const sourceTextOfTexts = (texts: readonly string[], keyword: FunctionKeyword): string =>
  functionSourceText("anonymous", texts.slice(0, -1).join(","), texts.at(-1) ?? "", keyword);
