// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10685: one check in front of a loop answers all tests whether an array has an element, so that the loop gets vectors
 * and threads. Each loop runs against the same source in the JS engine, also where the check fails.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { describeDivision } from "./helpers/threaded-programs.js";
import { watFunctionVersions } from "./helpers/wat-functions.js";

const LOOPS: Record<string, string> = {
  "one counter": "for (let i = 0; i < n; i++) b[i] = a[i] * 0.5 + b[i];",
  "an inclusive bound": "for (let i = 1; i <= n; i++) b[i - 1] = a[i] * 2;",
  "a grid without its border":
    "for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) b[y * n + x] = (a[(y - 1) * n + x] + a[y * n + x + 1]) * 0.5;",
  "a grid that is changed in place":
    "for (let y = 0; y < n; y++) for (let x = 0; x < m; x++) b[y * m + x] = b[y * m + x] + a[y * m + x];",
};

/** Loops that no check can answer for, or that vectors would change. */
const PLAIN: Record<string, string> = {
  "a test that only some passes get to": "for (let i = 0; i < n; i++) { if (i > 2) b[i] = a[i - 3]; else b[i] = 1; }",
  "an index from an array": "for (let i = 0; i < n; i++) b[a[i] | 0] = i;",
  "a jump out of the loop": "for (let i = 0; i < n; i++) { if (a[i] > 5) break; b[i] = 2; }",
  "the element before": "for (let i = 1; i < n; i++) b[i] = b[i - 1] * 0.5 + a[i];",
  "a width of any sign": "for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) b[y * m + x] = b[x * m + y] + y;",
  "a loop inside whose end is an element":
    "for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < a[i]; k++) s += k; b[i] = s; }",
};

const ALL = Object.entries({ ...LOOPS, ...PLAIN });
const SOURCE = `${ALL.map(([, loop], at) => `function loop${at}(a, b, n, m) { ${loop} }`).join("\n")}
/** @param {number} at @param {number} n @param {number} m @param {number} same @returns {number} */
export function run(at, n, m, same) {
  const a = new Float64Array(41), c = new Float64Array(40);
  for (let i = 0; i < 41; i++) a[i] = (i * 5) % 9;
  for (let i = 0; i < 40; i++) c[i] = i % 7;
  ${ALL.map((_, at) => `if (at === ${at}) { if (same) loop${at}(a, a, n, m); else loop${at}(a, c, n, m); }`).join("\n")}
  let h = 1;
  for (let i = 0; i < 40; i++) h = (h * 31 + a[i] * 8 + c[i] * 16) % 1000003;
  return h;
}`;

describe("#10685 one check for all elements of a loop", () => {
  type Run = (...numbers: number[]) => number;
  let run: Run;
  let inNode: Run;
  let wat: string;
  beforeAll(async () => {
    const result = await compile(SOURCE, { fileName: "main.js", allowJs: true, target: "linear", emitWat: true });
    if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    run = instance.exports.run as Run;
    wat = result.wat;
    ({ run: inNode } = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(SOURCE)}`));
  }, 60_000);

  it.each(ALL.map(([name], at) => [name, at] as const))("%s", (name, at) => {
    for (const n of [0, -0, 1, 2, 3, 6, 7, 39, 40, 41, 42, 5.5, -3, NaN])
      for (const m of [3, 5, 0, -1, 2.5])
        for (const same of [0, 1]) expect(run(at, n, m, same), `${n}, ${m}, ${same}`).toBe(inNode(at, n, m, same));
    expect(/v128\.store/.test(watFunctionVersions(wat, `loop${at}`))).toBe(name in LOOPS);
  });
});

/** Functions that get their arrays and sizes, so that nothing about them is known in front of the run. */
const COMMON = `
  const N = 240;
  function filled(by) { const a = new Float64Array(N * N); for (let i = 0; i < a.length; i++) a[i] = (i * by) % 101; return a; }
  const A = filled(7), B = filled(13);
  let side = N;
  export function grow() { side = side + 1; }
  function hash(a) { let h = 7; for (let i = 0; i < a.length; i++) h = (h * 31 + a[i] * 8) % 1000003; return h; }
  function smooth(out, from, n) { for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) out[y * n + x] = from[(y - 1) * n + x] + from[(y + 1) * n + x]; }
  function scale(out, from, n) { for (let i = 0; i < n; i++) out[i] = from[i] * 1.5; }`;
const both = (call: string): string => `${call} return hash(A) + hash(B);`;

describeDivision(
  "#10685 on several threads",
  COMMON,
  {
    "a grid": both("smooth(A, B, side);"),
    "a row": both("scale(A, B, side * N);"),
    // The check fails. The threads then share the loop that has its tests.
    "past the end": both("scale(A, B, side * N + 1);"),
  },
  { "a grid onto itself": both("smooth(A, A, side);") },
);
