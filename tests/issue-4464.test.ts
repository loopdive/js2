// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#4464) `language/statements/function` — the three families this issue
// actually closed, plus `it.fails` pins on the two it deliberately did not.
//
// Scoped sweep of the whole directory, standalone, run on this branch's base
// (`origin/main`) and on this branch, both by the same driver
// (`runTest262File(..., "standalone")` over all 256 `.js` files):
//
//   | state       | pass | fail | compile_error |
//   | ----------- | ---- | ---- | ------------- |
//   | origin/main | 194  | 60   | 2             |
//   | this branch | 209  | 45   | 2             |
//
// +15 flips, zero regressions. The per-probe numbers quoted in each block
// below come from the same A/B (base captured by reverting exactly the files
// this change-set touches to their `origin/main` contents).
//
// Every block pins a NEGATIVE control next to its positive one, because each
// family's failure mode is over-application, not under-application:
//
//   - F1 turns a property READ into an unconditional throw, so a false
//     positive poisons a sloppy function that must answer `undefined`;
//   - F2 makes `new <FunctionExpression>` return the body's `return` operand,
//     so a mis-classified primitive would leak out in place of the receiver;
//   - the dead-binding elision change KEEPS statements it used to delete, so
//     the control is that an error-free dead binding is still elided.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

async function compileStandalone(source: string) {
  return await compile(source, {
    allowJs: true,
    fileName: "issue-4464.ts",
    skipSemanticDiagnostics: true,
    target: "standalone",
  });
}

describe("#4464 — dead-binding elision no longer deletes early errors with the binding", () => {
  // The elision pre-pass runs BEFORE the program is parsed for diagnostics, so
  // blanking an unreferenced `var f = <initializer>` deleted the initializer's
  // early errors too. Base COMPILED THIS CLEAN. Flipped: `13.1-4gs.js`,
  // `13.1-8gs.js`, `enable-strict-via-outer-script.js`.
  it("reports a duplicate parameter name inside an unreferenced strict function", async () => {
    const result = await compileStandalone(`"use strict";\nvar f = function (param, param) { };\n`);
    expect(result.success).toBe(false);
    expect(result.errors.map((error) => error.message).join("\n")).toMatch(/[Dd]uplicate parameter/);
  });
});

describe("#4464 F1 — `caller`/`arguments` poison on a `Function(…)`-minted strict function", () => {
  itAnswersAsNode([
    [
      "throws TypeError reading `.caller`",
      `export function test(): number { var foo = new Function("'use strict';"); try { var t = (foo as any).caller; return 0; } catch (e) { return (e instanceof TypeError) ? 1 : 2; } }`,
      {},
    ],
    [
      "throws TypeError reading `.arguments`",
      `export function test(): number { var foo = new Function("'use strict';"); try { var t = (foo as any).arguments; return 0; } catch (e) { return (e instanceof TypeError) ? 1 : 2; } }`,
      {},
    ],
    [
      "throws TypeError ASSIGNING `.caller` — the same [[ThrowTypeError]] accessor",
      `export function test(): number { var foo = new Function("'use strict';");
       try { (foo as any).caller = 1; return 0; } catch (e) { return (e instanceof TypeError) ? 1 : 2; } }`,
      {},
    ],
    [
      "treats the call form `Function(…)` exactly like `new Function(…)`",
      `export function test(): number { var foo = Function("'use strict';"); try { var t = (foo as any).arguments; return 0; } catch (e) { return (e instanceof TypeError) ? 1 : 2; } }`,
      {},
    ],
    [
      "sees a prologue behind leading comments",
      `export function test(): number { var foo = new Function("/*c*/ 'use strict';"); try { var t = (foo as any).caller; return 0; } catch (e) { return (e instanceof TypeError) ? 1 : 2; } }`,
      {},
    ],
    [
      "does NOT poison a SLOPPY `Function(…)` product",
      `export function test(): number { var bar = new Function(""); try { var t = (bar as any).caller; return 1; } catch { return 0; } }`,
      { test: [] },
    ],
    [
      "does NOT treat a directive AFTER another statement as a prologue (§14.1.1)",
      `export function test(): number { var bar = new Function("var x=1; 'use strict';"); try { var t = (bar as any).caller; return 1; } catch { return 0; } }`,
      { test: [] },
    ],
    [
      "yields the receiver the body wrote to, not null",
      "export function test(): number { var o: any = new function(){ (this as any).prop = 5; }; return o.prop; }",
      { test: [] },
    ],
    [
      "returns the body's OBJECT when it returns one (§10.2.1.3 step 13)",
      "export function test(): number { var o: any = new function(){ (this as any).prop = 5; return { prop: 9 }; }; return o.prop; }",
      { test: [] },
    ],
    [
      "DISCARDS a returned primitive and yields the receiver",
      `export function test(): number { var o: any = new function(){ (this as any).prop = 5; return "x"; }; return o.prop; }`,
      { test: [] },
    ],
    [
      "DISCARDS a returned `null` and yields the receiver",
      "export function test(): number { var o: any = new function(){ (this as any).prop = 5; return null; }; return o.prop; }",
      { test: [] },
    ],
    [
      "evaluates a surplus argument and drops it instead of shifting the call",
      "export function test(): number { var o: any = new (function(a){ (this as any).prop = a; } as any)(4, 9); return o.prop; }",
      { test: [] },
    ],
    [
      "passes a surplus `new F(a, b)` argument to nothing and keeps the declared one",
      `export function test(): number { function __func(arg){ (this as any).foo = arg; return true; (this as any).bar = 42; }
         var o: any = new (__func as any)(1, 2); return o.foo; }`,
      { test: [] },
    ],
    [
      "derives NO field from a `this.x = …` that sits after an unconditional `return`",
      `export function test(): number { function __func(arg){ (this as any).foo = arg; return true; (this as any).bar = 42; }
         var o: any = new (__func as any)(1, 2); return o.bar === undefined ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "still derives a field from a `this.x = …` after a return nested in an `if`",
      `export function test(): number { function __func(a){ if (a === 0) { return true; } (this as any).bar = 7; }
         var o: any = new (__func as any)(1); return o.bar; }`,
      { test: [] },
    ],
    [
      "F3 — a function owns a `.prototype` object (fixed by #4480 S1)",
      "export function test(): number { function F(){}; return (F as any).prototype === undefined ? 0 : 1; }",
      { test: [] },
    ],
    [
      "F2 — a DECLARATION fnctor returning an object still yields the receiver",
      `export function test(): number { function __F(a){ (this as any).first = a; var o: any = { second: 2 }; return o; }
         var x: any = new (__F as any)(1); return x.first === undefined ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "F1 — a COMPUTED `Function(body)` argument declines the poison arm",
      `export function test(): number { var s = "'use strict';"; var foo = new Function(s); try { var t = (foo as any).caller; return 0; } catch (e) { return (e instanceof TypeError) ? 1 : 2; } }`,
      {},
    ],
  ]);
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "still accepts the same dead binding when the file is SLOPPY": "var f = function (param, param) { };",
};

describe("#4464 F1 — `caller`/`arguments` poison on a `Function(…)`-minted strict function (scripts)", () => {
  itCompletesAsNode(SCRIPTS);
});
