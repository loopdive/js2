// Copyright (c) 2026 Thomas Tränkler. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, compileFiles, compileMulti, createIncrementalCompiler, type CompileResult } from "../src/index.js";
import { buildWasiPolyfill } from "../src/runtime.js";

const JS = { fileName: "input.js", allowJs: true } as const;

const RETYPED = `let y = 1; y = "one"; return y;`;

const STRING_RESULTS: Record<string, [declaration: string, read: string]> = {
  "function declaration": [`function f() { ${RETYPED} }`, "f()"],
  "nested function": [`function g() { function f() { ${RETYPED} } return f(); }`, "g()"],
  "nested function called before its declaration": [`function g() { return f(); function f() { ${RETYPED} } }`, "g()"],
  "arrow function": [`const f = () => { ${RETYPED} };`, "f()"],
  "function expression": [`var f = function () { ${RETYPED} };`, "f()"],
  "inline call": ["", `(function () { ${RETYPED} })()`],
  "object method": [`var o = { m() { ${RETYPED} } };`, "o.m()"],
  "object function property": [`var o = { m: function () { ${RETYPED} } };`, "o.m()"],
  "object getter": [`var o = { get m() { ${RETYPED} } };`, "o.m"],
  "class method": [`class A { m() { ${RETYPED} } }`, "new A().m()"],
  "static method": [`class A { static m() { ${RETYPED} } }`, "A.m()"],
  "class getter": [`class A { get m() { ${RETYPED} } } const a = new A();`, "a.m"],
  "union store": [`function f(c) { let y = 1; y = c ? "one" : "two"; return y; }`, "f(true)"],
};

const OTHER_TYPEOFS: [program: string, expected: string][] = [
  [`function f() { let y = 1; y = 2; return y; } console.log(typeof f(), f() + 1);`, "number 3"],
  [`function f() { let y = 1; y = null; return y; } console.log(typeof f());`, "object"],
  [
    `${STRING_RESULTS["function declaration"]![0]} switch (typeof f()) { case "string": console.log("s"); break; default: console.log("other"); }`,
    "s",
  ],
];

const REPORTED = `var x = 1; x = "one"; console.log(x, typeof x);`;

