// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3760: a `for` counter lives in an `i32` slot only while every value it takes fits. Each program runs on the ordinary
 * pipeline, on the legacy lowering alone and on the Prepared pipeline against the JS engine. A counter that wraps may
 * never reach its bound, so every loop that could wrap also counts its iterations.
 */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/index.js";
import { detectI32LoopVar, readsAtInteger } from "../src/ir/analysis/loop-counter.js";
import { ts } from "../src/ts-api.js";
import { readBinaryAllFeatures } from "./helpers/binaryen-read.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watFunction } from "./helpers/wat-functions.js";

const LIMITED = "if (++s > 40) break;";
const big = "Number('3000000000')";

const PROGRAMS: Record<string, string> = {
  "a literal bound above int32": `let s = 0; for (let i = 0; i < 3000000000; i += 500000000) { ${LIMITED} } return s;`,
  "a step past int32 behind a bound inside it": `let s = 0; for (let i = 0; i < 2147483647; i += 2000000000) { ${LIMITED} } return s;`,
  "an inclusive bound at the int32 end": `let s = 0; for (let i = 2147483640; i <= 2147483647; i++) { ${LIMITED} } return s;`,
  "a bound below int32": `let s = 0; for (let i = 0; i > -3000000000; i -= 500000000) { ${LIMITED} } return s;`,
  "an unknown bound above int32": `let s = 0; const n = ${big}; for (let i = 0; i < n; i += 500000000) { ${LIMITED} } return s;`,
  "an unknown bound of NaN": `let s = 0; const n = Number('x'); for (let i = 0; i < n; i++) { ${LIMITED} } return s;`,
  "an unknown bound inside int32": `let s = 0; const n = Number('7'); for (let i = 0; i < n; i++) s += (i * 17) & 1023; return s;`,
  "an unknown fractional bound": `let s = 0; const n = Number('6.5'); for (let i = 0; i <= n; i++) s += i; return s;`,
  "an unknown bound that changes": `let s = 0; let n = Number('4'); for (let i = 0; i < n; i++) { if (i === 2) n = 8; s += i; } return s;`,
  "nested loops of which the inner one needs the general copy": `let s = 0; const n = Number('3'), m = ${big}; for (let i = 0; i < n; i++) for (let j = 0; j < m; j += 1000000000) s += j; return s;`,
  "leaving both copies": `let s = 0; const n = Number('9'); for (let i = 0; i < n; i++) { if (i === 1) continue; if (i === 5) break; s += i; } return s;`,
  "a body that adds a fraction": "let s = 0; for (let i = 0; i < 10; i++) { i += 0.5; s++; } return s;",
  "a body that assigns a fractional sum": "let s = 0; for (let i = 0; i < 10; i++) { i = i + 1.5; s++; } return s;",
  "a body that multiplies the counter": "let s = 0; for (let i = 1; i < 10; i++) { i *= 1.25; s++; } return s;",
  "a body that moves the counter past int32": `let s = 0; for (let i = 0; i < 10; i++) { if (s === 3) i += 4294967290; ${LIMITED} } return s;`,
  "a body that steps the counter": "let s = 0; for (let i = 0; i < 10; i++) { if (s % 2) i++; s += i; } return s;",
  "a name from outside that holds what a general copy stored": `let x = 0, s = 0; for (let k = 0; k < 2; k++) { const n = Number(k === 0 ? "3000000001" : "2"); for (let i = 0; i < n; i += 1000000000) { s += x >>> 1; x = i; } } return s;`,
  "a bound inside the loop around it": `let s = 0; const n = Number("3"); for (let i = 0; i < n; i++) { const p = i === 1 ? ${big} : 2; for (let k = 0; k < p; k += 1000000000) s += k + i; } return s;`,
  "a bitwise bound": `let s = 0; const n = Number("2147483647"); for (let i = 2147483640; i < (n | 0); i++) { ${LIMITED} } for (let i = 2147483640; i <= (n | 0); i++) { ${LIMITED} } return s;`,
  "a fractional remainder as the bound": `const n = Number("0.5"); let s = 0; for (let i = 0; i < (n + 1073741824) % 1073741825; i += 1073741824) { ${LIMITED} } return s;`,
  "a body that stores a fractional remainder": `const n = Number("2.5"); let s = 0, c = 0; for (let i = 0; i < n; i++) { if (c++ === 0) i = (n + 1073741824) % 1; s += i; } return s;`,
  "a body that stores -0":
    "let z = 0; for (let i = 0; i < 5; i++) { if (z === 0) { z = 1; i = -0 % 5; if (1 / i < 0) z = 2; } } return z;",
  "two loops of one var, one of them past int32": `let s = 0; const n = ${big}; for (var i = 0; i < n; i += 1000000000) s += i; for (var i = 0; i < 3; i++) s += (i * 2) | 0; return s;`,
  "a var counter read after its loop": `const n = ${big}; for (var i = 0; i < n; i += 1000000000); return i;`,
  "a var bound that changes":
    "let s = 0; var n = Number('4'); for (let i = 0; i < n; i++) { s += i; if (i === 1) n = 8; } return s;",
  "labels around both copies": `const a = [1, 2, 3, 4]; let s = 0; const n = Number('4'); outer: for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { if (j === 2) continue outer; if (i === 3) break outer; s = s * 3 + a[i] * a[j]; } return s;`,
  "a counted string append in the loop": `let s = 0; const n = Number('3'); for (let i = 0; i < n; i++) { let t = ""; for (let j = 0; j < 4; j++) t += "ab"; s += t.length; } return s;`,
  "an inner bound that a destructuring stores into": `let s = 0; const ns = [${big}]; for (let i = 0; i < 5; i++) { if (i === 0) [i] = ns; for (let j = 0; j < i; j += 1000000000) { ${LIMITED} } } return s;`,
  "a var counter past its last value as a bound": `let s = 0; for (var i = 0; i <= 1073741823; i += 1073741823); for (let j = 0; j <= i; j += 1000000000) { ${LIMITED} } return s;`,
  "an array length set past int32": `const a = [1, 2, 3]; a.length = 3000000000; let s = 0; for (let i = 0; i < a.length; i += 1000000000) { ${LIMITED} } return s;`,
  "an array length set past int32 in the loop": `const a = [1, 2, 3]; let s = 0; for (let i = 0; i < a.length; i += 1000000000) { if (i === 0) a.length = 3000000000; ${LIMITED} } return s;`,
  "an array length set past int32 through another name": `const a = [1, 2, 3], b = a; let s = 0; for (let i = 0; i < a.length; i += 1000000000) { b.length = 3000000000; ${LIMITED} } return s;`,
  "an array that grows in the loop over it":
    "const a = [1, 2, 3]; let s = 0; for (let i = 0; i < a.length; i++) { a[a.length] = i; if (a.length > 9) break; } for (let i = 0; i < a.length; i++) s = s * 3 + a[i]; return s;",
  "stores by the counter into two arrays":
    "const a = [1, 2, 3], b = [4, 5]; let s = 0; for (let i = 0; i < a.length; i++) { b[i] = a[i]; if (i < 2) a[i + 3] = 9; s = s * 5 + b[i]; } return s + a.length * 1000 + b.length;",
  "elements at a Number counter":
    "const a = [1, 2, 3], o = { n: 3 }; let s = 0; for (let i = 0; i < o.n; i++) { a[i]++; a[i] += i; for (let j = 0; j < o.n; j++) s = s * 3 + a[(i * j) % 3] + a[2 - j]; } return s;",
  "bounds written before and after the loop":
    'let n = 3, t = "ab"; const a = [1, 2, 3, 4, 5]; if (a.length > 4) n = 5; t = t + "cde"; let s = 0; for (let i = 0; i < n; i++) s = s * 3 + a[i]; n = 1; for (let i = 0; i < t.length; i++) s = s * 3 + t.charCodeAt(i); t = ""; return s + n + t.length;',
  "a bound that the loop writes":
    "let n = 3; const a = [1, 2, 3, 4, 5]; let s = 0; for (let i = 0; i < n; i++) { s = s * 7 + a[i]; if (i === 1) n = 5; } return s;",
  "a bound that a call in the loop writes":
    "let n = 3; const a = [1, 2, 3, 4, 5]; const f = () => { n = 5; return 1; }; let s = 0; for (let i = 0; i < n; i++) s = s * 7 + a[i] + f(); return s;",
  "a bound written to pass int32 after a loop": `const a = [1, 2, 3]; let n = 2, s = 0; for (let i = 0; i < n; i += 500000000) { if (i < 3) s += a[i]; ${LIMITED} } n = 3000000000; for (let i = 0; i < n; i += 500000000) { if (i < 3) s += a[i]; ${LIMITED} } return s;`,
  "a string bound that the body replaces":
    'let t = "abc"; let h = 0; for (let i = 0; i < t.length; i++) { if (i === 1) t = t + "xyz"; h = h * 7 + t.length + i; if (i > 20) break; } return h;',
  "a var counter stored into after its loop": "let s = 0; for (var i = 0; i < 4; i++) s += i; i += 0.5; return s + i;",
};

