// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7172) The Prepared path prints objects and format strings as node does, with the console library of
// `src/stdlib/console`, which only a program that may print one gets.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { format } from "node:util";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { analyzeSource } from "../src/checker/index.js";
import { mayPrintObjects } from "../src/compiler/console-uses.js";
import { WHOLE_CONSOLE } from "../src/compiler/console-library.js";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const HEAD = `
class P { constructor() { this.x = 1; this.y = -0; } }
class Q extends P { get z() { return 1; } static s = 4; }
class MyError extends Error {}
const circular = { a: 1, b: {} }; circular.b.c = circular;
const bare = Object.create(null); bare.q = 1;
const sym = Symbol("s");
const keyed = [1, 2]; keyed.foo = "bar";
const boxed = new String("ab"); boxed.k = 1;
const fn = function foo() {}; fn.a = 1;
const noStack = (e) => { Object.defineProperty(e, "stack", { value: undefined, enumerable: false }); return e; };
const long = []; for (let i = 0; i < 120; i++) long.push(i * 3);
const texts = []; for (let i = 0; i < 30; i++) texts.push("item" + i);
`;

/** The arguments of one `console.log` each. */
const OBJECTS = [
  `[1, 2, 3], [], {}`,
  `{ a: 1, b: "x", c: null, d: undefined, e: true }`,
  `[1, [2, [3, [4, [5]]]]], { a: { b: { c: { d: 1 } } } }, { a: [[[[]]]], b: [[[1]]] }`,
  `"a", 1, { b: 2 }, [3]`,
  `new P(), new Q(), P, Q, class {}`,
  `() => 1, function () {}, fn, async () => {}, function* g() {}`,
  `circular`,
  `bare, Object.create(null), Object.create({ inherited: 1 }), Object.create(Object.create(null))`,
  `new Map([["a", 1], [{ k: 1 }, [2]]]), new Set([1, "b"]), new Map(), new Set()`,
  `[1, , , 4], [,], [undefined, null], keyed`,
  `{ get a() { return 1; }, set a(v) {}, get b() { return 1; }, set c(v) {} }`,
  `["it's", "q\\"'", "a\\nb\\\\", "\\u0001\\x7f", "\\ud800"]`,
  `long`,
  `texts`,
  `{ list: long, name: "n" }`,
  `[{ id: 1, name: "Alice", tags: ["a", "b"] }, { id: 2, name: "Bob", tags: [] }]`,
  `{ longkeynumberone: "aaaaaaaaaaaaaaaaaaaaaaaa", longkeynumbertwo: "bbbbbbbbbbbbbbbbbbbbbbbbbb", three: 3 }`,
  `[1.5, -2, 300000, 1e21, NaN, -0, Infinity], [true, false, true, false, true, false, true, false]`,
  `["漢字", "b", "c", "d", "e", "f", "g", "hh"], ["a".repeat(100)], ["line\\n".repeat(20)]`,
  `{ f() {}, g: () => {}, h: class A {} }, (function () { return arguments; })(1, "b")`,
  `{ [Symbol.for("nodejs.util.inspect.custom")]() { return "custom"; } }`,
];
const KINDS = [
  `boxed, new Number(-0), new Boolean(false), Object(sym), Object(5n)`,
  `/a+/gi, new Date(0), new Date(NaN), [new Date(0), /x/]`,
  `{ [sym]: 1, "a-b": 2, 3: 4, __proto__: null }, { [Symbol.toStringTag]: "T" }`,
  `new Uint8Array([1, 2, 3]), new Float64Array(0), new Uint8Array(4).buffer, new DataView(new ArrayBuffer(2))`,
  `noStack(new Error("boom")), noStack(new TypeError("t")), noStack(new MyError("m"))`,
  `{ e: noStack(new Error("in")) }, noStack(Object.assign(new Error("k"), { code: "E1" }))`,
  `noStack(new Error("c", { cause: 7 }))`,
  `new SharedArrayBuffer(2), new (class N extends Number {})(1)`,
  `new WeakMap(), (function* () {})(), Math`,
  `new (class Foo extends Map {})([[1, 2]]), new (class Bar extends Array {})()`,
];
const FORMATS = [
  `"%s is %d years and %i, %f", "Bob", 42.5, 42.9, "1.5", { z: 1 }`,
  `"%O %j %%", { a: 1 }, { b: [1] }`,
  `"100%", 5`,
  `"%s %s", { a: { b: {} } }, new P()`,
  `"%s %s %s %s", Symbol("q"), 12n, null, undefined`,
  `"%x %s", "a"`,
  `"%c styled", "color:red"`,
  `"%i %j %j", [5], undefined, circular`,
];
/** What only the realm's own console methods print: the library hands these through. */
const PRIMITIVES = [`Symbol("x"), 10n, null, undefined, -0`, ``, `""`, `"a", 1, true`];

const inNode = (args: string): string => `${format(...new Function(`${HEAD}return [${args}];`)())}\n`;

it("ships the library as its modules are", () => {
  execFileSync(process.execPath, ["scripts/build-realm-libraries.mjs", "--check"], { stdio: "pipe" });
});

const consoleScript = WHOLE_CONSOLE.replace(/export \{\};\s*$/, "");

it("prints a primitive even after a guest removes array iteration", () => {
  const lines: string[] = [];
  runInNewContext(
    consoleScript +
      `
    delete Array.prototype[Symbol.iterator];
    console.log("finished");
  `,
    { console: { log: (line: string) => lines.push(line) } },
  );
  expect(lines).toEqual(["finished"]);
});

