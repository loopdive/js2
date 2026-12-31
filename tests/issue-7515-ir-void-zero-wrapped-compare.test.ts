// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7515) `void 0` and `undefined` inside a type assertion (`as`, `satisfies`, `!`) are still `undefined`.
import { rowsAgreeWithNode } from "./helpers/rows-in-one-module.js";

const EXPRESSIONS = [
  "(void 0 as any) === (void 0)",
  "(void 0 as any) === (void 0 as any)",
  "(void 0)! === void 0",
  "(undefined as any) === (void 0)!",
  "(void 0 satisfies undefined) === void 0",
  "(void 0 as any) !== (void 0)",
  "(void 0 as any) == (void 0)",
  "(void 0 as any) != (void 0)",
  "(void 0 as any) == undefined",
];

rowsAgreeWithNode(EXPRESSIONS.map((expression) => [expression, `return ${expression};`]));
