// Copyright (c) 2026 Thomas Tränkler. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, compileFiles, compileMulti, createIncrementalCompiler, type CompileResult } from "../src/index.js";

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
  "logical store": [`function f() { let y = 0; y = y || "one"; return y; }`, "f()"],
};

const OTHER_TYPEOFS: [program: string, expected: string][] = [
  [
    `function f(c) { let y = 1; y = c ? "a" : 2; return y; } console.log(typeof f(true), typeof f(false));`,
    "string number",
  ],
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
  [`function* g() { yield y; } for (const v of g()) console.log(v);`, "one"],
  [`console.log([1, 2].map(() => y).join());`, "one,one"],
  [`y = 5; y++; console.log(y);`, "6"],
  [`function f() { let n = 1; for (n of ["a"]); return n; } console.log(f(), typeof f());`, "a string"],
  [`function f() { let n = 1; ({ n } = { n: "a" }); return n; } console.log(f(), typeof f());`, "a string"],
  [`const q = () => y; console.log(q(), typeof q());`, "one string"],
  [`let s = 0; s += "px"; console.log(s);`, "0px"],
  [`let z = 2; z = y; const a = [z]; console.log(a[0], typeof z);`, "one string"],
  [`function g() { return y; } let z = 2; z = g(); const a = [z]; console.log(a[0]);`, "one"],
  [`async function f() { return y; } f().then((v) => console.log(v));`, "one"],
  [`y++; console.log(y, typeof y);`, "NaN number"],
];

/** Uses that need the type the variable has before the store that retypes it. */
const USES_BEFORE_THE_STORE: [program: string, expected: string][] = [
  [`let x = 5; console.log(x.toFixed(2), x.toString(2)); x = "s"; console.log(x);`, "5.00 101\ns"],
  [`let x = "abc"; console.log(x.localeCompare("abd"), x.length); x = null; console.log(x);`, "-1 3\nnull"],
  [`let x = 5; const f = () => x * 2; console.log(f()); x = undefined; console.log(x);`, "10\nundefined"],
];

/** Variables that hold objects keep the type of their initializer. */
const OBJECT_VARIABLES: [program: string, expected: string][] = [
  [`let x = new Set([1, 2]); x.forEach((v) => console.log(v)); x = undefined;`, "1\n2"],
  [`let x = new Uint8Array([1, 2, 3]); console.log(x.byteLength); x = undefined;`, "3"],
  [`let x = [3, 1, 2]; console.log(x.toSorted().join()); x = null;`, "1,2,3"],
];

/** Errors a written type, a property, or TypeScript itself still states. */
const STILL_REJECTED: [what: string, source: string, options: { fileName: string; allowJs?: boolean }][] = [
  ["a store against a JSDoc type", `/** @type {number} */ let x = 1; x = "one"; console.log(x);`, JS],
  ["a property store", `var o = { a: 1 }; o.a = "one"; console.log(o.a);`, JS],
  ["a retyped value in a property", `let y = 1; y = "one"; const o = { a: 1 }; o.a = y;`, JS],
  ["a retyped value in an element", `let y = 1; y = "one"; const a = [1]; a.push(y);`, JS],
  ["an object in a number variable", `let x = 1; x = {}; console.log(x);`, JS],
  ["null in an object variable", `let x = { a: 1 }; x = null; console.log(x);`, JS],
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
  const imports = target === "wasi" ? { wasi_snapshot_preview1: { fd_write, proc_exit() {} } } : {};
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

  it("prints the runtime typeof on WASI", async () => {
    const [declaration, read] = STRING_RESULTS["function declaration"]!;
    expect(await run(`${declaration} console.log(typeof ${read});`, "wasi")).toBe("string");
    expect(await run(OTHER_TYPEOFS[0]![0], "wasi")).toBe(OTHER_TYPEOFS[0]![1]);
  });

  it.each(FLOWS)("%s", async (use, expected) => {
    expect(await run(`let y = 1; y = "one"; ${use}`, "standalone")).toBe(expected);
  });

  it.each(USES_BEFORE_THE_STORE)("%s", async (program, expected) => {
    expect(await run(program, "standalone")).toBe(expected);
  });

  it.each([...USES_BEFORE_THE_STORE, ...OBJECT_VARIABLES])("without type errors: %s", async (program, expected) => {
    expect(await output(await compile(program, { ...JS, skipSemanticDiagnostics: true }))).toBe(expected);
    expect(await output(await compileMulti({ "./main.js": program }, "./main.js", { allowJs: true }))).toBe(expected);
  });

  it("passes a union to a callback of a TypeScript promise", async () => {
    const program = `async function f(y: number | string) { return y; } f("a").then((v) => console.log(v));`;
    expect(await output(await compile(program, { fileName: "input.ts" }))).toBe("a");
  });

  it("compiles every file of a program", async () => {
    const files = {
      "./dep.js": `export let y = 1; y = "one";`,
      "./main.js": `import { y } from "./dep.js"; let z = 1; z = y; console.log(z, typeof z);`,
    };
    expect(await output(await compileMulti(files, "./main.js", { allowJs: true }))).toBe("one string");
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
      const project = { "./main.js": REPORTED };
      expect(await output(await compiler.compileMulti(project, "./main.js", { allowJs: true }))).toBe("one string");
    } finally {
      compiler.dispose();
    }
  });

  it("drops a type that followed from another file's old text", async () => {
    const files = (v: string) => ({
      "./v.js": `export const v = ${v};`,
      "./dep.js": `import { v } from "./v.js"; export let y = 1; y = v; export function f() { return y; }`,
      "./main.js": `import { f } from "./dep.js"; console.log(f());`,
    });
    const compiler = createIncrementalCompiler();
    try {
      expect(await output(await compiler.compileMulti(files(`"s"`), "./main.js", { allowJs: true }))).toBe("s");
      const edited = await compiler.compileMulti(files("2"), "./main.js", { allowJs: true });
      const fresh = await compileMulti(files("2"), "./main.js", { allowJs: true });
      expect(edited.binary).toEqual(fresh.binary);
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

  it.each(STILL_REJECTED)("still rejects %s", async (_what, source, options) => {
    const result = await compile(source, options);
    expect(result.success).toBe(false);
    expect(errorsOf(result).join()).toMatch(/is not assignable to/);
  });
});