it("prints what node prints, run by node itself", () => {
  const lines: string[] = [];
  const console = Object.fromEntries(
    ["log", "warn", "error", "info", "debug"].map((name) => [name, (line: string) => lines.push(`${line}\n`)]),
  );
  new Function("console", consoleScript)(console);
  for (const args of [...OBJECTS, ...KINDS, ...FORMATS, ...PRIMITIVES]) {
    new Function("console", `${HEAD}console.log(${args});`)(console);
    expect(lines.pop(), args).toBe(inNode(args));
  }
});

/**
 * A compile with the library is large, so node itself runs all cases above and each target one program with a sample
 * of them.
 */
const PROGRAMS = {
  objects: `
class P { constructor() { this.x = 1; this.y = -0; } }
class Q extends P { get z() { return 1; } }
const circular = { a: 1, b: {} }; circular.b.c = circular;
const keyed = [1, , 2]; keyed.foo = "it's";
const long = []; for (let i = 0; i < 120; i++) long.push(i * 3);
console.log({ a: 1, b: "x", c: null, d: undefined, e: true }, [], {}, "text", [1.5, -0, NaN]);
console.log([1, [2, [3, [4]]]], { a: { b: { c: { d: 1 } } } });
console.log(new P(), new Q(), Q, () => 1, circular, keyed);
console.log(long);
console.log(JSON.parse('[{"id":1,"name":"Alice","tags":["a","b"]},{"id":2,"name":"Bob","tags":[],"long key":null}]'));`,
  collections: `console.log(new Map([["a", 1], [{ k: 1 }, [2]]]), new Set([1, "b"]), /a+/gi);`,
  binaries: `console.log(new Uint8Array([1, 2, 3]), new Date(0), { [Symbol("s")]: Symbol.iterator, big: 5n });`,
  formats: `
console.log("%s is %d years and %i, %f", "Bob", 42.5, 42.9, "1.5", { z: [1] });
console.log("%O %j %%", { a: 1 }, { b: [1] });
console.log("100%", 5);
console.log(["a", { b: null }]);`,
};

it.each([
  ["objects", "standalone"],
  ["collections", "standalone"],
  ["binaries", "standalone"],
  ["formats", "linear"],
] as const)(
  "prints what node prints: %s, %s",
  async (name, target) => {
    await yieldToRpc();
    const source = PROGRAMS[name];
    const build = await compilePreparedBenchmark({ files: { "main.mjs": source }, entry: "main.mjs" }, { target });
    if (!build.ok) throw new Error(build.error);
    const lines: string[] = [];
    new Function("console", source)({ log: (...args: unknown[]) => lines.push(`${format(...args)}\n`) });
    expect(printedBy(build.binary)).toBe(lines.join(""));
  },
  240_000,
);

const mayPrint = (source: string): boolean => {
  const { checker, sourceFile } = analyzeSource(source, "main.ts");
  return mayPrintObjects([sourceFile], checker);
};

it.each([
  `if (typeof console === "object" && console.warn) console.warn("old", 1);`,
  `const n = Date.now(); console.log("n is " + n, n > 0 ? n : null);`,
  `const o = { a: 1, b: ["x"] }; console.log(o.a, o.b[0], typeof o);`,
  `const old = (v: number) => { if (!console.log) throw v; console.error(\`old \${v}\`); }; old(3);`,
  `const text = JSON.parse("1") as string; console.log(text, 1); console.log("100%", 5); console.log("50% %", 1);`,
  `const n = Date.now(); console.log(\`took \${n * 2} ms\`, 1); console.log("n " + (n + 1), 1); console.log("%d");`,
  `const n = Date.now(); console.log(typeof n, "caf%c3%a9");`,
])("adds nothing to a program that prints only primitive types: %s", (source) => {
  expect(mayPrint(source)).toBe(false);
});

it.each([
  `const v = JSON.parse("[1]"); console.log(v);`,
  `console.log("%d", 1);`,
  `const fmt = "%d items"; console.log(fmt, 3);`,
  `const texts: { [key: string]: string } = { found: "%d items" }; console.log(texts.found, 3);`,
  `const unit = JSON.parse("1") as string; console.log("%" + unit, 3, "%d");`,
  `console.log(\`%s \${Date.now()}\`, 3);`,
  `console.log(/%s/.source, 3);`,
  `console.log(...["%d", 1]);`,
  `let last = null; function f() { last = { a: 1 }; } f(); console.log(last);`,
  `const s = { user: null }; s.user = { name: "x" }; console.log(s.user);`,
  `const { log } = console;`,
  `globalThis["console"].log([]);`,
  `[1].forEach(console.log);`,
])("sees that a program may print an object: %s", (source) => {
  expect(mayPrint(source)).toBe(true);
});

// Every test262 file starts with this text; with the library each would compile about ten times slower.
it("keeps the library out of the test262 runtime", () => {
  expect(mayPrint(readFileSync(new URL("../scripts/test262-fyi-runtime.js", import.meta.url), "utf8"))).toBe(false);
});

it("runs the modules of a program in their order", async () => {
  await yieldToRpc();
  const files = {
    "main.mjs": `import { o } from "./b.mjs"; const p = (v) => console.log(v); p("main"); p(o);`,
    "b.mjs": `export const o = { a: 1 }; console.log("b");`,
  };
  const build = await compilePreparedBenchmark({ files, entry: "main.mjs" }, { target: "standalone" });
  if (!build.ok) throw new Error(build.error);
  expect(printedBy(build.binary)).toBe("b\nmain\n{ a: 1 }\n");
}, 240_000);

it("leaves a program that prints only primitive values as it was", async () => {
  await yieldToRpc();
  const files = { "main.mjs": `const n = Date.now(); console.log("n is", n > 0, n * 0);` };
  const build = await compilePreparedBenchmark({ files, entry: "main.mjs" }, { target: "standalone" });
  expect(build.ok && build.binary.length).toBeLessThan(150_000);
}, 120_000);
