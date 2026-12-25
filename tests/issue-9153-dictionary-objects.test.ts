// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9153) Objects used as dictionaries: computed keys written and deleted, and keys listed in their order. Each program
 * runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

/** Keys no program spells, and a number that tells two texts apart. */
const TOOLS = `
const key = (a, b) => a + String(b);
const told = (text) => { let h = 7; for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0; return h; };
const fails = (f) => { try { f(); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; } };
`;
const listed = "told(Object.keys(o).join())";

const PROGRAMS: Readonly<Record<string, NumberProgram>> = {
  "counting words": [
    TOOLS,
    `const o = {}; for (let i = 0; i < 300; i++) { const w = key("w", (i * 17) % 71); if (o[w] === undefined) o[w] = 0; o[w] += i & 7; }
     let s = 0; for (const k in o) s = (s * 3 + o[k]) % 1000003; return s + ${listed};`,
  ],
  "the value of a write": [TOOLS, `const o = {}; o[key("a", 1)] = 1; return (o[key("a", 1)] = 5) + o.a1;`],
  "a value of null and undefined": [
    TOOLS,
    `const o = { a1: 1 }; o[key("a", 1)] = null; const n = o.a1 === null ? 1 : 2; o[key("a", 1)] = undefined;
     return n * 10 + (o[key("a", 1)] === undefined && "a1" in o ? 1 : 2);`,
  ],
  "a read-only property": [
    TOOLS,
    `const o = {}; Object.defineProperty(o, "a1", { value: 3, enumerable: true });
     return fails(() => { o[key("a", 1)] = 4; }) * 10 + o.a1;`,
  ],
  "a frozen object": [
    TOOLS,
    `const o = Object.freeze({ a1: 3 }); return fails(() => { o[key("a", 1)] = 4; }) * 10 + fails(() => { o[key("b", 1)] = 4; }) * 100 + o.a1;`,
  ],
  "an object that takes no new key": [
    TOOLS,
    `const o = Object.preventExtensions({ a1: 3 }); o[key("a", 1)] = 4; return fails(() => { o[key("b", 1)] = 4; }) * 10 + o.a1;`,
  ],
  "a setter of its own": [
    TOOLS,
    `let seen = 0; const o = { set a1(v) { seen += v; }, get a1() { return 9; } }; o[key("a", 1)] = 4; o[key("a", 1)] += 2; return seen * 10 + o.a1;`,
  ],
  "an inherited setter": [
    TOOLS,
    `let seen = 0; const o = Object.create({ set a1(v) { seen += v; } }); o[key("a", 1)] = 4; return seen * 10 + Object.keys(o).length;`,
  ],
  "an inherited read-only property": [
    TOOLS,
    `const p = {}; Object.defineProperty(p, "a1", { value: 3 }); const o = Object.create(p);
     return fails(() => { o[key("a", 1)] = 4; }) * 10 + o.a1 + Object.keys(o).length * 100;`,
  ],
  "an inherited value": [
    TOOLS,
    `const p = { a1: 3 }; const o = Object.create(p); o[key("a", 1)] = 4; o[key("a", 1)] = 5; return o.a1 * 10 + p.a1;`,
  ],
  "a proxy": [
    TOOLS,
    `let log = 0; const o = new Proxy({}, { has() { log += 1; return false; }, set(t, k, v) { log += 100; t[k] = v; return true; },
       deleteProperty(t, k) { log += 10000; return delete t[k]; } });
     o[key("a", 1)] = 4; const r = o.a1; delete o[key("a", 1)]; return log + r;`,
  ],
  "Reflect.set": [
    TOOLS,
    `const o = { a1: 1 }; const t = {}; const a = Reflect.set(o, key("a", 1), 2) ? 1 : 0; const b = Reflect.set(o, key("a", 1), 3, t) ? 1 : 0;
     Object.freeze(o); const c = Reflect.set(o, key("a", 1), 9) ? 1 : 0; return o.a1 * 10000 + t.a1 * 1000 + a * 100 + b * 10 + c;`,
  ],
  "an array": [
    TOOLS,
    `const o = [1, 2]; o[key("", 1)] = 7; o[key("", 4)] = 8; o[key("x", 1)] = 9; o[key("len", "gth")] = 2; return o.length * 100 + o[1] * 10 + ${listed};`,
  ],
  "a typed array": [
    TOOLS,
    `const o = new Uint8Array(3); o[key("", 1)] = 260; o[key("", 7)] = 5; o[key("x", 1)] = 9; return o[1] * 10 + o.x1 + (key("", 7) in o ? 1 : 0);`,
  ],
  "a String object": [
    TOOLS,
    `const o = new String("abc"); return fails(() => { o[key("", 1)] = "x"; }) * 10 + (o[1] === "b" ? 1 : 2);`,
  ],
  "a function": [
    TOOLS,
    `const o = function f(a, b) {}; o[key("a", 1)] = 4; o[key("a", 1)] = 5; return fails(() => { o[key("len", "gth")] = 4; }) * 100 + o.a1 * 10 + o.length;`,
  ],
  "an object without a prototype": [
    TOOLS,
    `const o = Object.create(null); o[key("a", 1)] = 4; o[key("a", 1)] = 5; return o.a1 + ${listed};`,
  ],
  "an object as the key": [
    TOOLS,
    `let n = 0; const k = { toString() { n++; return "a1"; } }; const o = { a1: 1 }; o[k] = 2; const v = o[k]; return n * 10 + o.a1 + v;`,
  ],
  "a symbol as the key": [
    TOOLS,
    `const k = Symbol(); const o = {}; o[k] = 2; o[k] += 3; return o[k] + Object.keys(o).length * 10;`,
  ],
  "a deleted key made again": [
    TOOLS,
    `const o = {}; for (let i = 0; i < 9; i++) o[key("k", i)] = i; delete o[key("k", 2)]; o[key("k", 2)] = 5; delete o[key("k", 8)];
     return ${listed} + (delete o[key("no", 1)] ? 1 : 0);`,
  ],
  "a key that may not be deleted": [
    TOOLS,
    `const o = {}; Object.defineProperty(o, "a1", { value: 3 }); return fails(() => { delete o[key("a", 1)]; }) * 10 + o.a1;`,
  ],
  "few keys left of many": [
    TOOLS,
    `const o = {}; for (let i = 0; i < 400; i++) { o[key("k", i)] = i; if (i > 5) delete o[key("k", i - 5)]; } return ${listed};`,
  ],
  "integers among the keys": [
    TOOLS,
    `const o = {}; for (const k of ["b", "10", "a", "9", "-1", "01", "4294967294", "4294967295", "1.5", "0"]) o[k] = 1; return ${listed};`,
  ],
  "many integers among the keys": [
    TOOLS,
    `const o = {}; for (let i = 0; i < 90; i++) { o[key("k", i)] = i; o[(i * 37) % 91] = i; } return ${listed};`,
  ],
  "symbols among the keys": [
    TOOLS,
    `const [s, t] = [Symbol("s"), Symbol("t")]; const o = { [s]: 1, b: 2, [t]: 3, a: 4, 7: 5 }; const all = Reflect.ownKeys(o);
     return ${listed} + all.length * 10 + (all[3] === s ? 1 : 0) + (all[4] === t ? 2 : 0);`,
  ],
  "keys of a large literal": [
    TOOLS,
    `const o = { z: 1, y: 2, x: 3, w: 4, v: 5, u: 6, t: 7, s: 8, r: 9 }; o.a = 1; delete o.x; o.x = 2; return ${listed} + told(JSON.stringify(o));`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("objects as dictionaries on %s", (backend) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });

  // The realm holds only the built-in members the program spells: another one's name must not look absent.
  it.each([
    ["a read", `return typeof ({})[key("value", "Of")] === "function" ? 1 : 2;`],
    [
      "a read past a value",
      `const o = Object.create({ a: 1 }); return typeof o[key("value", "Of")] === "function" ? 1 : 2;`,
    ],
    ["a write of an accessor", `const o = {}; o[key("__pro", "to__")] = { a: 1 }; return o.a;`],
  ])("the name of a built-in member: %s", async (_name, body) => {
    const source = numberProgramSource([TOOLS, body]);
    const value = await buildNumberProgram(source, backend).then(
      (built) => built.value,
      (error: unknown) => {
        expect(error).toBeInstanceOf(WebAssembly.RuntimeError);
        return undefined;
      },
    );
    if (value !== undefined) expect(value).toBe(expectedNumber(source));
  });
});

// Most modules lose the difference between externref and anyref; one whose exceptions the host reads keeps it.
it("a module that gives its exceptions to the host is valid", async () => {
  const source = numberProgramSource([TOOLS, `const o = {}; o[key("a", 1)] = 2; return key("a", 1) in o ? o.a1 : 0;`]);
  const result = await compileMulti({ "main.js": source }, "main.js", {
    target: "standalone",
    exceptionKindExport: true,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.errors).toEqual([]);
  expect(WebAssembly.validate(result.binary as BufferSource)).toBe(true);
});
