// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9528: an array pattern reads the elements of a proven array, and the array keeps its form. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { checkArrays } from "./helpers/array-claims.js";
import { checkStructs } from "./helpers/sealed-claims.js";
import { answerAndTextOf, engineAnswerOf, POINT, run } from "./helpers/sealed-programs.js";

const SHOW = `function show(v) { return v === 0 && 1 / v < 0 ? "-0" : typeof v + v; }
function thrown(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }`;

const program = (body: string): string =>
  `${POINT}${SHOW} ${body} function test() { return new P(1, 2).who() + result(); }`;

/**
 * Each gives its answer with `result()`, and exactly the arrays of these texts are proven ones. One that names `Symbol`
 * iterates by the protocol (`iteratesByProtocol`).
 */
const PROGRAMS: readonly [name: string, body: string, proven: readonly string[]][] = [
  [
    "a declaration",
    "function pair(i) { return [i, i + 1]; } function result() { const [a, b] = pair(3); return a * b; }",
    ["[i, i + 1]"],
  ],
  ["a parameter", "function sum([a, b]) { return a + b; } function result() { return sum([1, 2]); }", ["[1, 2]"]],
  [
    "names of the top level",
    "var [a, b] = [1, 'x']; let [c] = [2]; function result() { return a + b + c; }",
    ["[1, 'x']", "[2]"],
  ],
  [
    "elements that are left out",
    "function result() { const [, b, , d] = [1, 2, 3, 4]; return b + d; }",
    ["[1, 2, 3, 4]"],
  ],
  [
    "more names than elements",
    "function result() { const [a, b, c] = [1]; return show(a) + show(b) + show(c); }",
    ["[1]"],
  ],
  ["no element", "function result() { const [a] = []; return show(a); }", ["[]"]],
  ["holes", "function result() { const [a, b, c] = [, -0, ]; return show(a) + show(b) + show(c); }", ["[, -0, ]"]],
  [
    "an array that changes",
    "function result() { var l = [1, 2]; const [a, b] = l; l.push(3); l[0] = 0.5; const [c, d, e, f] = l; l.length = 1; const [g, h] = l; return [a, b, c, d, e, f, g, h].length + show(a) + show(c) + show(e) + show(f) + show(g) + show(h); }",
    ["[1, 2]", "[a, b, c, d, e, f, g, h]"],
  ],
  [
    "names that are stored again",
    "function f([a, b]) { a += b; b = 'x'; return a + b; } function g(l) { let [c] = l; c = 9; return c; } function result() { return f([1, 2]) + g([true]); }",
    ["[1, 2]", "[true]"],
  ],
  [
    "a name in a closure",
    "function f([a]) { var g = function () { return a++; }; g(); return a + g(); } function result() { return f([1]); }",
    ["[1]"],
  ],
  [
    "null and undefined",
    "function f([a]) { return a; } function result() { return [1].length + f([1]) + thrown(function () { return f(null); }) + thrown(function () { return f(); }) + thrown(function () { const [a] = null; return a; }); }",
    ["[1]", "[1]"],
  ],
  [
    "arrays in an array",
    "function result() { const [a, b] = [[1, 2], [3]]; const [c, d] = a; return c + d + b.length + b[0]; }",
    ["[1, 2]", "[3]", "[[1, 2], [3]]"],
  ],
  [
    "a pattern in an object pattern",
    "function f({ p: [a, b], q }) { return a + b + q[0]; } function result() { return f({ p: [1, 2], q: [5] }); }",
    ["[1, 2]", "[5]"],
  ],
  [
    "a parameter that gets null and arrays",
    "function f(l) { try { var [a, b] = l; return show(a) + b; } catch (e) { return e.name; } } function result() { return f([1, 2]) + f(null) + f([0.5]); }",
    ["[0.5]", "[1, 2]"],
  ],
  ["a rest", "function result() { const l = [1, 2, 3], [a, ...r] = l, [z] = [7]; return a + r.length + z; }", ["[7]"]],
  [
    "a default",
    "function result() { const l = [undefined, 2], [a = l.push(5), b = 1] = l, [z] = [7]; return a + b + z; }",
    ["[7]"],
  ],
  [
    "a pattern in it",
    "function result() { const l = [[1], { x: 2 }], [[a], { x }] = l, [z] = [7]; return a + x + z; }",
    ["[7]"],
  ],
  [
    "no name",
    "function result() { const l = [1], [] = l, [,] = l, [z] = [7]; return thrown(function () { const [] = null; }) + z; }",
    ["[7]"],
  ],
  [
    "an object pattern",
    "function result() { const l = [1, 2], { length, 0: a } = l, [z] = [7]; return length + a + z; }",
    ["[7]"],
  ],
  [
    "an array and a text",
    "function f([a, b]) { return a + b; } function result() { return f([1, 2]) + f('xy') + [7][0]; }",
    ["[7]"],
  ],
  [
    "an array and a Map",
    "function f([a]) { return a; } function result() { return f([1]) + f(new Map([['k', 1]]))[0] + [7][0]; }",
    ["[7]"],
  ],
  [
    "a generator, a Set, a number and an object",
    "function f([a]) { return a; } function* g() { yield 4; } function t(v) { return thrown(function () { return f(v); }); } function result() { return t([1]) + t(g()) + t(new Set([5])) + t(6) + t(new P(1, 2)) + [7][0]; }",
    ["[7]"],
  ],
  [
    "keys that are no names",
    "function result() { const o = { 0: [1], a: [3] }, { 0: [a] } = o, { ['a']: [b] } = o; return a + b + [7][0]; }",
    [],
  ],
  [
    "the head of a loop",
    "function result() { var s = 0; for (const [a, b] of [[1, 2]]) s += a * b; return s; }",
    ["[1, 2]", "[[1, 2]]"],
  ],
  [
    "a generator and an async function",
    "function* g([a]) { yield a; } async function h([a]) { return a; } function result() { h([3]); return g([1]).next().value; }",
    ["[1]", "[3]"],
  ],
  [
    "an iterator of the program's own",
    "Array.prototype[Symbol.iterator] = function* () { yield 'own'; }; function result() { const [a] = [1]; return a; }",
    [],
  ],
  [
    "an iterator with another `next`",
    "void Symbol; Object.getPrototypeOf([].values()).next = function () { return { done: false, value: 'own' }; }; function f([a]) { return a; } function result() { return f([1]); }",
    [],
  ],
  [
    "no iterator",
    "delete Array.prototype[Symbol.iterator]; function result() { return thrown(function () { const [a] = [1]; return a; }); }",
    [],
  ],
];

