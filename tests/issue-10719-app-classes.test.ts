// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10719: one place in an app that uses a library as three.js does not take the fixed fields of all its classes away. */
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { check, engineAnswerOf, run } from "./helpers/sealed-programs.js";

type Row = [name: string, code: string, answers: string, sealed: string[]];

const testOf = (code: string, answers: string): string =>
  `var log = ""; function tried(f) { try { return f(); } catch (e) { return e instanceof TypeError; } }
   ${code} function test() { return [${answers}].join(); }`;

const V = `class V { constructor(x, y) { this.x = x; this.y = y; } sum() { return this.x * 10 + this.y; } }`;
const USES = "new V(1, 2).sum(), new V(3, 4).x, new V(5, 6).y, new V(7, 8).sum()";

const NAMES_THAT_CALLS_PASS: Row[] = [
  [
    "stores and reads",
    `${V} function put(u, v, n) { const p = new V(0, 0); p[u] = n; p[v] = n + 1; return p.sum() + ":" + p[u] + p[v]; }`,
    `put("x", "y", 3), put("y", "x", 5), ${USES}`,
    ["V"],
  ],
  [
    "a compound store, and a method",
    `${V} function add(u, m, p) { p[u] += 4; p[u]++; return p[m](); }`,
    `add("x", "sum", new V(1, 2)), add("y", "sum", new V(1, 2)), ${USES}`,
    ["V"],
  ],
  [
    "instances of two classes and an ordinary object",
    `${V} class W { constructor(y) { this.y = y; this.z = 1; } }
     function put(u, p) { p[u] = 7; return p.x + ":" + p.y + ":" + p[u]; }`,
    `put("y", new V(1, 2)), put("y", new W(3)), put("y", { x: "a" }), new W(4).z, new W(5).y, ${USES}`,
    ["V", "W"],
  ],
  [
    "a name that no instance has",
    `${V} function get(u, p) { return p[u]; }`,
    `get("z", new V(1, 2)), get("x", new V(1, 2)), tried(() => get("x", null)), ${USES}`,
    ["V"],
  ],
  [
    "a getter",
    `class V { constructor(x) { this.x = x; this.y = 1; } get twice() { return this.x * 2; } }
     function get(u, p) { return p[u]; }`,
    `get("twice", new V(4)), get("x", new V(4)), new V(3).x, new V(5).y`,
    ["V"],
  ],
  [
    "a new property is none of a struct",
    `${V} function put(u, p) { p[u] = 1; return Object.keys(p).join("-"); }`,
    `put("z", new V(1, 2)), put("x", new V(1, 2)), ${USES}`,
    [],
  ],
  [
    "a name from the text of a call that is not spelled",
    `${V} function get(u, p) { return p[u]; } const names = ["x", "y", "constructor"];`,
    `names.map((name) => typeof get(name, new V(1, 2))), ${USES}`,
    ["V"],
  ],
];

const CONVERSIONS: Row[] = [
  [
    "`sort` with a function",
    `${V} const byX = (a, b) => a.x - b.x;`,
    `[new V(3, 0), new V(1, 1), new V(2, 2)].sort(byX).map((v) => v.x), ${USES}`,
    ["V"],
  ],
  [
    "`sort` without one compares texts",
    `class V { constructor(x) { this.x = x; this.y = 1; } toString() { return String(this.x); } }`,
    `[new V(3), new V(1), new V(2)].sort().map((v) => v.x), new V(1).x, new V(2).y`,
    ["V"],
  ],
  [
    "`sort` with a function or none",
    `class V { constructor(x) { this.x = x; this.y = 1; } toString() { return String(9 - this.x); } }
     const sorted = (by) => [new V(3), new V(1), new V(2)].sort(by).map((v) => v.x);`,
    `sorted(), sorted((a, b) => a.x - b.x), new V(1).x, new V(2).y`,
    [],
  ],
  [
    "the names of what holds instances, and a copy",
    `${V} const table = {}; table["a" + log] = new V(1, 2); table["b" + log] = new V(3, 4);`,
    `Object.keys(table), Object.assign({}, table).a.sum(), Object.hasOwn(table, "b"), table.hasOwnProperty("c"), ${USES}`,
    ["V"],
  ],
  [
    "the values that a built-in takes out",
    `${V} const table = {}; table["a" + log] = new V(1, 2);`,
    `Object.entries(table).map(([name, v]) => name + v.sum()), ${USES}`,
    [],
  ],
  [
    "a comparator that answers with an instance",
    `class V { constructor(x) { this.x = x; this.y = 1; } valueOf() { return this.x; } sum() { return this.x + this.y; } }`,
    `[3, 1, 2].sort((a, b) => new V(a - b)).join(), [3, 1, 2].toSorted((a, b) => [a - b]).join(),
      new Float32Array([3, 1, 2]).sort((a, b) => ({ valueOf: () => a - b })).join(), new V(1).sum(), new V(3).x`,
    ["V"],
  ],
  [
    "`Array.isArray` of an instance",
    `${V} const one = (v) => (Array.isArray(v) ? v[0] : v);`,
    `one(new V(1, 2)).sum(), one([new V(3, 4)]).sum(), Array.isArray(new V(1, 1)), Array.isArray([]), ${USES}`,
    ["V"],
  ],
];

const TABLE = `const table = {}; function read(o, key) { return o[key]; }
  function put(key, value) { table[key] = value; return read(table, key); }
  function names(o) { return Object.keys(o); }`;

const AUDIT: Row[] = [
  [
    "a store of another global by its name",
    `${V} ${TABLE} globalThis.__LIBRARY__ = "1";`,
    `put("a" + log, new V(1, 2)).sum(), names(table), names({ b: 1 }), globalThis.__LIBRARY__, ${USES}`,
    ["V"],
  ],
  [
    "a branch for tools that are not there",
    `${V} ${TABLE} if (typeof __TOOLS__ !== "undefined") __TOOLS__.dispatchEvent({ detail: table });`,
    `put("a" + log, new V(1, 2)).sum(), names(table), ${USES}`,
    ["V"],
  ],
];

/** (#10719) Texts from which a program makes "constructor", which stands nowhere as a whole. */
const PIECES = [
  `"con" + ["structor"][log.length]`,
  `"xconstructor".slice(1)`,
  `["con", "structor"].join("")`,
  `"CONSTRUCTOR".toLowerCase()`,
  `"conXstructor".replace("X", "")`,
  `"a,constructor".split(",")[1]`,
];

const LINEAR = { backend: "linear", target: "linear" };

describe.each([
  ["names that calls pass", NAMES_THAT_CALLS_PASS],
  ["built-ins that get instances", CONVERSIONS],
  ["what cannot change Object.keys", AUDIT],
])("#10719 %s", (_, rows) => {
  it.each(rows)("%s", (_name, code, answers, sealed) => check(testOf(code, answers), sealed), 60_000);

  it.each(rows)("%s, as Node finds it", (_name, code, answers) => {
    expect(checkStructs(`${testOf(code, answers)} test();`).wrong).toEqual([]);
  });

  it.each(rows)(
    "%s (linear)",
    async (_name, code, answers) => {
      const source = testOf(code, answers);
      expect((await run(source, "real", LINEAR)).answer).toBe(engineAnswerOf(source));
    },
    60_000,
  );
});

it.each(PIECES)(
  "#10719 an object finds its constructor by %s",
  async (key) => {
    const code = `${V} ${TABLE} const o = {}; o.a = new V(1, 2);`;
    const source = testOf(code, `read(o, ${key}) === Object, put("a" + log, new V(1, 2)).sum(), names(table), ${USES}`);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  },
  60_000,
);
