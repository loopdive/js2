// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9661 — an eval held by another name and called in a `with` body whose object cannot hold the name is indirect; an
// eval that declares a name before a further Script (`$262.evalScript`) declares it lexically stores it on the global
// object.
import { expect, it } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

/** The harness's host object, as `prepared-inlined-evals.ts` recognizes it. */
const HOST = "var $262 = { evalScript: function (text) { return __js2wasm_global_script_eval(text); } };\n";

it.each([
  [
    "a held eval in a with body",
    "var x = 'g'; function f() { var o = { x: 'w' }; var e = eval; var x = 'l'; with (o) { return e('x'); } }" +
      " if (f() !== 'g') throw 1;",
  ],
  [
    "a held eval in a with body of an object that new Object() made",
    "var x = 'g'; function f() { var o = new Object(); o.x = 'w'; var e = eval; var x = 'l'; with (o) { return e('x'); } }" +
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
  [
    "a local function that shadows a holder of eval, called in a with body",
    "var e = eval; function g() { var e = function (s) { return s + '!'; }; with ({}) { return e('x'); } }" +
      " if (g() !== 'x!') throw 1;",
  ],
  [
    "a function of the with object under a holder's name, which gets the object as this",
    "var e = eval; var o = { e: function (s) { return this === o; } }; with (o) { if (!e('x')) throw 1; }",
  ],
  [
    "a holder of eval that the with body stores another function into",
    "var x = 'g'; var e = eval; function f() { var x = 'l'; with ({ x: 'o' }) { e = function () { return 'z'; };" +
      " return e('x'); } } if (f() !== 'z') throw 1;",
  ],
])(
  "%s",
  async (_label, source) => expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned"),
  60_000,
);

/**
 * An eval before a further Script's `let`, whose arguments run code that names the `let`: the `let` cannot stand among
 * the program's statements, so the program ends at the Script (an abort, a Wasm trap), but it throws no ReferenceError
 * of a TDZ that the Script's `let` does not have yet.
 */
it.each([
  ["a text chosen by a read of the name", "eval(typeof x === 'undefined' ? 'var x;' : 'var x; ');"],
  ["an ignored argument that stores into the name", "eval('var x;', x = 5);"],
])(
  "%s",
  async (_label, evalCall) => {
    const source = `${HOST}${evalCall} $262.evalScript('let x = 1;'); if (x !== 1) throw 1;`;
    const outcome = await runPreparedScript(source, "test.js", TEST262_SCRIPT).catch(() => "aborted");
    expect(outcome).not.toBe("threw");
  },
  60_000,
);
