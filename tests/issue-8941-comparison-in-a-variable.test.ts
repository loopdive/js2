// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8941: a variable that holds comparisons holds booleans, also where a loop writes it. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { compile } from "../src/index.js";
import { expected, runAll } from "./helpers/number-vector-programs.js";

/** What a function does with `c`, which is the comparison of the last pass by then. */
const USES = {
  "as a property": `return JSON.stringify({ c }) === '{"c":true}' ? 1 : 2;`,
  "as an array element": `return [c][0] === true ? 1 : 2;`,
  "compared with true": `return c === true ? 1 : 2;`,
  "beside its type": `return typeof c + c === "booleantrue" ? 1 : 2;`,
  "as the result": `return c;`,
  "in a sum": `return c + 1;`,
  "beside another boolean": `return c + c + (c + (n > 1));`,
  "beside null": `return c + null;`,
  "beside undefined": `let u; return Number.isNaN(c + u) ? 1 : 2;`,
  "beside a string": `return "a" + c === "atrue" ? 1 : 2;`,
  "added up": `let s = 0.5; for (let i = 0; i < 4; i++) { c = i > 1; s = s + c; } return s;`,
  "added up by +=": `let s = 0; for (let i = 0; i < 4; i++) { s += c; c = i > 1; } return s;`,
  "taken off by -=": `let s = 9; for (let i = 0; i < 4; i++) { s -= c; c = i > 1; } return s;`,
  "appended by +=": `let s = "a"; for (let i = 0; i < 2; i++) { c = i > 0; s += c; } return s === "afalsetrue" ? 1 : 2;`,
  "in bits": `return (c | 0) + ((c | 0) << 3);`,
  "from a variable of its own": `let d = n > 1; for (let i = 0; i < 3; i++) d = c; return d === true ? 1 : 2;`,
  "in a number that a loop writes": `let k = 5; for (let i = 0; i < 3; i++) { k = c | 0; c = k > 0; } return typeof c === "boolean" ? k : 9;`,
  "in an array that a loop fills": `const a = []; for (let i = 0; i < 3; i++) a.push(i < 2); return a[0] === true ? 1 : 2;`,
};
/** A sum with a boolean in it, which TypeScript types `any`, in a variable of its own. */
const SUMS = {
  "in a const": `const t = c + 5; return t;`,
  "of two booleans": `const t = (n > 1) + (n > 5); return t;`,
  "in a var": `var t = c + 5; return t;`,
  "in a let that is stored into": `let t = c + 5; t += c; t = t * 2; t++; return t;`,
  "in a let that holds a string later": `let t = c + 5; if (c) t = "abc"; return t === "abc" ? 1 : 2;`,
  "in a loop's counter": `let s = 0; for (let i = (n > 1) + 1; i < 5; i++) s += i; return s;`,
  "of a loop's pass": `let s = 0; for (let i = 0; i < 9; i++) { const t = (i > 3) + (i > 5); s += t; } return s;`,
  "in one arm": `const t = c ? c + 1 : 5; return t;`,
  "behind a comma": `const t = (0, c + 1); return t;`,
  "that a function captures": `const t = c + 1; const f = () => t + 1; return f();`,
  "that a function writes": `let t = c + 1; const f = () => { t = t + 2; }; f(); return t;`,
  "in a sum of its own": `const t = c + 1; const u = t + 1; const v = u + c; return v;`,
  "in a string": `const t = c + 1; return "" + t + c === "2true" ? 1 : 2;`,
  "asked for its type": `const t = c + 1; return typeof t === "number" ? t : 9;`,
};
const TARGETS = ["standalone", "linear"] as const;

describe.each([
  ["what a function does with it", USES],
  ["a sum with it", SUMS],
])("#8941 a comparison in a variable that a loop writes: %s", (_, uses) => {
  const programs = Object.entries(uses).map(([use, body], i) => {
    const text = `function f${i}(n) { let c = n > 1; for (let i = 0; i < n; i++) c = i >= 2; ${body} }`;
    return {
      use,
      entry: `run${i}`,
      text: `${text} export function run${i}() { return f${i}(3) === true ? 7 : +f${i}(3); }`,
    };
  });
  const source = programs.map(({ text }) => text).join("\n");
  it.each(TARGETS)("is right on %s", async (target) => {
    const byUse = (answers: readonly number[]) => Object.fromEntries(programs.map(({ use }, i) => [use, answers[i]]));
    const entries = programs.map(({ entry }) => entry);
    const { values } = await runAll(source, entries, target);
    expect(byUse(values)).toEqual(byUse(entries.map((entry) => expected(source, entry))));
  });
});

describe("#8941 a comparison as a number", () => {
  it.each(TARGETS)("is a number where TypeScript is told so on %s", async (target) => {
    const source = `export function run() {
      let s = 0;
      let c = false;
      for (let i = 0; i < 4; i++) { c = i > 1; s = s + (c as unknown as number); s += c as unknown as number; }
      return s;
    }`;
    expect((await runAll(source, ["run"], target)).values).toEqual([4]);
  });

  it.each([
    ["two comparisons", "return ((k * 1 < 1) + (k * 1 < 2)) | 0;"],
    ["a variable", "let h = 0; let c = 1 > 2; while (h < k) { h = (A[h & 3] + h + c) >>> 0; c = h > 5; } return h;"],
  ])("still is an i32 where bits are taken of %s", (_, body) => {
    const ir = annotateIr("main.js", `const A = new Int32Array(4); export function run(k) { ${body} }`);
    expect(ir).toContain("i32.add");
    expect(ir).not.toMatch(/f64\.add|js\.boolean\.box/);
  });

  it.each([
    ["+= of a missing element", "const a = [true]; let s = 0; s += a[1] as any; return s;", NaN],
    ["+= of a missing leaf", "const [, z] = [true]; let s = 0; s += z as any; return s;", NaN],
    ["+= of an element that is there", "const a = [true]; let s = 4; s += a[0] as any; return s;", 5],
    ["a cast comparison", "let s = 0; for (let i = 0; i < 4; i++) s = s + ((i > 1) as any); return s;", 2],
  ])("is right on the ordinary path: %s", async (_, body, value) => {
    const { success, binary } = await compile(`export function run(): number { ${body} }`, { target: "standalone" });
    expect(success).toBe(true);
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    expect((instance.exports.run as () => number)()).toBe(value);
  });

  it("still is an i32 there on the ordinary path", async () => {
    const source = "export function two(a, b) { return ((a < 1) + (b < 2)) | 0; }";
    const { success, wat } = await compile(source, { fileName: "main.js", allowJs: true, target: "standalone" });
    expect(success).toBe(true);
    const [, two] = wat.split("(func $two ");
    expect(two!.split("(func ")[0]).toMatch(/^(?!.*f64\.add).*i32\.add/s);
  });
});
