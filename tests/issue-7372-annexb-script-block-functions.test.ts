// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7372 slice 2a-2 — Annex B block functions of a sloppy script on the Prepared whole-program path (§B.3.2.2,
// §B.3.3): a block binding made when its scope (a Block, a switch's CaseBlock, an `if` clause) is entered, and,
// where no early error forbids it, a script `var` of the same name, `undefined` until the declaration is evaluated,
// then the block binding's current value. Every program is run in node too, with a wrong twin that must throw.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { detectEarlyErrors } from "../src/compiler/early-errors/index.js";
import { ts } from "../src/ts-api.js";
import { analyzeSource } from "../src/checker/index.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { buildIrModuleInitPlan, verifyIrModuleInitPlan } from "../src/ir/modules/module-init-plan.js";
import { buildIrPlanningIdentityContext } from "../src/ir/planning-identity.js";
import { annexBBlockFunctions } from "../src/shared/annexb-block-functions.js";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

/** Node's verdict on the same sloppy script. */
function nodeVerdict(source: string): "returned" | "threw" {
  try {
    runInNewContext(source);
    return "returned";
  } catch {
    return "threw";
  }
}

describe("#7372 2a-2 — Annex B block functions of a script", () => {
  it.each([
    ["uses a default parameter", "{ function f(a = 1) {return a;} }", "f() !== 1 || f(7) !== 7", "f() === 1"],

    [
      "uses the last function at block entry",
      "var r; {r=f(); function f(){return 1} function f(){return 2}}",
      "r!==2 || f()!==2",
      "r!==1",
    ],
    [
      "uses the last function even when its clause is skipped",
      "var r;switch(1){case 1:r=f();function f(){return 1}break;case 2:function f(){return 2}}",
      "r!==2 || f()!==2",
      "f()!==1",
    ],
    [
      "copies the current binding after reassignment",
      "{function f(){return 1} f=7;function f(){return 2}}",
      "f!==7",
      "f===7",
    ],
    [
      "keeps same-name declarations in different blocks separate",
      "var r;{function f(){return 1}function f(){return 2}r=f();}{function f(){return 3}}",
      "r!==2 || f()!==3",
      "r===2",
    ],

    [
      "is undefined before its block",
      "var before = f; { function f() { return 2; } }",
      "before !== undefined",
      "before !== 2",
    ],
    ["is the function after its block", "{ function f() { return 2; } }", "f() !== 2", "f() !== 3"],
    [
      "is callable in its block before its statement",
      "var r; { r = f(); function f() { return 2; } }",
      "r !== 2",
      "r !== undefined",
    ],
    [
      "keeps its block binding apart from the var (block-scoping)",
      "var i, c, v; { function f() { i = f; f = 123; c = f; return 'd'; } } v = f; f();",
      "i() !== 'd' || c !== 123 || v() !== 'd'",
      "c !== 'd'",
    ],
    [
      "in an if clause",
      "if (true) function f() { return 7; } else function g() {}",
      "f() !== 7 || g !== undefined",
      "f() !== 8",
    ],
    [
      // A read of `f` after the switch draws the front end's CaseBlock-leak warning (#1805), which this helper
      // counts; the var write a later clause skips is covered by annexB/language/global-code/switch-*-update.js.
      "in a switch, made at CaseBlock entry before any clause runs",
      "var r; switch (2) { case 1: function f() { return 5; } case 2: r = f(); }",
      "r !== 5",
      "r !== undefined",
    ],
    [
      "in two blocks, the later evaluation wins",
      "{ function f() { return 'a'; } } { function f() { return 'b'; } }",
      "f() !== 'b'",
      "f() !== 'a'",
    ],
    [
      "under a catch parameter of its name, written by identity, not into the parameter",
      "var inner; try { throw null; } catch (f) { { function f() { return 3; } } inner = f; }",
      "inner !== null || f() !== 3",
      "inner === null",
    ],
    [
      "has a fresh identity at each loop entry",
      `var first, second, before;
       for (var i = 0; i < 2; i++) {
         before = f;
         function f() { return 2; }
         if (before !== f) throw 1;
         if (i === 0) first = f; else second = f;
       }`,
      "first === second || f !== second || first() !== 2 || second() !== 2",
      "first !== second",
    ],
    [
      "beside a script let of its name: no var binding",
      "let f = 123; { function f() { return 1; } }",
      "f !== 123",
      "typeof f !== 'function'",
    ],
  ])("a block function %s", async (_, program, holds, fails) => {
    for (const [check, verdict] of [
      [holds, "returned"],
      [fails, "threw"],
    ] as const) {
      const source = `${program} if (${check}) throw 1;`;
      expect(nodeVerdict(source), source).toBe(verdict);
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT), source).toBe(verdict);
    }
  });

  // 2a-3: the script already declares the name. The evaluation writes that declaration's home: a `var`'s dynamic
  // home, or F1b's home of a top-level function, which every call of the name then reads.
  it.each([
    [
      "a var declared after the block (existing-var-update)",
      "{ function f() { return 'fd'; } } var t = typeof f, r = f(); var f = 123;",
      "t !== 'function' || r !== 'fd' || f !== 123",
      "r !== 123",
    ],
    [
      "a var initialized before the block (existing-var-no-init)",
      "var f = 123; var before = f; { function f() {} }",
      "before !== 123 || typeof f !== 'function'",
      "typeof f !== 'number'",
    ],
    [
      "a top-level function, replaced at the block (existing-fn-update)",
      "{ function f() { return 'inner'; } } function f() { return 'outer'; }",
      "f() !== 'inner'",
      "f() !== 'outer'",
    ],
    [
      "a top-level function, called before the block (existing-fn-no-init)",
      "var before = f(); { function f() { return 'inner'; } } function f() { return 'outer'; }",
      "before !== 'outer' || f() !== 'inner'",
      "before !== 'inner'",
    ],
    [
      "a top-level function called from another function and a closure",
      "function g() { return f(); } var a = g(); { function f() { return 'inner'; } } var k = function () { return f(); }; function f() { return 'outer'; }",
      "a !== 'outer' || g() !== 'inner' || k() !== 'inner'",
      "g() !== 'outer'",
    ],
    [
      "a top-level function read as a value before the block",
      "var g; function f() { return 1; } g = f; { function f() { return 2; } }",
      "g() !== 1 || f() !== 2",
      "g() !== 2",
    ],
    [
      "a top-level function and an if-clause declaration",
      "var before = f(); if (true) function f() { return 'inner'; } function f() { return 'outer'; }",
      "before !== 'outer' || f() !== 'inner'",
      "f() !== 'outer'",
    ],
  ])("a block function beside %s", async (_, program, holds, fails) => {
    for (const [check, verdict] of [
      [holds, "returned"],
      [fails, "threw"],
    ] as const) {
      const source = `${program} if (${check}) throw 1;`;
      expect(nodeVerdict(source), source).toBe(verdict);
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT), source).toBe(verdict);
    }
  });

  // (#9018) An annotation is a hint.
  it("shares the name of an annotated script var", async () => {
    const source = "var f: number = 1; { function f() {} } if ((typeof f as string) !== 'function') throw 1;";
    expect(await runPreparedScript(source, "test.ts", TEST262_SCRIPT)).toBe("returned");
  });

  // Review RV7466. B1: inside its block the name is the block binding, also under a local of the name (a catch
  // parameter). B2: a block home's storage key is one no source identifier can spell.
  it.each([
    [
      "is the block binding inside its block under a catch parameter of its name (call)",
      "var i; try { throw 'p'; } catch (f) { { function f() { return 3; } i = f(); } }",
      "i !== 3",
      "i !== 'p'",
    ],
    [
      "is the block binding inside its block under a catch parameter of its name (typeof)",
      "var i; try { throw 'p'; } catch (f) { { function f() {} i = typeof f; } }",
      "i !== 'function'",
      "i !== 'string'",
    ],
    [
      "in an if clause under a catch parameter of its name, reads its block binding inside its body only",
      "var i, j; try { throw 'p'; } catch (f) { if (true) function f() { return typeof f; } i = f; j = typeof f; }",
      "i !== 'p' || j !== 'string'",
      "i === 'p'",
    ],
    [
      "keeps its storage apart from a script var spelled like an internal name",
      "var f$block0 = 'u'; var f$block1 = 'v'; { function g() {} } { function f() { return 1; } } var res = f$block0 + f$block1 + typeof f;",
      "res !== 'uvfunction'",
      "res !== 'uvundefined'",
    ],
  ])("a block function %s", async (_, program, holds, fails) => {
    for (const [check, verdict] of [
      [holds, "returned"],
      [fails, "threw"],
    ] as const) {
      const source = `${program} if (${check}) throw 1;`;
      expect(nodeVerdict(source), source).toBe(verdict);
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT), source).toBe(verdict);
    }
  });

  // Review RV7466 B3: a reference with no checker symbol inside a function that binds the name itself is no reference
  // to the script's binding. (#7554) The function's own Annex B var binding is read: node's "undefined", never the
  // script's function.
  it("does not resolve a nested function's own block function to the script's", async () => {
    const program =
      "{ function f() { return 1; } } function g() { if (false) { function f() { return 2; } } return typeof f; } var res = g();";
    for (const [check, verdict] of [
      ['res !== "undefined"', "returned"],
      ['res !== "function"', "threw"],
    ] as const) {
      const source = `${program} if (${check}) throw 1;`;
      expect(nodeVerdict(source), source).toBe(verdict);
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT), source).toBe(verdict);
    }
  });

  it.each([
    ["absent global", "try { f; } catch (e) { out = e instanceof ReferenceError && typeof f === 'undefined'; }"],
    ["outer binding in another function", "function outer(f) { return f; } out = outer(9) === 9;"],
  ])("resolves %s outside a block whose var copy was cancelled", async (_, read) => {
    const source = `var out = false; { let f = 1; { function f() {} } } ${read}`;
    for (const [check, verdict] of [
      ["!out", "returned"],
      ["out", "threw"],
    ] as const) {
      const checked = `${source} if (${check}) throw 1;`;
      expect(nodeVerdict(checked)).toBe(verdict);
      expect(await runPreparedScript(checked, "test.js", TEST262_SCRIPT)).toBe(verdict);
    }
  });

  it("validates each planned block home against its own source declaration", () => {
    const { sourceFile, checker } = analyzeSource("{ let f = 1; { function f() {} } }", "block-home.js");
    const identityContext = buildIrPlanningIdentityContext(
      buildIrUnitInventory([sourceFile], { entrySource: sourceFile, checker }),
    );
    const plan = buildIrModuleInitPlan({
      sourceFile,
      checker,
      identityContext,
      target: "standalone",
      deferTopLevelInit: true,
      blockFunctions: annexBBlockFunctions(sourceFile),
    });
    expect(plan.bindings).toHaveLength(1);
    expect(plan.bindings[0]).toMatchObject({ declarationKind: "block-function", names: ["f"] });
    const damaged = { ...plan, bindings: [{ ...plan.bindings[0]!, names: ["other"] }] };
    expect(() => verifyIrModuleInitPlan(damaged, sourceFile)).toThrow("block function homes differ from source");
    expect(() => verifyIrModuleInitPlan({ ...plan, bindings: [] }, sourceFile, true)).toThrow(
      "block function homes differ from source",
    );
  });

  // Not modelled in 2a; each refuses by name instead of compiling to a wrong value.
  it.each([
    ["a built-in global's name", "{ function parseInt() {} }", "shadows a built-in global"],
    [
      "its own block binding from a loop body",
      "for (var i = 0; i < 2; i++) { function f() { return f; } }",
      "is in a loop body",
    ],
    [
      "a block binding deferred by a sibling closure in a loop body",
      "var g; for (var i = 0; i < 2; i++) { function f() {} g = function() { return f; }; }",
      "is in a loop body",
    ],
  ])("refuses %s", async (_, source, reason) => {
    expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain(reason);
  });
});

describe("Annex B switch diagnostics", () => {
  it.each([
    ["function f(){}", false],
    ["function* f(){}", true],
    ["async function f(){}", true],
    ["class f {}", true],
    ["let f", true],
  ] as const)("checks the outer binding for %s", (declaration, warn) => {
    const text = `switch(1){ case 1: ${declaration} } f;`;
    const file = ts.createSourceFile("test.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    expect(
      detectEarlyErrors(file, { scriptGoal: true }).some((e) => e.message.includes("switch-case lexical binding")),
    ).toBe(warn);
  });
  it.each([
    '"use strict";{function f(){} function f(){}}',
    '"use strict";switch(1){case 1:function f(){} case 2:function f(){}}',
    "{function* f(){} function f(){}}",
  ])("keeps the early error for %s", (text) => {
    const file = ts.createSourceFile("test.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    expect(
      detectEarlyErrors(file, { scriptGoal: true }).some(
        (e) => e.severity === "error" && /Duplicate identifier|Cannot redeclare block-scoped variable/.test(e.message),
      ),
    ).toBe(true);
  });
});