/** What reads a variable `y` that holds "one" after its initializer 1. */
const FLOWS: [use: string, expected: string][] = [
  [`console.log(y + 1, y.length, y.toUpperCase());`, "one1 3 ONE"],
  [`console.log(y > 1, y < "p");`, "false true"],
  [`var a = [1, y]; console.log(a[1]);`, "one"],
  [`var a = []; a.push(y); console.log(a[0]);`, "one"],
  [`var o = { k: y }; console.log(o.k);`, "one"],
  [`function h(p) { return p + 1; } console.log(h(y));`, "one1"],
  [`function* g() { let v = 1; v = "a"; yield v; } for (const v of g()) console.log(v);`, "a"],
  [`Promise.resolve(y).then((v) => console.log(v, typeof v));`, "one string"],
  [`y = 5; y++; console.log(y);`, "6"],
  [`function f() { let n = 1; for (n of ["a"]) return n; } console.log(f());`, "a"],
  [`function f() { let n = 1; ({ n } = { n: "a" }); return n; } console.log(f(), typeof f());`, "a string"],
  [`let z = 2; z = y; const a = [z]; console.log(a[0], typeof z);`, "one string"],
  [`function g() { let v = 1; v = "a"; return v; } let z = 2; z = g(); const a = [z]; console.log(a[0]);`, "a"],
  [`async function f() { let v = 1; v = "a"; return v; } f().then((v) => console.log(v));`, "a"],
  [`y += "!"; const a = [y]; console.log(a[0]);`, "one!"],
  [`const [a] = (y); const [b, c] = y + "z"; let d = y; const [e] = d; console.log(a, b, c, e);`, "o o n o"],
  [`const o = { [y]: 5, [(y + "1")]: 6, [\`\${y}2\`]: 7 }; console.log(o.one, o.one1, o.one2);`, "5 6 7"],
  [`console.log(Object(y) == y, y.localeCompare("p"));`, "true -1"],
  [`y = 4; let s = "v"; s += y; console.log(s);`, "v4"],
  [
    `let n = 0, s = ""; for (let i = 0; i < 3; i++) { n = i; s += n; n = "v" + n; s += n; } console.log(s);`,
    "0v01v12v2",
  ],
  [`y = true; console.log(y == 1, y?.toString());`, "true true"],
  [`function f() { let v = "q"; v = 7; const { length } = "ab"; return { v: v, length }; } console.log(f().v);`, "7"],
  [`const { length } = y; const o = { y }; console.log(length, o.y);`, "3 one"],
  [`{ let y\\u0024string = "own"; console.log(y, y\\u0024string); }`, "one own"],
  [`(function () { console.log([y][0]); })(); { let v = 1; v = y; const g = () => v; console.log(g()); }`, "one\none"],
  [`const fs = []; for (const i of [0, 1]) { let k = 1; k = "k" + i; fs.push(() => k); } console.log(fs[0]());`, "k0"],
  [
    `const o = {}; o[Symbol.iterator] = function () { this.i = 0; }; class A { static { o[y] = 1; } } console.log(y);`,
    "one",
  ],
  [`console.log((() => y)()); y = 3; console.log(((() => y + 1))());`, "one\n4"],
  [`const a = [1, 2]; let v = "none"; v = a[5]; console.log(v === undefined, typeof v, v ?? "d");`, "true undefined d"],
  [`let n; n = 0; [1].forEach(() => { n = "str"; }); let v = true; v = n; console.log(v);`, "str"],
  [
    `let v = "3.14159"; v = parseFloat(v); console.log(v.toFixed(2)); v = "255"; v = Number(v); console.log(v.toString(16));`,
    "3.14\nff",
  ],
  [
    `let v = 1; v = "ab".slice(0); console.log(v.localeCompare("b")); let r = ""; r += v.includes("b"); console.log(r);`,
    "-1\ntrue",
  ],
  [`let r = ""; let v = 1; v = "ab".slice(1); v = v.charCodeAt(0); r += v; console.log(r);`, "98"],
  [`var e = 1; try { throw 5; } catch (e) { var e = "bad"; console.log(e); }`, "bad"],
  [`try { let v = 1; try { v = "in"; } catch { v = "out"; } console.log(v); } catch {}`, "in"],
  [`let a, b = 1; b = 2, a = b = "both"; console.log(a, b); for (b = 0; b < 2; b++); console.log(b);`, "both both\n2"],
  [`switch (y) { case "one": y = 5; break; default: y = 6; } console.log(y + 1);`, "6"],
  [`const y$string = "own"; console.log(y, y$string);`, "one own"],
  [`{ let y = 2; y = "in"; console.log(y); } console.log(y);`, "in\none"],
  [`function f() { let v = 1; v = "a"; return v; } console.log(String(f).includes("v$"));`, "false"],
];

/** Right where type errors do not reject a program, whose types therefore stay as they were. */
const UNCHANGED: [program: string, expected: string][] = [
  [`let x = 5; console.log(x.toFixed(2), x.toString(2)); x = "s"; console.log(x);`, "5.00 101\ns"],
  [`let x = "abc"; console.log(x.localeCompare("abd"), x.length); x = null; console.log(x);`, "-1 3\nnull"],
  [`let x = 5; function f() { console.log(x.toFixed(1), [x].includes(x)); } f(); x = null;`, "5.0 true"],
  [
    `let x = "abc"; function f() { console.log(x.concat("!"), [...x].join("-"), x < "b"); } f(); x = 7;`,
    "abc! a-b-c true",
  ],
  [`let x = 5n; function f() { return x * 2n; } console.log(f() === 10n); x = null;`, "true"],
  [`let x = new Set([1, 2]); x.forEach((v) => console.log(v)); x = undefined;`, "1\n2"],
  [`let x = new Uint8Array([1, 2, 3]); console.log(x.byteLength); x = undefined;`, "3"],
  [`let x = [3, 1, 2]; console.log(x.toSorted().join()); x = null;`, "1,2,3"],
  [`let x = 1; x = "ab"; console.log(new Set(x).size);`, "2"],
  [`let x = 1; x = "s"; for (;;) { try { break; } finally { x = 2; } } const a = [x]; console.log(a[0]);`, "2"],
  [`let x = "s"; x = 1; let y; [x, y = x] = ["t"]; console.log([y][0]);`, "t"],
];

