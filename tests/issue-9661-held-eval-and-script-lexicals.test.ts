// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9661 — an eval held by another name and called in a `with` body is indirect, whatever object holds it; an eval that
// declares a name before a further Script (`$262.evalScript`) declares it lexically stores it on the global object.
import { expect, it } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

/** The harness's host object, as `prepared-inlined-evals.ts` recognizes it. */
const HOST = "var $262 = { evalScript: function (text) { return __js2wasm_global_script_eval(text); } };\n";

it.each([
  [
    "a held eval in a with body",
    "var x = 'g'; function f() { var o = { x: 'o' }; var e = eval; var x = 'l'; with (o) { return e('x'); } }" +
      " if (f() !== 'g') throw 1;",
  ],
  [
    "a held eval that the with object holds",
    "var x = 'g'; function f() { var e = eval; var o = { x: 'o', e: e }; with (o) { return e('x'); } }" +
      " if (f() !== 'g') throw 1;",
  ],
  [
    "a block function before a let of a further Script",
    HOST +
      "eval('if (true) { function f() {} }'); $262.evalScript('let f = 1;');" +
      " if (f !== 1 || typeof this.f !== 'function') throw 1;",
  ],
  [
    "a var and a function before a let and a const of further Scripts",
    HOST +
      "eval('var v;'); eval('function g() { return 2; }'); $262.evalScript('let v = 1;'); $262.evalScript('const g = 3;');" +
      " if (v !== 1 || g !== 3 || this.g() !== 2) throw 1;",
  ],
])(
  "%s",
  async (_label, source) => expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned"),
  60_000,
);
