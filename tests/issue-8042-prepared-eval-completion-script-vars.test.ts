// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #8042 on the Prepared path. A literal eval whose value is read, direct or `(0, eval)`: a text whose statements are
// all expression statements completes with the last one's value; a text that holds no expression statement outside
// a nested function completes with undefined. A global eval's `var` (or Annex B block function) that names a script
// var shares the script var's global property.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import {
  preparedScriptOptions,
  preparedScriptRefusal,
  runPreparedScript,
  TEST262_SCRIPT,
} from "./helpers/prepared-script-run.js";

const agrees = async (source: string) => {
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
};

const undefinedTexts = [
  "",
  ";",
  "{}",
  "do ; while (false)",
  "for (false; false; false);",
  "if (false) ;",
  "switch (1) {}",
  "while (false);",
  "do ; while (function () { 1; } === 0)",
  "if (false) {} else {}",
  "try {} finally {}",
];

describe("#8042 literal eval completion values", () => {
  it.each(
    (["eval", "(0, eval)"] as const).flatMap((callee) => [
      ...undefinedTexts.map((text): [string, string] => [
        `${callee}(${JSON.stringify(text)}) is undefined`,
        `if (${callee}(${JSON.stringify(text)}) !== undefined) throw 1;`,
      ]),
      [`${callee}: a final expression's value`, `if (${callee}("1; 'a' + 2") !== "a2") throw 1;`],
      [
        `${callee}: a throwing text in a value position`,
        `var c; try { c = "" + ${callee}("throw 3;"); } catch (e) { c = e; } if (c !== 3) throw 1;`,
      ],
      [
        `${callee}: an if whose arm is never run, inside a block`,
        `{ if (${callee}("if (false) ;") !== undefined) throw 1; }`,
      ],
    ]),
  )("runs %s as node does", (_label, source) => agrees(source), 30000);

  it.each([
    ["a discarded indirect eval", 'var n = 0; (0, eval)("if (typeof n !== \\"number\\") throw 1;");'],
    ["an indirect eval from strict code", '"use strict"; if ((0, eval)("1 + 1") !== 2) throw 1;'],
    ["a parenthesized direct eval", 'if ((eval)("1; 2") !== 2) throw 1;'],
    ["a strict direct eval's final expression", '"use strict"; if (eval("1; 2") !== 2) throw 1;'],
  ])("runs %s as node does", (_label, source) => agrees(source), 30000);

  // The directive a strict caller's text inherits is injected into the called script; it is no completion value.
  it.each([...undefinedTexts, "/* c */", "// trailing"])(
    "returns undefined for a strict direct eval(%j)",
    (text) => agrees(`"use strict"; var v = eval(${JSON.stringify(text)}); if (v !== undefined) throw 7;`),
    30000,
  );

  it.each([
    ["a source directive", `"use strict"; if (eval('"use strict";') !== "use strict") throw 1;`],
    [
      "an abrupt completion",
      `"use strict"; var c; try { c = eval("throw 3;"); } catch (e) { c = e; } if (c !== 3) throw 1;`,
    ],
    [
      "a condition evaluated once",
      `"use strict"; var state = { n: 0 }; if (eval("if (state.n++);") !== undefined || state.n !== 1) throw 1;`,
    ],
  ])("preserves %s in strict direct eval", (_label, source) => agrees(source), 30000);

  it("counts the inherited directive and separator in the single-chunk budget", async () => {
    const source = (count: number) =>
      `"use strict"; var v = eval("${";".repeat(count)}"); if (v !== undefined) throw 7;`;
    await agrees(source(14));
    expect(await preparedScriptRefusal(source(15), "test.js", TEST262_SCRIPT)).toBeTruthy();
  }, 30000);

  // A multi-source compile finds sites without the standalone rules: pairing must number them by the same rules.
  it("refuses, without a pairing invariant, a strict entry's direct eval beside an indirect one in a multi-source compile", async () => {
    const result = await compileMultiAfterRpc(
      { "test.js": '"use strict"; eval("1"); (0, eval)("2");' },
      "test.js",
      preparedScriptOptions("test.js", TEST262_SCRIPT),
    );
    expect(requiredPreparedEmission(result)).toBeUndefined();
    expect(result.errors.map(({ message }) => message)).toEqual([
      "ir/from-ast: eval statement has no eval provider in <module-init>",
    ]);
  });

  it("uses the executed arm of an if statement", async () => {
    await agrees('if (eval("if (true) 3;") !== 3) throw 1;');
  });

  it.each([
    ["a real directive before an empty block", `"use strict"; if (eval('"use strict"; {}') !== "use strict") throw 1;`],
    ["an expression statement before a final declaration-only statement", 'if (eval("4; {}") !== 4) throw 1;'],
    ["a text that declares a var", 'if ((0, eval)("var q = 1") !== undefined) throw 1;'],
  ])("refuses %s", async (_label, source) => {
    expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toBeDefined();
  });

  it.each([
    [
      "a block function updating a script var",
      'eval("{ function f() { return 1; } }"); if (f() !== 1) throw 1; var f = 2;',
    ],
    [
      "the script var read before the eval",
      'if (f !== undefined) throw 0; (0, eval)("{ function f() { return 1; } }"); if (f() !== 1) throw 1; var f;',
    ],
    ["an eval var without an initializer", 'var f = 5; eval("var f;"); if (f !== 5) throw 1;'],
    ["an eval var with an initializer", 'var f = 5; eval("var f = 6;"); if (f !== 6 || this.f !== 6) throw 1;'],
    [
      "a function reading the shared binding",
      'var f = 1; function g() { return f; } (0, eval)("var f = 2;"); if (g() !== 2) throw 1; f = 3; if (g() !== 3) throw 2;',
    ],
    [
      "the eval reading the script value first",
      'var f = 1; eval("if (f !== 1) throw 9; var f = 2; if (f !== 2) throw 8;"); if (f !== 2) throw 1;',
    ],
    [
      "two evals sharing one script var",
      'var f = 1; eval("var f = 2;"); eval("{ function f() { return 4; } }"); if (f() !== 4) throw 1;',
    ],
    [
      "the script var staying non-configurable",
      'var f = 5; eval("var f = 6;"); if (Object.getOwnPropertyDescriptor(this, "f").configurable) throw 1;',
    ],
  ])("shares %s as node does", (_label, source) => agrees(source), 30000);

  it.each([
    [
      "an eval function declaration of a script var's name",
      'var f = 5; eval("function f() {}"); if (f === 5) throw 1;',
    ],
    [
      "a script that enumerates the global object",
      'var f; for (var k in this) if (k === "f") f = 0; eval("{ function f() { return 1; } }"); if (f() !== 1) throw 1;',
    ],
  ])("refuses %s", async (_label, source) => {
    expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toMatch("unmodelled binding");
  });
});
