// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9888: `slice` and `...` in a literal keep a proven array, and copy its elements as a block. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { engineAnswerOf, POINT, run } from "./helpers/sealed-programs.js";

const SHOW = `${POINT}
function show(v) { return v === null ? "null" : typeof v === "object" ? "object" : v === 0 && 1 / v < 0 ? "-0" : typeof v + v; }
function all(a) { var s = a.length + ":"; for (var i = 0; i <= a.length; i++) s += show(a[i]) + ","; return s; }
function thrown(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
var p = new P(1, 2);
`;

/** One class for each call of `make`, so that the method has a copy for each. */
const CLASSES = `${SHOW}
function make() {
  function Q(a) { this.a = a; }
  Q.prototype.copy = function () { var a = this.a; if (a) { var c = [...a]; return all(c); } return "none"; };
  Q.prototype.twice = function () { return [...this.a, ...this.a].length; };
  Q.prototype.part = function () { return this.a.slice(1).length; };
  return Q;
}
var A = make(), B = make();
function test() {
  var a = new A([1, 2]), b = new B(null);
  return a.copy() + b.copy() + a.twice() + thrown(function () { return b.twice(); }) + a.part() + thrown(function () { return b.part(); });
}`;

/** The body of `result`, and the texts of exactly the arrays in it that are proven ones. */
type Program = readonly [name: string, body: string, proven: readonly string[]];

const SLICED: readonly Program[] = [
  ["a whole array", "const a = [1.5, -0, NaN]; a.push(4); return all(a.slice());", ["[1.5, -0, NaN]", "a.slice()"]],
  [
    "parts",
    "const a = [1, 2, 3, 4]; a.push(5); return all(a.slice(1, 3)) + all(a.slice(-2)) + all(a.slice(1.9, -1.9)) + all(a.slice(3, 1)) + all(a.slice(NaN, 9)) + all(a.slice(-9, 2)) + all(a.slice(9)) + all(a.slice(0, NaN)) + all(a.slice(-Infinity, Infinity));",
    [
      "[1, 2, 3, 4]",
      "a.slice(1, 3)",
      "a.slice(-2)",
      "a.slice(1.9, -1.9)",
      "a.slice(3, 1)",
      "a.slice(NaN, 9)",
      "a.slice(-9, 2)",
      "a.slice(9)",
      "a.slice(0, NaN)",
      "a.slice(-Infinity, Infinity)",
    ],
  ],
  [
    "one that nothing changes",
    "const a = [1, 2, 3]; const b = a.slice(1); b.push(7); return all(a) + all(b);",
    ["[1, 2, 3]", "a.slice(1)"],
  ],
  [
    "changes on both sides",
    "const a = [1, 2, 3]; a.push(4); const b = a.slice(); a[0] = 9; b[1] = 8; b.push(5); a.pop(); return all(a) + all(b);",
    ["[1, 2, 3]", "a.slice()"],
  ],
  [
    "any values",
    "const a = ['x', null, undefined, p, true]; a.push(1); const b = a.slice(0, 5); b[0] = null; return all(a) + all(b) + (b[3] === p);",
    ["['x', null, undefined, p, true]", "a.slice(0, 5)"],
  ],
  [
    "an element far away",
    "const a = [1, 2]; a[9000000] = 3; const b = a.slice(-1); const c = a.slice(1, 4); return all(b) + all(c) + a.slice().length;",
    ["[1, 2]", "a.slice(-1)", "a.slice(1, 4)", "a.slice()"],
  ],
  [
    "other keys, which stay behind",
    "const a = [1, 2]; a[-1] = 3; a[0.5] = 4; const b = a.slice(); return all(b) + show(b[-1]) + show(b[0.5]);",
    ["[1, 2]", "a.slice()"],
  ],
  [
    "arguments that change the array",
    "const a = [1, 2, 3]; a.push(4); return all(a.slice((a.push(5), 1), a.length));",
    ["[1, 2, 3]", "a.slice((a.push(5), 1), a.length)"],
  ],
  [
    "holes, which `map` passes over",
    "const a = [1]; a.length = 3; const b = a.slice(); let n = 0; b.map(() => n++); return n;",
    [],
  ],
  [
    "holes behind a stored element, which `forEach` passes over",
    "const a = [1]; a[5] = 2; let n = 0; a.slice().slice(1).forEach(() => n++); return n;",
    [],
  ],
  [
    "one that is used in other ways",
    "const a = [3, 1]; a.push(2); return a.slice().sort().join() + all(a);",
    ["[3, 1]"],
  ],
  ["nothing", "const a = p.x > 5 ? [1] : null; return thrown(() => a.slice().length);", ["[1]", "a.slice()"]],
  [
    "one longer than the vector gets",
    "const a = [1, 2]; a[9000000] = 3; const b = a.slice(0, 2); b.push(4); return all(b);",
    ["[1, 2]", "a.slice(0, 2)"],
  ],
  ["an undefined end", "const a = [1, 2]; return all(a.slice(0, undefined));", []],
  [
    "a species",
    "const a = [1]; a.constructor = { [Symbol.species]: function () { this.q = 1; } }; return a.slice().q;",
    [],
  ],
];