/** Errors a written type, a property, or TypeScript itself still states, or that stand because no read is certain. */
const STILL_REJECTED: [what: string, source: string, options: { fileName: string; allowJs?: boolean }][] = [
  ["a store against a JSDoc type", `/** @type {number} */ let x = 1; x = "one"; console.log(x);`, JS],
  ["a property store", `var o = { a: 1 }; o.a = "one"; console.log(o.a);`, JS],
  ["a retyped value in a property", `let y = 1; y = "one"; const o = { a: 1 }; o.a = y;`, JS],
  [
    "a retyped value that a number variable of a closure takes",
    `let x = 1; x = undefined; let z = 1; const g = () => z; z = x; console.log(g()); z = 3;`,
    JS,
  ],
  ["a retyped value in an element", `let y = 1; y = "one"; const a = [1]; a.push(y);`, JS],
  ["an object in a number variable", `let x = 1; x = {}; console.log(x);`, JS],
  ["null in an object variable", `let x = { a: 1 }; x = null; console.log(x);`, JS],
  ["primitives in an object variable", `let x = { a: 1 }; console.log(x.a); x = null; x = 1; console.log(x);`, JS],
  ["a bigint in a number variable", `let x = 1; x = 5n; console.log(x + 1n);`, JS],
  ["a store in a callback", `let x = 1; [2].forEach(() => { x = "one"; }); const a = [x]; console.log(a[0]);`, JS],
  ["a read of either type", `function f(c) { let y = 1; if (c) y = "a"; return y; } console.log(f(true));`, JS],
  ["a read by a function", `let x = 1; function f() { return x; } x = "one"; console.log(f());`, JS],
  ["a number that += makes a string", `let x = 1; x += "a"; const a = [x]; console.log(a[0]);`, JS],
  ["an exported variable", `export let x = 1; x = "one";`, JS],
  ["a variable an eval may store", `let x = 1; x = "one"; eval("x = 3"); console.log(x);`, JS],
  ["a caught value", `let x = 1; x = "one"; console.log(x); try { throw 5; } catch (e) { x = e; }`, JS],
  ["a store in a finally", `let x = 1; for (;;) { try { break; } finally { x = "s"; } } console.log([x][0]);`, JS],
  ["a store in a default", `let x = 1, a; [a = (x = "s")] = [5]; console.log([x][0]);`, JS],
  ["a read in a pattern", `let x = 1, y; [x, y = x] = ["s"]; console.log([y][0]);`, JS],
  [
    "a store that an outer catch sees",
    `let x = 1; try { try { x = "s"; throw 1; } catch (e) { throw 2; } } catch (e) { console.log(x); }`,
    JS,
  ],
  [
    "a store in a catch that an outer catch sees",
    `let x = 1; try { try { throw 1; } catch { x = "s"; throw 2; } } catch { console.log(x); }`,
    JS,
  ],
  [
    "a var with the name of the catch parameter it stores into",
    `var x = 1; x = "s"; try { throw 5; } catch (x) { var x = 2; } console.log(x);`,
    JS,
  ],
  ["a store in a case", `let x = 1; switch (1) { case (x = "s", 1): break; } console.log(x);`, JS],
  [
    "a store in the value of a pattern with a computed key",
    `let x = 1; let { [String(x)]: a } = { s: (x = "s") }; console.log(a, x);`,
    JS,
  ],
  ["a store in an argument", `let x = 1; x = "s"; (() => console.log(x))?.((x = 5));`, JS],
  [
    "a name that a pattern takes as its key",
    `var x = 1; console.log(x); var { x } = { x: "s" }; console.log(x); x = "t";`,
    JS,
  ],
  ["a global stored by Object.assign", `var x = 1; x = "s"; Object.assign(globalThis, { x: 5 }); console.log(x);`, JS],
  ["a global stored through this", `var x = 1; x = "s"; this.x = 5; console.log([x][0]);`, JS],
  ["a global stored by indirect eval", `var x = 1; x = "s"; (0, eval)("x = 5"); console.log([x][0]);`, JS],
  [
    "a read by a function that runs again after a store",
    `let x = 1; x = "s"; const f = (function g() { console.log(x); return g; })(); x = 7; f();`,
    JS,
  ],
  [
    "a read by an async function that goes on after a store",
    `let x = 1; x = "s"; (async () => { await null; console.log(x); })(); x = 2;`,
    JS,
  ],
  [
    "a read by a function in the value of the last store",
    `let x = 1, g; x = "s"; x = (function f() { g = f; console.log([x][0]); return 5; })(); g();`,
    JS,
  ],
  [
    "a read by a called arrow function inside a pattern",
    `let x = 1, y; [x, y = (() => x)()] = ["s"]; console.log([y][0]);`,
    JS,
  ],
  [
    "a read by a generator that runs after a store",
    `let x = 1; x = "s"; const it = (function* () { yield x; })(); x = 2; console.log(it.next().value);`,
    JS,
  ],
  [
    "a read by a function that a loop makes before a store",
    `let x = 1; for (const i of [0, 1]) { x = i; x = "s" + i; (function () { console.log(x); })(); }`,
    JS,
  ],
  [
    "a switch whose cases TypeScript takes for complete",
    `let d = false; function f() { d = true; } f(); let x = 1; switch (d) { case false: x = "s"; break; } console.log(x);`,
    JS,
  ],
  [
    "an error beside a computed member",
    `const o = {}; o[Symbol.iterator] = function () { this.i = 0; }; let z = 1; z = {};`,
    JS,
  ],
  ["a global read through globalThis", `var x = 1; x = "s"; console.log(globalThis.x);`, JS],
  ["a shorthand target with a default", `let x = 1; ({ x = "d" } = {}); console.log([x][0]);`, JS],
  [
    "a TypeScript variable with allowJs",
    `let x = 1; x = "one"; console.log(x);`,
    { fileName: "input.ts", allowJs: true },
  ],
  ["a TypeScript variable", `let x = 1; x = "one"; console.log(x);`, { fileName: "input.ts" }],
];

