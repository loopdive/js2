// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#4456 same-named nested function declarations in different scopes", () => {
  itAnswersAsNode([
    [
      "R8 repro: two nested `inner`s are two functions with two bodies",
      `export function test(): number { 
          function P() { function inner() { return 5; } return inner; }
          function Q() { function inner() { return 7; } return inner; }
          var p = P(), q = Q();
          return (p() === 5 ? 100 : 0) + (q() === 7 ? 20 : 0) + (p === q ? 0 : 3);
         }`,
      { test: [] },
    ],
    [
      "the wrong body ran even with NO closure value in play (direct call)",
      `export function test(): number { 
          function P() { function inner() { return 5; } return inner(); }
          function Q() { function inner() { return 7; } return inner(); }
          return (P() === 5 ? 10 : 0) + (Q() === 7 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "capturing declarations, bodies differing by more than the capture",
      `export function test(): number { 
          function P() { var a = 1; function inner() { return a * 10; } return inner; }
          function Q() { var a = 2; function inner() { return a + 10; } return inner; }
          var p = P(), q = Q();
          return (p() === 10 ? 10 : 0) + (q() === 12 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "mixed capturing / non-capturing, in both declaration orders",
      `export function test(): number { 
          function P() { var a = 5; function inner() { return a; } return inner; }
          function Q() { function inner() { return 7; } return inner; }
          return (P()() === 5 ? 10 : 0) + (Q()() === 7 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "mixed capturing / non-capturing, in both declaration orders (2)",
      `export function test(): number { 
          function P() { function inner() { return 5; } return inner; }
          function Q() { var a = 7; function inner() { return a; } return inner; }
          return (P()() === 5 ? 10 : 0) + (Q()() === 7 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "an inner declaration SHADOWS an outer same-named one, and the outer survives it",
      `export function test(): number { 
          function Outer() {
            function inner() { return 5; }
            function Mid() { function inner() { return 7; } return inner(); }
            var m = Mid();
            return (inner() === 5 ? 10 : 0) + (m === 7 ? 2 : 0);
          }
          return Outer();
         }`,
      { test: [] },
    ],
    [
      "three same-named declarations stay three functions",
      `export function test(): number { 
          function P() { function inner() { return 1; } return inner; }
          function Q() { function inner() { return 2; } return inner; }
          function R() { function inner() { return 4; } return inner; }
          var p = P(), q = Q(), r = R();
          var distinct = (p !== q && q !== r && p !== r) ? 100 : 0;
          return distinct + 100 * p() + 10 * q() + r();
         }`,
      { test: [] },
    ],
    [
      "same name, different arity",
      `export function test(): number { 
          function P() { function inner(a) { return a * 3; } return inner; }
          function Q() { function inner(a, b) { return a + b + 100; } return inner; }
          var p = P(), q = Q();
          return (p(2) === 6 ? 10 : 0) + (q(1, 1) === 102 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "each same-named declaration recurses into ITSELF, not into its twin",
      `export function test(): number { 
          function P() { function inner(n) { return n <= 0 ? 0 : n + inner(n - 1); } return inner; }
          function Q() { function inner(n) { return n <= 0 ? 100 : inner(n - 1); } return inner; }
          var p = P(), q = Q();
          return (p(3) === 6 ? 10 : 0) + (q(3) === 100 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "nested at different depths, and inside loop bodies",
      `export function test(): number { 
          function P() { function m() { function inner() { return 5; } return inner(); } return m(); }
          function Q() { function m2() { function inner() { return 7; } return inner(); } return m2(); }
          return (P() === 5 ? 10 : 0) + (Q() === 7 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "nested at different depths, and inside loop bodies (2)",
      `export function test(): number { 
          function P() { var r = 0; for (var i = 0; i < 1; i++) { function inner() { return 5; } r = inner(); } return r; }
          function Q() { var r = 0; for (var i = 0; i < 1; i++) { function inner() { return 7; } r = inner(); } return r; }
          return (P() === 5 ? 10 : 0) + (Q() === 7 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "owners may be top-level functions, arrows or object-literal methods",
      `function A() { function inner() { return 5; } return inner(); }
function B() { function inner() { return 7; } return inner(); }
export function test(): number { return (A() === 5 ? 10 : 0) + (B() === 7 ? 2 : 0); }`,
      { test: [] },
    ],
    [
      "owners may be top-level functions, arrows or object-literal methods (2)",
      `export function test(): number { 
          var A = () => { function inner() { return 5; } return inner(); };
          var B = () => { function inner() { return 7; } return inner(); };
          return (A() === 5 ? 10 : 0) + (B() === 7 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "owners may be top-level functions, arrows or object-literal methods (3)",
      `export function test(): number { 
          var o1 = { m: function () { function inner() { return 5; } return inner; } };
          var o2 = { m: function () { function inner() { return 7; } return inner; } };
          return (o1.m()() === 5 ? 10 : 0) + (o2.m()() === 7 ? 2 : 0);
         }`,
      { test: [] },
    ],
    [
      "differently-named nested declarations",
      `export function test(): number { 
            function P() { function innerA() { return 5; } return innerA(); }
            function Q() { function innerB() { return 7; } return innerB(); }
            return (P() === 5 ? 10 : 0) + (Q() === 7 ? 2 : 0);
           }`,
      { test: [] },
    ],
    [
      "same-named declarations with IDENTICAL bodies",
      `export function test(): number { 
            function P() { function inner() { return 5; } return inner(); }
            function Q() { function inner() { return 5; } return inner(); }
            return (P() === 5 ? 10 : 0) + (Q() === 5 ? 2 : 0);
           }`,
      { test: [] },
    ],
    [
      "same-frame duplicates: two blocks, and if/else (#3419 / Annex B paths)",
      `export function test(): number { 
            function P() {
              var r = 0;
              { function inner() { return 5; } r += (inner() === 5 ? 10 : 0); }
              { function inner() { return 7; } r += (inner() === 7 ? 2 : 0); }
              return r;
            }
            return P();
           }`,
      { test: [] },
    ],
    [
      "same-frame duplicates: two blocks, and if/else (#3419 / Annex B paths) (2)",
      `export function test(): number { 
            function P(f) {
              if (f) { function inner() { return 5; } return inner(); }
              else { function inner() { return 7; } return inner(); }
            }
            return (P(1) === 5 ? 10 : 0) + (P(0) === 7 ? 2 : 0);
           }`,
      { test: [] },
    ],
    [
      "same-named function EXPRESSIONS assigned to vars (a different mechanism)",
      `export function test(): number { 
            function P() { var inner = function () { return 5; }; return inner(); }
            function Q() { var inner = function () { return 7; }; return inner(); }
            return (P() === 5 ? 10 : 0) + (Q() === 7 ? 2 : 0);
           }`,
      { test: [] },
    ],
    [
      "`.name` is still the source name on every same-named declaration",
      `export function test(): number { 
            function P() { function inner() { return 5; } return inner; }
            function Q() { function inner() { return 7; } return inner; }
            return (P().name === "inner" ? 10 : 0) + (Q().name === "inner" ? 2 : 0);
           }`,
      { test: [] },
    ],
    [
      "a nested declaration shadowing a same-named TOP-LEVEL one",
      `function inner() { return 5; }
function B() { function inner() { return 7; } return inner(); }
export function test(): number { return (inner() === 5 ? 10 : 0) + (B() === 7 ? 2 : 0); }`,
      { test: [] },
    ],
    [
      "owners are CLASS methods",
      `class C { m() { function inner() { return 5; } return inner(); } n() { function inner() { return 7; } return inner(); } }
export function test(): number { var c = new C(); return (c.m() === 5 ? 10 : 0) + (c.n() === 7 ? 2 : 0); }`,
      { test: [] },
    ],
  ]);
});

/** `f` is read before the block runs: it is the function that stands beside the block. */
const EVAL_TEXT = 'init = f; %% function f() { return "outer"; }';
const CALLS = {
  "direct eval in a function": "(function () { eval('%%'); }());",
  "direct eval in the script": "eval('%%');",
  "indirect eval": "(0, eval)('%%');",
};
const BLOCKS = {
  "a block": '{ function f() { return "inner"; } }',
  "a switch": 'switch (1) { case 1: function f() { return "inner"; } }',
  "an if": 'if (true) { function f() { return "inner"; } }',
};

describe("#4456 same-named functions in sloppy code", () => {
  const fromEval = Object.entries(CALLS).flatMap(([call, script]) =>
    Object.entries(BLOCKS).map(([block, text]) => [
      `${call}, with ${block}`,
      `var init; ${script.replace("%%", EVAL_TEXT.replace("%%", text))} if (init() !== "outer") throw new Error(init());`,
    ]),
  );
  itCompletesAsNode({
    ...(Object.fromEntries(fromEval) as Record<string, string>),
    "the last block that ran gives the function": `function test() {
  { function f() { return 1; } } { function f() { return 2; } } { function f() { return 3; } }
  return f();
}
if (test() !== 3) throw new Error("" + test());`,
    "functions of eval with the name of the catch clause": `try { throw null; } catch (err) {
  eval('function err() {}'); eval('function* err() {}'); eval('async function err() {}'); eval('async function* err() {}');
}`,
    "a generator of eval with the name of a function": `function err() { return 1; }
eval('async function* err() {}');`,
  });
});