const JOINED: readonly Program[] = [
  [
    "a copy",
    "const a = [1.5, 2]; a.push(3); const b = [...a]; a[0] = 9; b.push(4); return all(a) + all(b);",
    ["[1.5, 2]", "[...a]"],
  ],
  [
    "several parts",
    "const a = [1, 2]; const b = [0.5]; b.push(3); return all([0, ...a, 7, ...b, ...b]) + all([...b, , ...a]);",
    ["[1, 2]", "[0.5]", "[0, ...a, 7, ...b, ...b]", "[...b, , ...a]"],
  ],
  [
    "a list that grows by itself",
    "let a = []; for (let i = 0; i < 20; i++) a = [...a, i * 1.5]; return all(a);",
    ["[]", "[...a, i * 1.5]"],
  ],
  [
    "a later element that changes the list",
    "const a = [1, 2]; const b = [...a, a.push(3), ...a]; return all(a) + all(b);",
    ["[1, 2]", "[...a, a.push(3), ...a]"],
  ],
  ["holes, which become undefined", "const a = [1]; a.length = 3; const b = [...a]; return all(b);", ["[1]", "[...a]"]],
  [
    "any values",
    "const a = ['x', null]; const b = [...a, p, undefined]; return all(b) + (b[2] === p);",
    ["['x', null]", "[...a, p, undefined]"],
  ],
  [
    "functions",
    "const a = [(x) => x + 1]; let v = 3; for (const f of [...a, (x) => x * 2]) v = f(v); return v;",
    ["[(x) => x + 1]", "[...a, (x) => x * 2]"],
  ],
  ["null", "const a = p.x > 5 ? [1] : null; return thrown(() => [...a].length);", ["[1]", "[...a]"]],
  [
    "undefined later",
    "const a = p.x > 5 ? [1] : undefined; return thrown(() => [0, ...a].length);",
    ["[1]", "[0, ...a]"],
  ],
  ["a list that is no array", "const a = [1]; return all([...a, ...'xy']);", []],
  ["a literal that is used in other ways", "const a = [2, 1]; return [...a].sort().join();", []],
  ["a pattern", "const a = [1, 2]; let b, c; [b, ...c] = a; return b + c.join();", []],
  [
    "another iterator",
    "const a = [1, 2]; Array.prototype[Symbol.iterator] = function* () { yield 7; }; return [...a].length;",
    [],
  ],
];

describe.each([
  ["slice", SLICED],
  ["...", JOINED],
] as const)("#9888 %s", { timeout: 120_000 }, (_, programs) => {
  it.each(programs)("%s", async (_name, body, proven) => {
    const source = `${SHOW} function test() { return p.who() + (() => { ${body} })(); }`;
    const { makers, wrong } = checkArrays(`${source}\ntest();`);
    expect({ wrong, makers: [...makers].sort() }).toEqual({ wrong: [], makers: [...proven].sort() });
    for (const target of ["standalone", "linear"])
      expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
  });
});

it.each(["standalone", "linear"])("#9888 lists that are only null in one copy of the code, on %s", async (target) => {
  expect((await run(CLASSES, "real", { target })).answer).toBe(engineAnswerOf(CLASSES));
});