const names = Object.keys(PROGRAMS);
const functions = names.map((name, index) => `export function run${index}(): number { ${PROGRAMS[name]} }`).join("\n");
const inJs = names.map((name) => new Function(PROGRAMS[name]!)());

function start(binary: Uint8Array): Record<string, () => number> {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {});
  const exports = instance.exports as Record<string, () => number>;
  exports.__module_init?.();
  return exports;
}

function results(binary: Uint8Array): unknown[] {
  const exports = start(binary);
  return names.map((_, index) => exports[`run${index}`]!());
}

async function ordinary(source: string, options: { experimentalIR?: false } = {}) {
  const result = await compile(source, { fileName: "t.ts", target: "standalone", ...options });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  return result;
}

describe("#3760 the range of a for counter", () => {
  it("computes what JS computes on the ordinary pipeline", async () => {
    expect(results((await ordinary(functions)).binary)).toEqual(inJs);
  });

  it("computes what JS computes on the legacy lowering", async () => {
    expect(results((await ordinary(functions, { experimentalIR: false })).binary)).toEqual(inJs);
  });

  it("computes what JS computes on the Prepared pipeline", async () => {
    await yieldToRpc();
    const entries = names.map((_, index) => ({ name: `run${index}`, arity: 0 }));
    const untyped = functions.replaceAll("(): number", "()");
    const result = await compilePreparedBenchmark(typedEntryProgram(untyped, entries), { target: "standalone" });
    if (!result.ok) throw new Error(result.error);
    expect(results(result.binary)).toEqual(inJs);
  });

  it.each([
    [
      "a direct eval that stores into the counter",
      `export function run(): number { let c = 0; for (let i = 0; i < 5; i++) { eval("i += 0.5"); if (++c > 40) break; } return c; }`,
      4,
    ],
    [
      "a string that a body stores into a var counter",
      `function f(a: number[]): number { let s = 0; for (var i = 0; i < a.length; i++) { if (a[i] === 2) { (i as any) = "3"; s += typeof (i as any) === "string" ? 100 : 1; break; } s++; } return s; }
       export function run(): number { return f([1, 2, 3]); }`,
      101,
    ],
    [
      "a var counter in the frame of a generator",
      `function* g(n: number): Generator<number> { yield 1; let s = 0; for (var i = 0; i < 4; i++) s += i; for (var j = 0; j < n; j++) yield j; yield s; }
       export function run(): number { let s = 0; for (const x of g(3)) s = s * 7 + x; return s; }`,
      2470,
    ],
    [
      "a var counter that stores into the parameter of a catch",
      `function f(n: number): number { try { throw 2.5; } catch (i: any) { for (var i: any = 0; i < n; i++); return i; } }
       export function run(): number { return f(3); }`,
      3,
    ],
    [
      "a var counter that its body declares again",
      `function f(n: number): number { let s = 0; for (var i = 0; i < n; i++) { if (i > 5) { var i: number; } s += i; } return s; }
       export function run(): number { return f(3); }`,
      3,
    ],
    [
      "one strings array per tagged template",
      `const tag = (s: TemplateStringsArray): any => s;
       function f(n: number): any { let r: any; for (let i = 0; i < n; i++) { r = tag\`a\`; if (i >= 1) break; } return r; }
       export function run(): number { return f(3) === f(3000000000) ? 1 : 0; }`,
      1,
    ],
    [
      "an inner bound that no iteration reads in its temporal dead zone",
      `const b: number[] = [1, 2, 3, 4];
       function f(m: number): number { let s = 0; for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) s += b[j]; let n = m + 2; return s + n; }
       export function run(): number { return f(0); }`,
      2,
    ],
    [
      "the length of a string that is not there, in a branch that is not taken",
      `const b: number[] = [1, 2, 3, 4];
       function f(n: number, has: boolean): number { let t!: string; if (has) t = "abcd"; let s = 0;
         for (let i = 0; i < n + ((has ? t.length : 0) >> 1); i++) s = s * 3 + b[i]; return s; }
       export function run(): number { return f(2, false) * 1000 + f(1, true); }`,
      5018,
    ],
    [
      "the error of an operand in front of the length of a string that is not there",
      `const b: number[] = [1, 2, 3, 4]; const q: any = { valueOf() { throw new Error("x"); } };
       function f(t: string | undefined): number { let s = 0;
         try { for (let i = 0; i < (q >> 3) + t!.length; i++) s += b[i]; } catch (e) { s = 7; } return s; }
       export function run(): number { return f(["ab"][Number("5")]); }`,
      7,
    ],
  ])("keeps %s", async (_, source, expected) => {
    for (const options of [{}, { experimentalIR: false } as const]) {
      expect(start((await ordinary(source, options)).binary).run!()).toBe(expected);
    }
  });

  /** The number of loops in `run`, and its text. */
  async function loopsOf(body: string, options: { experimentalIR?: false }, parameters = "a: number[], n: number") {
    const { wat } = await ordinary(
      `export function run(${parameters}): number { let s = 0; ${body} return s; }`,
      options,
    );
    const start = wat.indexOf("(func $run ");
    const text = wat.slice(start, wat.indexOf("(func ", start + 6));
    return { count: text.split("(loop").length - 1, text };
  }

  it.each([{}, { experimentalIR: false } as const])("emits a loop twice where it pays (%o)", async (options) => {
    const count = async (body: string): Promise<number> => (await loopsOf(body, options)).count;
    expect(await count("for (let i = 0; i < n; i++) s += a[i];")).toBe(2);
    expect(await count("for (let i = 0; i < a.length; i++) a[i] = a[i] * 2;")).toBe(2);
    expect(await count("for (let i = 0; i < (n >> 2) + a.length; i++) s += a[i];")).toBe(2);
    expect(await count("for (let i = 0; i < n; i++) s += i;")).toBe(1);
    expect(await count("for (let i = 0; i < 9; i++) s += a[i];")).toBe(1);
    expect(await count("for (let i = 0; i < a.length; i++) { a.push(i); if (i > 9) break; }")).toBe(1);
    expect(await count("const b = [n]; b.push(n); for (let i = 0; i < b.length; i++) s += b[i];")).toBe(1);
    expect(await count("const b = [n]; b.length = n; for (let i = 0; i < b.length; i++) s += b[i];")).toBe(2);
    expect(await count("let m = n; if (n > 9) m = 9; for (let i = 0; i < m; i++) s += a[i];")).toBe(2);
    expect(await count("let m = n; for (let i = 0; i < m; i++) { s += a[i]; m = m - 1; }")).toBe(1);
    const nested = (limit: string): string => `for (let i = 0; i < n; i++) { const p = n + i;
      for (let j = 0; j < p; j++) { const q = ${limit};
        for (let k = 0; k < q; k++) s += a[k]; } }`;
    // One check of `p` proves `j` and `k`: `p + j` stays below 2^31. Twice `p` does not, so `k` has its own check.
    expect(await count(nested("p + j"))).toBe(5);
    expect(await count(nested("p + p + j"))).toBe(4);
  });

  // #8655: no code sets the `length` of a number vector (#8369), so a bound by it needs no check. The Prepared pipeline
  // lays out `d` and `b` as such vectors, but not `a`, and the last program has a vector and an array of one name.
  it.each([
    ["for (let i = 0; i < d.length; i++) s = (s * 3 + d[i]) % 1009;", 1, 1],
    ["for (let i = 0; d.length > i; i++) s = (s * 3 + d[i]) % 1009;", 1, 1],
    ["for (let i = 0; i < e.length; i++) s = (s * 3 + d[i]) % 1009;", 1, 1],
    ["for (let i = 0; i < d.length - 1; i++) s = (s * 3 + d[i + 1]) % 1009;", 1, 1],
    ["for (let i = 0; i < d.length + 1; i++) s = (s * 3 + (d[i] > 4 ? 1 : 2)) % 1009;", 1, 1],
    ["for (let i = 0; i <= d.length; i++) s = (s * 3 + (d[i] > 4 ? 1 : 2)) % 1009;", 1, 1],
    ["for (let i = 0; i > -d.length; i--) s = (s * 3 + d[8 + i]) % 1009;", 1, 1],
    ["for (let i = 0; i < d.length; i += 2) s = (s * 3 + d[i]) % 1009;", 1, 1],
    ["for (let i = 0; i < d.length; i++) { if (i < 5) d.push(i); s = (s * 3 + d[i]) % 1009; }", 1, 1],
    ["for (let i = 0; i < d.length; i++) for (let k = 0; k < 5; k++) s = (s * 3 + d[i] * b[k]) % 1009;", 2, 2],
    ["for (let i = 0; i < d.length; i++) for (let k = 0; k < b.length; k++) s = (s * 3 + d[i] * b[k]) % 1009;", 2, 2],
    // After its last iteration the counter is 2^30 - 1 + 2^29 at most, and in the next line 2^31.
    ["for (let i = 0; i < d.length; i += 536870912) s = (s * 3 + d[i]) % 1009;", 1, 1],
    ["for (let i = 0; i <= d.length; i += 1073741824) s = (s * 3 + (d[i] > 4 ? 1 : 2)) % 1009;", 1, 0],
    ["for (let i = d.length - 1; i >= 0; i--) s = (s * 3 + d[i]) % 1009;", 1, 0],
    ["for (let i = 0; i < Math.min(s + 4, d.length); i++) s = (s * 3 + d[i]) % 1009;", 1, 0],
    [`for (let i = 0; i < a.length; i += 1000000000) { if (a[i] === 7) s += 3; ${LIMITED} }`, 1, 0],
    [`for (let i = 0; i < d.length; i++) for (let k = 0; k < a.length; k += 1000000000) { ${LIMITED} }`, 2, 1],
    [
      `for (let k = 0; k < a.length; k += 1000000000) { for (let i = 0; i < d.length; i++) s += d[i] & 1; ${LIMITED} }`,
      2,
      1,
    ],
    [
      `{ const m = []; m.push(3); s += m[0]; } for (let i = 0; i < m.length; i += 1000000000) { if (m[i] === 7) s += 3; ${LIMITED} }`,
      1,
      0,
      "const m = [7]; m.length = 4294967295;",
    ],
  ])("emits the loops over a number vector once: %s", async (loop, count, int32Counters, module = "") => {
    await yieldToRpc();
    const fill = "for (let i = 0; i < 9; i++) d[i] = i * 2; for (let i = 0; i < 5; i++) b[i] = i;";
    const body = `const d = [], b = [], a = [7]; a.length = 4294967295; ${fill} const e = d; let s = 1; ${loop} return s;`;
    const program = typedEntryProgram(`${module} export function run() { ${body} }`, [{ name: "run", arity: 0 }]);
    const result = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!result.ok) throw new Error(result.error);
    expect(start(result.binary).run!()).toBe(new Function(`${module} { ${body} }`)());

    const parsed = readBinaryAllFeatures(result.binary);
    const text = watFunction(parsed.emitText(), "run").replace(/\s+/g, " ").replaceAll(" )", ")");
    parsed.dispose();
    const int32Steps = text.match(
      /\(local\.set (\$\d+) \(i32\.(add|sub) \(local\.get \1\) \(i32\.const -?\d+\)\)\) \(br /g,
    );
    const fills = 2;
    expect(text.split("(loop ").length - 1 - fills).toBe(count);
    expect((int32Steps?.length ?? 0) - fills).toBe(int32Counters);
  });

  it.each([{}, { experimentalIR: false } as const])("copies only so much of a function (%o)", async (options) => {
    const loops = 60;
    const { count } = await loopsOf("for (let i = 0; i < n; i++) a[i] = a[i] * 0.5;".repeat(loops), options);
    expect(count).toBeGreaterThan(loops);
    expect(count).toBeLessThan(loops + 12);
  });

  const part = (step: string): string =>
    `export function part(n: number): number { let t = 0; for (let i = 0; i < 10; i++) { ${step}; t = (t + 1) | 0; } return t; }`;

  it.each([
    ["a sum", "i = i + n", (i: number, n: number) => i + n],
    ["+=", "i += n", (i: number, n: number) => i + n],
    ["-=", "i -= -n", (i: number, n: number) => i + n],
  ])("a body that stores %s of an unknown number", async (_, step, next) => {
    for (const options of [{}, { experimentalIR: false } as const]) {
      const { exports } = new WebAssembly.Instance(
        new WebAssembly.Module((await ordinary(part(step), options)).binary as BufferSource),
        {},
      );
      for (const n of [0.5, 0.25, 0.1, 1.5]) {
        let turns = 0;
        for (let i = 0; i < 10; i++, turns++) i = next(i, n);
        expect((exports.part as (n: number) => number)(n)).toBe(turns);
      }
    }
  });

  it.each([{}, { experimentalIR: false } as const])("keeps an int32 counter below a string (%o)", async (options) => {
    const { count, text } = await loopsOf("for (let i = 0; i < t.length; i++) s ^= i;", options, "t: string");
    expect(count).toBe(1);
    expect(text).toContain("i32.add");
    expect(text).not.toContain("f64.add");
  });

  it.each([{}, { experimentalIR: false } as const])("reads a string built before the loop (%o)", async (options) => {
    const build = 'let t = "ab"; if (n > 1) t = t + "c"; let h = 0;';
    const loop = "for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; s = h;";
    const { count, text } = await loopsOf(`${build} ${loop}`, options, "n: number");
    expect(count).toBe(1);
    expect(text).toContain("i32.mul");
    expect(text).not.toMatch(/f64\.(add|mul)/);
  });

  const list = (count: number, text: (index: number) => string, separator: string): string =>
    Array.from({ length: count }, (_, index) => text(index)).join(separator);

  // Two questions per level would be 2^60 of them.
  it.each([
    ["operands", `for (let i = 0; i < (${list(60, (k) => `p${k}`, " ^ ")}); i++) use(i);`, undefined],
    [
      "constants",
      `const c0 = f(); ${list(60, (k) => `const c${k + 1} = c${k} + c${k};`, " ")} for (let i = 0; i < c60; i++) use(i);`,
      undefined,
    ],
  ])("asks once for each of many %s", (_, source, range) => {
    const file = ts.createSourceFile("t.ts", source, ts.ScriptTarget.Latest, true);
    expect(detectI32LoopVar(file.statements.at(-1) as ts.ForStatement) ?? undefined).toBe(range);
  });

  it("gives up on a long chain of constants before the stack ends", () => {
    const chain = `const c0 = 1; ${list(9000, (k) => `const c${k + 1} = c${k} - 1;`, " ")}`;
    const file = ts.createSourceFile(
      "t.ts",
      `${chain} for (let i = 0; i < c9000; i++) use(i);`,
      ts.ScriptTarget.Latest,
      true,
    );
    expect(detectI32LoopVar(file.statements.at(-1) as ts.ForStatement)).toBeNull();
  });

  const huge = list(20, () => "9007199254740991", " * ");

  it.each([
    ["i * j + 1", true],
    ["2 - i", true],
    ["i / 2", false],
    ["i * 1e308 - i * 1e308", false],
    [`${huge} * i - ${huge} * i`, false],
  ])("a[%s] is read at an integer: %s", (index, isInteger) => {
    const source = `for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) a[${index}];`;
    const file = ts.createSourceFile("t.ts", source, ts.ScriptTarget.Latest, true);
    let access: ts.Node = file;
    while (!ts.isElementAccessExpression(access)) {
      access = ts.isForStatement(access) ? access.statement : ts.forEachChild(access, (child) => child)!;
    }
    expect(readsAtInteger(access)).toBe(isInteger);
  });

  it.each([
    ["for (let i = 0; i < 2147483647; i++) use(i);", { min: 0, max: 2147483647 }],
    ["for (let i = 0; i <= 2147483647; i++) use(i);", undefined],
    ["for (let i = 0; i < a.length; i += 4) use(i);", undefined],
    ['const t = "ab"; for (let i = 0; i < t.length; i += 4) use(i);', { min: 0, max: 2 ** 30 + 3 }],
    ["let t: string = f(); t = f(); for (let i = 0; i < t.length; i++) use(i);", { min: 0, max: 2 ** 30 }],
    ['let t = "ab"; t = f(); for (let i = 0; i < t.length; i++) use(i);', undefined],
    ...[
      ["const a = [1, 2]; a.push(3); use(a[0]);", { min: 0, max: 2 ** 30 }],
      ["const a = [1, 2] as number[]; const f = () => o.a + a[1];", { min: 0, max: 2 ** 30 }],
      ["const a = [1, ...b];", undefined],
      ["let a = [1]; a = b;", undefined],
      ["const a = [1]; a.length = 3e9;", undefined],
      ["const a = [1]; [a.length] = [3e9];", undefined],
      ["const a = [1]; a[n] = 2;", undefined],
      ["const a = [1]; for (a[n] of b);", undefined],
      ["const a = [1]; use(a);", undefined],
      ["const a = [f]; use(a[0]);", { min: 0, max: 2 ** 30 }],
      ["const a = [f]; (a[0]!)();", undefined],
      ["const a = [f]; a[0]`x`;", undefined],
      ["const a = [1]; use({ a });", undefined],
      ["const a = [1]; const { push } = a;", undefined],
      ["const a = [1]; a.push = f;", undefined],
      ["const a = [1]; a.reverse();", undefined],
      ["const a = [1]; eval(code);", undefined],
      ["const a = [1]; Array.prototype.push = f; a.push(2);", undefined],
      ["const a = [1]; Object.defineProperty(Object.prototype, '9', { get: f }); use(a[9]);", undefined],
      ["const a = [1]; Object.getPrototypeOf([]).push = f; a.push(2);", undefined],
    ].map(([before, range]) => [`{ ${before} for (let i = 0; i < a.length; i++) use(i); }`, range] as const),
    ["const a = [1]; for (let i = 0; i < a.length; i++) use(i);", undefined],
    ["for (let i = 0; i < n; i++) use(i);", undefined],
    ["for (let i = 9; i >= 0; i--) use(i);", { min: -1, max: 9 }],
    ["for (let i = 0; i < 9; i++) { i += 2; }", { min: 0, max: 11 }],
    ["for (let i = 0; i < 9; i++) { while (use(i)) i++; }", undefined],
    ["for (let i = 0; i < 9; i++) { use(() => i++); }", undefined],
    ["for (let i = 0; i < 9; i++) { i -= 2; }", undefined],
    ["for (let i = 0; i < 9; i++) eval(code);", undefined],
    ["for (let i = 0; i < (n | 0); i++) use(i);", { min: 0, max: 2147483647 }],
    ["for (let i = 0; i <= n >> 1; i++) use(i);", { min: 0, max: 1073741824 }],
    ["for (let i = 0; i < (m | n); i++) use(i);", undefined],
    ["for (let i = 0; i < n >>> 0; i++) use(i);", undefined],
  ])("%s", (source, range) => {
    const file = ts.createSourceFile("t.ts", source, ts.ScriptTarget.Latest, true);
    const last = file.statements.at(-1)!;
    const counter = detectI32LoopVar((ts.isBlock(last) ? last.statements.at(-1) : last) as ts.ForStatement);
    expect(counter ? { min: counter.min, max: counter.max } : undefined).toEqual(range);
  });

  it.each([
    ["integers", "for (let i = 0; i < 3; i++) for (let j = 0; j < i; j++) use(j);", { min: 0, max: 2 }],
    // `i` may be 2.5, and then `j` ends at 3.
    [
      "a fraction in the bound",
      "for (let i = n % 1; i < 3; i++) for (let j = 0; j < i; j++) use(j);",
      { min: 0, max: 3 },
    ],
    [
      "eval next to the loop",
      "for (let i = 0; i < 3; i++) { for (let j = 0; j < i; j++) use(j); eval(code); }",
      undefined,
    ],
  ])("a counter bounded by another counter: %s", (_, source, range) => {
    const file = ts.createSourceFile("t.ts", `for (let n = 0; n < 9; n++) { ${source} }`, ts.ScriptTarget.Latest, true);
    const loops: ts.ForStatement[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isForStatement(node)) loops.push(node);
      ts.forEachChild(node, visit);
    };
    visit(file);
    const counter = detectI32LoopVar(loops.at(-1)!);
    expect(counter ? { min: counter.min, max: counter.max } : undefined).toEqual(range);
  });
});