const errorsOf = (result: CompileResult) => result.errors.filter((e) => e.severity === "error").map((e) => e.message);

async function run(source: string, target: "standalone" | "wasi"): Promise<string> {
  return output(await compile(source, { ...JS, target }), target);
}

async function output(result: CompileResult, target: "standalone" | "wasi" = "standalone"): Promise<string> {
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  let printed = "";
  const fd_write = (_fd: number, iovs: number, count: number, written: number) => {
    const { buffer } = exports.memory;
    const view = new DataView(buffer);
    let total = 0;
    for (let i = 0; i < count; i++) {
      const length = view.getUint32(iovs + i * 8 + 4, true);
      printed += Buffer.from(buffer, view.getUint32(iovs + i * 8, true), length).toString();
      total += length;
    }
    view.setUint32(written, total, true);
    return 0;
  };
  const imports =
    target === "wasi" ? { wasi_snapshot_preview1: { ...buildWasiPolyfill(), fd_write, proc_exit() {} } } : {};
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, imports);
  const exports = instance.exports as Record<string, any>;
  (exports.__module_init ?? exports._start)?.();
  exports.__drain_microtasks?.();
  const units = target === "standalone" ? (exports.__stdout_prepare?.() ?? 0) : 0;
  for (let i = 0; i < units; i++) printed += String.fromCharCode(exports.__stdout_char(i) & 0xffff);
  return printed.trim();
}

