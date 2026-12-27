// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

/** Runs `run` and throws unless it throws an error made by `kind`. */
const PRELUDE = `function throwsA(kind, run) {
  var caught = null;
  try { run(); } catch (e) { caught = e; }
  if (caught === null) throw new Error("nothing thrown");
  if (caught.constructor !== kind) throw new Error("wrong constructor");
}
`;
/** The same for one statement of the script itself, where `eval` declares global names. */
const throwsHere = (kind: string, statement: string) =>
  `var caught = null;
try { ${statement} } catch (e) { caught = e; }
if (caught === null) throw new Error("nothing thrown");
if (caught.constructor !== ${kind}) throw new Error("wrong constructor");`;

/** Runs each of `scripts` in Node, and compiled with an engine for `eval` beside it. */
function itCompletesWithEval(scripts: Readonly<Record<string, string>>, test: typeof it | typeof it.fails = it): void {
  test.each(Object.entries(scripts))("%s", async (_title, source) => {
    runInNewContext(PRELUDE + source, {});
    expect(await runPrepared(PRELUDE + source, runnerOptions())).toBe("returned");
  });
}

describe("#2929 a var of a global eval that meets a lexical name of the script", () => {
  itCompletesWithEval({
    "indirect eval": `let x; ${throwsHere("SyntaxError", "(0, eval)('var x;');")}`,
    "a text made at run time": `let x; var s = 'var x;'; ${throwsHere("SyntaxError", "eval(s);")}`,
    "the name of a catch clause": `try { throw 1; } catch (e) { eval('var e;'); }`,
    "a function has its own vars": `let x; function h() { eval('var x;'); return 1; } if (h() !== 1) throw new Error("h");`,
    "another name": `let x; eval('var y = 2;'); if (y !== 2) throw new Error("y");`,
    "strict code keeps its vars": `let x; eval('"use strict"; var x = 1;'); if (x !== undefined) throw new Error("x");`,
    "indirect eval does not see the names of the caller": `function g() { let w; (0, eval)('var w = 3;'); return 1; }
g(); if (w !== 3) throw new Error("w");`,
    "a var stays": `eval('var kept = 11;'); if (kept !== 11) throw new Error("kept");`,
  });
});

describe("#2929 lexical names of an eval end with it", () => {
  itCompletesWithEval({
    let: `var r = eval('let a = 1; a'); if (r !== 1 || typeof a !== "undefined") throw new Error(typeof a);`,
    const: `eval('const c = 7;'); if (typeof c !== "undefined") throw new Error(typeof c);`,
    "a name of the caller is hidden, then seen again": `let o = 23; eval('let o;'); if (o !== 23) throw new Error("o");`,
    "a read afterwards": `eval('let q = 3;'); throwsA(ReferenceError, function () { q; });`,
    "in a function": `function f() { eval('let z = 5;'); return typeof z; } if (f() !== "undefined") throw new Error(f());`,
    "indirect eval": `(0, eval)('let ind = 9;'); if (typeof ind !== "undefined") throw new Error(typeof ind);`,
    "a function made later": `eval('let q3 = 3;'); var f = function () { q3; }; throwsA(ReferenceError, f);`,
    "a function made later sees the caller's name": `let keep = 23; eval('let keep;');
var read = function () { return keep; }; if (read() !== 23) throw new Error("keep");`,
    "a function made in the eval keeps them": `eval('let cv = 7; function g() { return cv; }'); if (g() !== 7) throw new Error("g");`,
  });
});

describe("#2929 other errors of an eval", () => {
  itCompletesWithEval({
    "typeof before a let": `throwsA(ReferenceError, function () { eval('typeof x; let x;'); });`,
    "typeof before a const": `throwsA(ReferenceError, function () { eval('typeof x; const x = 1;'); });`,
    "typeof before a let of a block": `throwsA(ReferenceError, function () { eval('{ typeof y; let y; }'); });`,
    "typeof after a let": `if (eval('let z = 1; typeof z;') !== "number") throw new Error("z");`,
    "typeof of an unknown name": `if (eval('typeof nope; ') !== "undefined") throw new Error("nope");`,
  });
});

describe("#2929 a direct eval that declares a lexical name again", () => {
  itCompletesWithEval({
    "direct eval": `let x; ${throwsHere("SyntaxError", "eval('var x;');")}`,
    "a function": `let fx; ${throwsHere("SyntaxError", "eval('function fx(){}');")}`,
    "in a block": `let bx; ${throwsHere("SyntaxError", "{ eval('var bx;'); }")}`,
    "a var that meets a let of the calling function": `function f() { let y; return eval('var y;'); } throwsA(SyntaxError, f);`,
  });

  // #8896 gap: refused ("eval statement has no eval provider").
  itCompletesWithEval(
    {
      "a function in a block is no var then": `let x; eval('{ function x(){} }'); if (x !== undefined) throw new Error("x");`,
    },
    it.fails,
  );
});