function expectClaims(source: string, proven: readonly string[]): void {
  const { wrong, thrown, makers } = checkArrays(`${source}\ntest();`);
  expect({ wrong, thrown }).toEqual({ wrong: [], thrown: undefined });
  expect([...makers].sort()).toEqual([...proven].sort());
}

describe("#9528 array patterns and proven arrays", { timeout: 120_000 }, () => {
  it("reads the elements without an iteration", async () => {
    const source = program(
      // `last` keeps what is made: `test` is so small without it that its callers take it in (#10696).
      "var last; function pair(i) { return (last = [i, i + 1]); } function sum([a, b]) { return a + b; } function result() { const [a, b] = pair(3); return sum([a, b]); }",
    ).replace("new P(1, 2)", "(last = new P(1, 2))");
    const { answer, text } = await answerAndTextOf(source, "test"); // `result` and `sum` run in its body
    expect(answer).toBe(engineAnswerOf(source));
    expect(text).toContain("array.get");
    expect(text).not.toMatch(/for_of|length_of/);
  });

  it.each(PROGRAMS)("%s", async (_name, body, proven) => {
    const source = program(body);
    expectClaims(source, proven);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  /** What reaches a prototype of arrays or of their iterators through a value that the analysis does not know. */
  const OWN = "function* own() { yield 'own'; } function next() { return { done: false, value: 'own' }; } void Symbol;";
  it.each([
    "Object.getPrototypeOf(JSON.parse('[1]'))[Symbol.iterator] = own;",
    "new Proxy(Array, {}).prototype[Symbol.iterator] = own;",
    "new Proxy(Array.prototype, {})[Symbol.iterator] = own;",
    "Object.defineProperty(new Proxy(Array.prototype, {}), Symbol.iterator, { value: own });",
    "Object.getOwnPropertyDescriptors(Array).prototype.value[Symbol.iterator] = own;",
    "Object.getPrototypeOf(new Uint8Array(1).values()).next = next;",
    "(function () { Object.getPrototypeOf(arguments[Symbol.iterator]()).next = next; })(1);",
    "Object.getPrototypeOf(JSON.parse('[1]').values()).next = next;",
    "new Proxy(Object.getPrototypeOf([].values()), {}).next = next;",
  ])("iterates by the protocol after %s", async (change) => {
    const source = program(`${OWN} ${change} function f([a]) { return a; } function result() { return f([1]); }`);
    expectClaims(source, []);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  // What closes the iterator is missing in compiled code, with and without these facts.
  it.each(["Object.getPrototypeOf([].values())", "Object.prototype"])(
    "knows no array where %s has a `return`",
    (owner) =>
      expectClaims(
        program(`${owner}.return = function () { return {}; }; function result() { const [a] = [1, 2]; return a; }`),
        [],
      ),
  );

  it.each(["standalone", "linear"] as const)("gives the same on %s", async (target) => {
    const source = `class K { constructor(x) { this.x = x; } } const k = new K(2);
      function pair(i) { return [i, "ab"]; } function sum([a, , b]) { return a + b; }
      export function run(n: number): number { let [i, s] = pair(n); const [none] = []; i += k.x; return sum([i, 0, s.length]) + (none === undefined ? 100 : 0); }`;
    const built = await compilePreparedBenchmark(
      { files: { "./e.ts": `// @ts-nocheck\n${source}` }, entry: "./e.ts" },
      { target },
    );
    if (!built.ok) throw new Error(built.error);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(built.binary as BufferSource));
    (exports.__module_init as undefined | (() => void))?.();
    expect((exports.run as (n: number) => number)(4)).toBe(108);
  });

  it("keeps what is known of the structs in the arrays", () => {
    const source = `${POINT} function f([{ x }, q]) { return x + q.y; } function g([[q]]) { return q.y; }
      const l = [new P(3, 4), new P(5, 6)], [p] = l; f([p, new P(1, 2)]); f(l); g([[p]]); p.who();`;
    const { wrong, accesses, structs, thrown } = checkStructs(source);
    expect({ wrong, thrown, structs }).toEqual({ wrong: [], thrown: undefined, structs: ["P"] });
    expect(accesses).toBeGreaterThan(4);
  });
});
