// Copyright (c) 2026 Thomas Tränkler. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildWasiPolyfill } from "../src/runtime.js";

const RETYPED = `let y = 1; y = "one"; return y;`;

const STRING_RESULTS: Record<string, [declaration: string, read: string]> = {
  "function declaration": [`function f() { ${RETYPED} }`, "f()"],
  "nested function": [`function g() { function f() { ${RETYPED} } return f(); }`, "g()"],
  "nested function called before its declaration": [`function g() { return f(); function f() { ${RETYPED} } }`, "g()"],
  "arrow function": [`const f = () => { ${RETYPED} };`, "f()"],
  "function expression": [`var f = function () { ${RETYPED} };`, "f()"],
  "inline call": ["", `(function () { ${RETYPED} })()`],
  "object method": [`var o = { m() { ${RETYPED} } };`, "o.m()"],
  "class method": [`class A { m() { ${RETYPED} } }`, "new A().m()"],
  "static method": [`class A { static m() { ${RETYPED} } }`, "A.m()"],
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

/** A function that may return another type but does not: right with the slot of the inferred type, which callers expect. */
const MAYBE = `let y = x * 2; if (x > 99) y = "big"; return y;`;

const UNCHANGED: [program: string, expected: string][] = [
  [`console.log([1, 2, 3].map((x) => { ${MAYBE} }).join());`, "2,4,6"],
  [
    `console.log(["b", "a"].map((s) => { let y = s.trim(); if (s === "z") y = null; return y; }).sort().join("|"));`,
    "a|b",
  ],
  [`function g() { function h(x) { ${MAYBE} } return [1, 2].map(h).join(); } console.log(g());`, "2,4"],
  [`let f = () => 1; f = () => { let x = 1; ${MAYBE} }; console.log(f());`, "2"],
  [
    `function mk(k) { if (k) return (x) => { ${MAYBE} }; return (x) => 0; } console.log(mk(1)(1) + 1, mk(0)(1) + 1);`,
    "3 1",
  ],
  [`const h = [(x) => 2, (x) => { ${MAYBE} }]; for (let i = 0; i < 2; i++) console.log(h[i](2) + 1);`, "3\n5"],
  [`function g() { return h; function h(x) { ${MAYBE} } } console.log(g()(2) + 1);`, "5"],
  [
    `function g() { function h(x) { ${MAYBE} } const o = { h, k: h }; return o.h(2) + o.k(3); } console.log(g());`,
    "10",
  ],
  [
    `class A { get v() { let y = 4; if (this === 3) y = "big"; return y; } }
     class B extends A { r() { return super.v; } } console.log(new B().r() * 2);`,
    "8",
  ],
  [`const f = function g(x) { const h = g; if (x === 1) return h(2); ${MAYBE} }; console.log(f(1) + 1);`, "5"],
  [
    `class A { get v() { let y = 4; if (this === 3) y = "big"; return y; } set v(x) { this.q = x; } }
     const a = new A(); a.v += 2; console.log(a.q); ++a.v; console.log(a.q);`,
    "6\n5",
  ],
  [
    `class M { toString() { let r = 5; if (this === 0) r = "free"; return r; } }
     class N extends M { "toString"() { return super.toString(); } }
     const m = new M(); console.log(\`cost: \${m}\`, String(m), \`\${new N()}\`);`,
    "cost: 5 5 5",
  ],
  [
    `class A { [Symbol.toPrimitive](h) { let y = 7; if (h === "x") y = null; return y; } }
     const a = new A(); console.log(String(a), \`\${a}\`, +a);`,
    "7 7 7",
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
  const fd_write = (_fd: number, iovs: number, count: number, written: number) => {
    const { buffer } = exports.memory;
    const view = new DataView(buffer);
    let total = 0;
    for (let i = 0; i < count; i++) {
      const length = view.getUint32(iovs + i * 8 + 4, true);
      output += Buffer.from(buffer, view.getUint32(iovs + i * 8, true), length).toString();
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

  it.each(UNCHANGED)("keeps the slot that other callers expect: %s", async (program, expected) => {
    expect(await run(program, "standalone")).toBe(expected);
  });

  it("keeps the slot on WASI, whose printer does not know a dynamic value", async () => {
    expect(await run(`const f = (x) => { ${MAYBE} }; console.log(f(2));`, "wasi")).toBe("4");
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
