// Copyright (c) 2026 Thomas Tränkler. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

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
  [`function f() { let y = 1; y = function () {}; return y; } console.log(typeof f());`, "function"],
  [`function f() { let y = 1; y = null; return y; } console.log(typeof f());`, "object"],
  [
    `${STRING_RESULTS["function declaration"]![0]} switch (typeof f()) { case "string": console.log("s"); break; default: console.log("other"); }`,
    "s",
  ],
];

async function run(source: string, target: "standalone" | "wasi"): Promise<string> {
  const result = await compile(source, {
    fileName: "input.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    target,
  });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  let output = "";
  let memory: WebAssembly.Memory;
  const fd_write = (_fd: number, iovs: number, count: number, written: number) => {
    const view = new DataView(memory.buffer);
    let total = 0;
    for (let i = 0; i < count; i++) {
      const length = view.getUint32(iovs + i * 8 + 4, true);
      output += Buffer.from(memory.buffer, view.getUint32(iovs + i * 8, true), length).toString();
      total += length;
    }
    view.setUint32(written, total, true);
    return 0;
  };
  const imports = target === "wasi" ? { wasi_snapshot_preview1: { fd_write, proc_exit() {} } } : {};
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, imports);
  const exports = instance.exports as Record<string, any>;
  memory = exports.memory;
  (exports.__module_init ?? exports._start)?.();
  const units = target === "standalone" ? (exports.__stdout_prepare?.() ?? 0) : 0;
  for (let i = 0; i < units; i++) output += String.fromCharCode(exports.__stdout_char(i) & 0xffff);
  return output.trim();
}

describe("#8524 a result slot holds the retyped value the function returns", () => {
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
});
