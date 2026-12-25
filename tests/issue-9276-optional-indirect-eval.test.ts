// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9276) `eval?.(…)` and `Function?.(…)` on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { preparedScriptRefusal, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

const ROWS: Record<string, string> = {
  "is an indirect eval, which sees the global scope alone": `
    const a = "global"; function f() { const a = "local"; return eval?.("a"); }
    print([f(), ((a) => eval?.("a"))("parameter"), eval?.("this") === this].join());`,
  "inherits no strictness from its caller": `
    function f() { "use strict"; return eval?.("var made = 3; made"); } print([f(), typeof made].join());`,
  "goes on as a chain, and throws what the text throws": `
    print(eval?.("({ b: { c: 4 } })")?.b.c); print(typeof eval?.());
    try { eval?.("("); } catch (error) { print(error.name); }`,
  "calls another eval, or none": `
    function f(eval) { return eval?.("1 + 1"); } print([f(undefined), f((text) => text)].join());`,
  "a Function text": `
    print([Function?.("a", "return a + 1")(1), Function?.("return this")() === this].join());`,
  "a Function that is gone": `
    globalThis.Function = undefined; print(String(Function?.("return 1")));`,
};

const REFUSED: Record<string, string> = {
  "an eval that may be gone": `var k = "eval", n = 0; globalThis[k] = undefined; n = eval?.(n += 1);`,
  "a class field, whose this is not the text's": `class C { a = eval?.("this") } new C();`,
};

describe("#9276 an optional call of eval or Function", () => {
  for (const [title, source] of Object.entries(ROWS)) it(title, () => printsAsNode(`${source}\nprint("end");`));
  for (const [title, source] of Object.entries(REFUSED))
    it(`is refused for ${title}`, async () =>
      expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain("eval"));
});
