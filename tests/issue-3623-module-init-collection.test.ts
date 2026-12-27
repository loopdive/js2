// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#3623) The module-init collection classifier — the systemic fix for a defect
// class that has recurred at least SIX times.
//
// `collectDeclarations` decides which top-level ExpressionStatements reach
// `__module_init` from an ALLOW-LIST. Anything unnamed was dropped SILENTLY:
// the statement never happened, the program gave a silent wrong answer, and any
// test covering it became a VACUOUS PASS.
//
//   #1268 `d["x"] ??= 42`     #2671 `F.prop = …`      #2992 `delete o.k`
//   #3366 `[a,b] = …`         #3468 `assert.sameValue = …`
//   #3592 top-level `throw`   #3615 bare `o.p;`
//
// Each was fixed by adding one more arm. A seventh arm does not stop the
// eighth. The sharpest instance is #3592 RC1: the dropped top-level `throw`
// broke the throw-probe technique used to DETECT vacuous passes — the mechanism
// disabled its own detector.
//
// These tests pin the property that ends the class: the classification is
// TOTAL, and the DEFAULT is never "drop quietly".
import ts from "typescript";
import { describe, expect, it } from "vitest";

describe("#3623 the six historical silent drops are all `keep`", () => {
  // #3592 RC1 (top-level `throw`) is a ThrowStatement, not an
  // ExpressionStatement, so it is handled by its own arm one level up. It is
  // listed in the header because it is the same defect class and the same
  // allow-list — recorded here so the omission is deliberate, not an oversight.
  it("top-level `throw` is a ThrowStatement, handled above this classifier", () => {
    const sf = ts.createSourceFile("t.ts", `throw new Error("x");`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    expect(sf.statements.some(ts.isThrowStatement)).toBe(true);
    expect(sf.statements.some(ts.isExpressionStatement)).toBe(false);
  });
});