describe("#8525 a JavaScript variable holds values of more than one type", () => {
  for (const [shape, [declaration, read]] of Object.entries(STRING_RESULTS)) {
    it(shape, async () => {
      const program = `${declaration} console.log(${read}, typeof ${read}, typeof ${read} === "string");`;
      expect(await run(program, "standalone")).toBe("one string true");
    });
  }

  it.each(OTHER_TYPEOFS)("%s", async (program, expected) => {
    expect(await run(program, "standalone")).toBe(expected);
  });

  it("returns the value of a function called through an array element", async () => {
    expect(await run(`const f = [() => { ${RETYPED} }]; console.log(f[0]());`, "standalone")).toBe("one");
  });

  it("keeps the slot of an object that only grows properties", async () => {
    const program = `function g() { return f().b; function f() { var o = { a: 1 }; o.b = 2; return o; } } console.log(g());`;
    expect(await run(program, "standalone")).toBe("2");
  });

  it("compiles for WASI", async () => {
    const [declaration, read] = STRING_RESULTS["function declaration"]!;
    expect(await run(`${declaration} console.log(typeof ${read});`, "wasi")).toBe("string");
  });

  it.each(FLOWS)("%s", async (use, expected) => {
    expect(await run(`let y = 1; y = "one"; ${use}`, "standalone")).toBe(expected);
  });

  it.each(UNCHANGED)("without type errors: %s", async (program, expected) => {
    expect(await output(await compile(program, { ...JS, skipSemanticDiagnostics: true }))).toBe(expected);
    expect(await output(await compileMulti({ "./main.js": program }, "./main.js", { allowJs: true }))).toBe(expected);
  });

  it("leaves a variable that importers read as it was", async () => {
    const files = {
      "./dep.js": `let y = 5; export { y }; export function s() { y = null; }`,
      "./main.js": `import { y, s } from "./dep.js"; console.log(y.toFixed(1), y + 1, [y].includes(5)); s(); console.log(y);`,
    };
    expect(await output(await compileMulti(files, "./main.js", { allowJs: true }))).toBe("5.0 6 true\nnull");
  });

  it("leaves a file without type errors as it was", async () => {
    const program = `let last = null; last = 0; try { throw 5; } catch (e) { last = e; } last = 1; console.log(last);`;
    expect(await run(program, "standalone")).toBe("1");
  });

  it("compiles a file on disk", async () => {
    const directory = mkdtempSync(join(tmpdir(), "issue-8525-"));
    try {
      const entry = join(directory, "main.js");
      writeFileSync(entry, REPORTED);
      expect(await output(await compileFiles(entry, { allowJs: true }))).toBe("one string");
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it("compiles incrementally, and again after an edit", async () => {
    const compiler = createIncrementalCompiler();
    try {
      expect(await output(await compiler.compile(REPORTED, JS))).toBe("one string");
      expect(await output(await compiler.compile(REPORTED, JS))).toBe("one string");
      expect(await output(await compiler.compile(REPORTED.replace("one", "two"), JS))).toBe("two string");
      const unretyped = REPORTED.replace('x = "one"', "x = 2");
      const edited = await compiler.compile(unretyped, JS);
      expect(await output(edited)).toBe("2 number");
      expect(edited.binary).toEqual((await compile(unretyped, JS)).binary);
    } finally {
      compiler.dispose();
    }
  });

  it("compiles a file whose prelude is TypeScript", async () => {
    const result = await compile(
      `import process from "node:process"; ${REPORTED} process.stdin.on("data", (c) => {});`,
      {
        ...JS,
        target: "wasi",
      },
    );
    expect(errorsOf(result)).toEqual([]);
  });

  it.each(["mjs", "cjs", "jsx"])("compiles a .%s file without allowJs", async (extension) => {
    expect(await output(await compile(REPORTED, { fileName: `input.${extension}` }))).toBe("one string");
  });

  it("keeps the errors of a file that is rejected for a second reason", async () => {
    const result = await compile(`let x = 1; x = "s"; let x = 2;`, JS);
    expect(result.errors.map((e) => [e.line, e.column, e.code])).toEqual([
      [1, 5, 2451],
      [1, 12, 2322],
      [1, 25, 2451],
    ]);
  });

  it.each(STILL_REJECTED)("still rejects %s", async (_what, source, options) => {
    const result = await compile(source, options);
    expect(result.success).toBe(false);
    expect(errorsOf(result).join()).toMatch(/is not assignable to/);
  });
});
