// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#1712 then-branch module-global reads survive a late string-import shift from the else branch", () => {
  itAnswersAsNode([
    [
      "module-global bitwise-or in the then branch still validates and computes after an else-branch null-throw string registers late",
      `var FLAG_A = 1, FLAG_B = 2, FLAG_C = 4;

export function pick(x: number, obj: any): number {
  if (x > 0) {
    return FLAG_A | FLAG_C;
  } else {
    // Property access on \`any\` emits a null-throw TypeError message
    // string unique to this property name — first registered HERE,
    // inside the else branch, triggering the late global-index shift
    // while thenInstrs is detached.
    return obj.uniquePropNameZq77 + 0;
  }
}`,
      { pick: [1, null] },
    ],
  ]);
});
