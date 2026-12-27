// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9062 — an `await` in the name of a class or object element belongs to what holds the element, and the parse of a
// module keeps no error of the text's first parse, which did not know `await`.
import { describe, expect, it } from "vitest";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";
import { refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

const moduleOptions = () => ({ ...runnerOptions(), scriptGoal: false, inferModuleStrictArguments: true });

describe("#9062 valid awaits", { timeout: 240_000 }, () => {
  it("evaluates an await in the name of a method or accessor", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `var out = "";
        class C { [await "m"]() { return 1; } static async [await "s"]() {} get [await "g"]() { return 2; } [await "f"] = 3; }
        out += [Object.getOwnPropertyNames(C.prototype), C.s.name, new C().m(), new C().g, new C().f].join();
        var o = { [await "k"]() { return 4; }, get [await "h"]() { return 5; } }; out += o.k() + o.h;
        async function make() { class D { [await "d"]() { return 6; } } return { [await "e"]() { return new D().d(); } }; }
        out += (await make()).e();`,
    });
  });

  it("awaits an object literal in several statements", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `export let x = await { function() { return 1; } };
        export const y = await { if() { return 2; } };
        for (await { a() {} }; await { b() {} }; await { c() {} }) { await { d() {} }; break; }
        var out = String([x.function(), y.if()]);`,
    });
  });

  it.each([
    "class C { m() { await 9; } }",
    "class C { [() => await 9]() {} }",
    "class C { [await 9](a = await 1) {} }",
    "class C { static { class D { [await 9]() {} } } }",
    "function f() { class C { async [await 9]() {} } }",
  ])("refuses %s", async (source) => {
    expect(await refusal(`${source}\nexport {};`, moduleOptions())).toContain("await");
  });

  // #8896 gap: this SyntaxError is not reported.
  it.fails("refuses an await in the value of a class field", async () => {
    expect(await refusal("class C { x = await 1; }\nexport {};", moduleOptions())).toContain("await");
  });

  it.each([
    ["export const y = await { f( {} };", "expected"],
    ["export const y = await { f() {} }; 'abc", "Unterminated string literal"],
    ["export const y = await { f() {} }; break;", "'break'"],
  ])("keeps the error of %s after an awaited object literal", async (source, error) => {
    expect(await refusal(`export const x = await { f() {} };\n${source}`, moduleOptions())).toContain(error);
  });
});
