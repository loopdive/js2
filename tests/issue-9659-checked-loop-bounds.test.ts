// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9659) Which loops run in two copies by a check of their bounds, and that both answer what the JS engine does. */
import { describe, expect, it } from "vitest";
import { isWrittenFirst, seesLoop } from "../src/ir/analysis/loop-slots.js";
import type { IrLoop, SlotDef } from "../src/ir/analysis/slot-ssa.js";
import type { IrInstrSlotWrite } from "../src/ir/core/nodes.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { watFunction } from "./helpers/wat-functions.js";

/** An array that the compiler knows nothing of. */
const LIST = `function list(n: any): any { const all = JSON.parse("[1.5]"); for (let i = 1; i < n * 30; i++) all.push(i % 7); return all; }`;

const OPTIONS = {
  target: "standalone",
  fileName: "loop-bounds.ts",
  emitWat: true,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as const;

async function compiled(
  body: string,
  options?: { prefer: "compact" },
): Promise<{ run: (n: number) => unknown; wat: string }> {
  const result = await compile(`${LIST} export function run(n: number): number { ${body} }`, {
    ...OPTIONS,
    ...options,
  });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return { run: instance.exports.run as (n: number) => unknown, wat: result.wat };
}

/** Whether a program asks if a bound is finite, or if it is a whole number. The two limits are in no source below. */
const checkIn = (wat: string): "finite" | "whole" | undefined =>
  /f64\.const 1073741824\b/.test(wat) ? "finite" : /i32\.const 16383\b/.test(wat) ? "whole" : undefined;

const ITEMS = "const a = [3, 1, 4, 1, 5, 9, 2, 6]; let s = 0;";
/** A number that differs in each pass of a loop, for all that the compiler knows. So only the loops in that one are checked. */
const ANEW = `+("" + n)`;
const BOUNDS = [0, -0, 1, 3, 7.5, 8, -4, NaN];

const inJs = (body: string, n: number): unknown => new Function("n", `${LIST.replaceAll(": any", "")} ${body}`)(n);

describe("#9659 a loop is checked in front", () => {
  it.each<[string, string, ReturnType<typeof checkIn>]>([
    ["a masked counter", `${ITEMS} for (let i = 0; i < n; i++) s += a[i & 7]; return s;`, "finite"],
    ["an element", `${ITEMS} for (let i = 0; i < n; i++) { if (i < 8) s += a[i]; } return s;`, "finite"],
    ["`while`", `${ITEMS} let i = 0; while (i < n) { s += a[i] | 0; i++; } return s + i;`, "finite"],
    ["a computed bound", `${ITEMS} for (let i = 0; i < n / 2; i++) s += a[i * 2] | 0; return s;`, "finite"],
    ["counting down", `${ITEMS} for (let i = 0; i > -n; i--) s += a[7 + i] | 0; return s;`, "finite"],
    [
      "a nest",
      `${ITEMS} for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) s += a[i + j] | 0; return s;`,
      "finite",
    ],
    [
      "a bound that changes",
      `${ITEMS} let m = n; for (let i = 0; i < m; i++) { s += a[i] | 0; m -= 0.5; } return s;`,
      undefined,
    ],
    [
      "a sum that is read behind a `try`",
      `${ITEMS} try { for (let i = 0; i < n; i++) s += a[i] | 0; if (s < 0) throw 1; } catch { return -1; } return s;`,
      "finite",
    ],
    ["a square below the bound", `${ITEMS} for (let i = 0; i * i < n; i++) s += a[i] | 0; return s;`, "finite"],
    ["`do`", `${ITEMS} let i = 0; do { s += a[i] | 0; i++; } while (i < n); return s;`, undefined],
    ["no index", `let s = 0; for (let i = 0; i < n; i++) s += i / 3; return s;`, undefined],
    [
      "an index of two dimensions",
      `${ITEMS} for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) s += a[y * n + x] | 0; return s;`,
      "whole",
    ],
    [
      "an index of two dimensions in a variable",
      `${ITEMS} for (let y = 0; y < 3; y++) { const row = y * n; for (let x = 0; x < n; x++) s += a[(row + x) * 2 + 1] | 0; s += 1 / n; } return s;`,
      "whole",
    ],
    [
      "an index of two dimensions with a row of fixed length",
      `const a = list(20); let s = 0; for (let y = 0; y < n; y++) for (let x = 0; x < 2; x++) s += a[y * 30 + x] * 2; return s;`,
      "whole",
    ],
    [
      "an index of one dimension and one of two",
      `${ITEMS} for (let i = 0; i < n; i++) s += a[i & 7] + (a[i * n] | 0); return s;`,
      "whole",
    ],
    [
      "a grid without its border",
      `${ITEMS} for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) s += a[(y - 1) * n + x] | 0; return s;`,
      "whole",
    ],
    [
      "a grid whose index is read twice",
      `${ITEMS} for (let y = 1; y < n - 1; y++) for (let x = 0; x < 3; x++) { const at = y * n + x; s += a[at] | 0; s += at; } return s;`,
      "whole",
    ],
    [
      // (#10681) A check for small sizes would fail for many passes, and leave no integer at all.
      "an element and one at a stride",
      `const a = list(20); let s = 0; for (let i = 0; i < n * 5000; i++) s += (a[i] | 0) + (a[i * n] | 0); return s;`,
      "finite",
    ],
    [
      "a second bound that changes",
      `${ITEMS} let q = 3; for (let i = 0; i < n * q; i++) { s += a[i] | 0; q -= 0.5; } return s;`,
      undefined,
    ],
  ])("%s", async (_name, body, check) => {
    const { run, wat } = await compiled(body);
    for (const n of BOUNDS) expect(run(n)).toBe(inJs(body, n));
    expect(checkIn(wat)).toBe(check);
  });

  it.each<[string, string]>([
    [
      "a variable that each pass writes first",
      `${ITEMS} let k = 5; for (let i = 0; i < n; i++) { k = 0; s += a[i] | 0; } return s + k * 100;`,
    ],
    [
      "a variable behind a way out to a loop around it",
      `${ITEMS} let k = 5; outer: for (let r = 0; r < 3; r++) { for (let i = 0; i < n; i++) { k = i + r; s += a[i] | 0; if (s > 9) continue outer; } k += 50; } return s + k * 100;`,
    ],
    [
      "a variable that a handler reads",
      `${ITEMS} let k = 5; try { for (let i = 0; i < n; i++) { k = i; s += a[i] | 0; if (i > 2) JSON.parse("{"); } } catch { s += 1000; } return s + k * 100;`,
    ],
    [
      "a variable that a `finally` writes on the way out",
      `${ITEMS} let k = 1; b: { for (let i = 0; i < n; i++) { try { s += a[i & 7]; if (a[i & 7] === 4) break b; } finally { k = i + 50; } } s += 1000; } return s * 1000 + k;`,
    ],
    [
      "a counter that a `finally` raises on the way out",
      `${ITEMS} let i = 0; b: { for (; i < n; i++) { try { s += a[i & 7]; if (i > 1) break b; } finally { i += 1; } } s += 1000; } return s * 1000 + i;`,
    ],
    [
      "a variable that only the next run of the loop reads",
      `${ITEMS} let k = 0; for (let r = 0; r < 3; r++) { const m = ${ANEW}; for (let i = 0; i < m; i++) { s += a[i & 7] * k; k++; } } return s;`,
    ],
    [
      "such a variable when the loop throws",
      `${ITEMS} let k = 0; for (let r = 0; r < 3; r++) { const m = ${ANEW}; try { for (let i = 0; i < m; i++) { s += a[i & 7] * k; k++; if (i > 1) JSON.parse("{"); } } catch { s += 1000; } } return s;`,
    ],
    [
      "a variable behind a jump out of the loop alone",
      `${ITEMS} let k = 5; outer: for (let r = 0; r < 3; r++) { const m = ${ANEW}; for (let i = 0; i < m; i++) { k = i + r; s += a[i & 7]; if (s > 9) continue outer; } k += 50; } return s + k * 100;`,
    ],
    [
      "a number that the condition and the code behind it compute",
      `${ITEMS} const m = ${ANEW}; for (let i = 0; m * 3 + 1 !== s && i < n; i++) s += a[i & 7]; return s + (m * 3 + 1);`,
    ],
    [
      "a number of the condition that the program returns",
      `${ITEMS} const m = ${ANEW}; for (let i = 0; m * 3 + 1 !== s && i < n; i++) s += a[i & 7]; return m * 3 + 1;`,
    ],
    [
      "a value of the condition behind the loop",
      `${ITEMS} const m = 4; const h = n / 2; for (let i = 0; i < n * 3; i += 2) { for (let j = 0; j < h; j++) s += a[j] | 0; } for (let i = 0; i < n * 3; i++) s++; return s + m;`,
    ],
    [
      "a counter that runs on behind the loop",
      `${ITEMS} let i = 0; for (; i < n; i++) s += a[i] | 0; for (; i < 8; i++) s += 100 * a[i]; return s;`,
    ],
  ])("keeps %s", async (_name, body) => {
    const { run } = await compiled(body);
    for (const n of BOUNDS) expect(run(n)).toBe(inJs(body, n));
  });

  it.each<[string, string]>([
    ["a number that the counter only differs from", `for (let i = 0; i < n && i !== m; i++) s += a[i & 7];`],
    [
      "the limit of a variable that the loop does not write",
      `let k = 0; while (k < m) k++; for (let i = 0; i < n && k > m - 1; i++) s += a[i & 7];`,
    ],
    [
      "a bound that takes many steps to compute",
      `for (let i = 0; i < n; i++) { s += a[i] | 0; for (let j = 0; j < (m * 3 + 1) * (m * 5 - 2) * (m * 7 - 4) * (m * 9 + 5) - 40; j += 9000) s += 0.5; }`,
    ],
  ])("does not ask for %s", async (_name, loop) => {
    const body = `${ITEMS} const m = ${ANEW}; ${loop} return s;`;
    const { run, wat } = await compiled(body);
    expect(watFunction(wat, "run").match(/f64\.abs/g)).toHaveLength(1);
    for (const n of BOUNDS) expect(run(n)).toBe(inJs(body, n));
  });

  it("checks an offset beside an index of many parameters (#10681)", async () => {
    const body = `${ITEMS} for (let i = 0; i < n; i++) s += a[(p + i) & 7] + a[(q + u + p + i) & 7]; return s;`;
    const source = `export function mix(n: number, p: number, q: number, u: number): number { ${body} }`;
    const result = await compile(source, OPTIONS);
    if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
    expect(watFunction(result.wat, "mix").match(/i64\.eq\b/g)).toHaveLength(2);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    const mix = instance.exports.mix as (...numbers: number[]) => number;
    const inNode = new Function("n", "p", "q", "u", body);
    for (const numbers of [
      [9, 1, 2, 3],
      [9, 2.5, 1, 1],
      [9, -1, 0.5, NaN],
    ])
      expect(mix(...numbers)).toBe(inNode(...numbers));
  });

  it("keeps the loops as they are in a program that is to be small", async () => {
    const body = `${ITEMS} for (let i = 0; i < n; i++) s += a[i & 7]; return s;`;
    expect(checkIn((await compiled(body, { prefer: "compact" })).wat)).toBeUndefined();
  });

  it("compiles a bound that is computed from the same number over and over", async () => {
    const sums = Array.from({ length: 40 }, (_, step) => `const t${step + 1} = t${step} + t${step};`).join(" ");
    const body = `${ITEMS} for (let y = 0; y < 3; y++) { const t0 = n; ${sums} for (let i = 0; i < t40; i++) s += a[i & 7]; } return s;`;
    expect((await compiled(body)).run(8 / 2 ** 40)).toBe(inJs(body, 8 / 2 ** 40));
  });

  it("asks where a variable has its value from behind very many loops", () => {
    const written: SlotDef = { kind: "write", write: { kind: "slot.write" } as IrInstrSlotWrite };
    let def = written;
    for (let loops = 0; loops < 100_000; loops++) def = { kind: "merge", inputs: [written, def] };
    const loop = { kind: "while.loop" } as IrLoop;
    expect(seesLoop(def, loop, new Set())).toBe(false);
    expect(isWrittenFirst(def, loop)).toBe(true);
  });

  it("leaves a bound past the limit to the general copy", async () => {
    const body = `${ITEMS} for (let i = 2147483640; i < n; i++) s += (a[i - 2147483640] | 0) + (i - 2147483640); return s;`;
    const { run } = await compiled(body);
    for (const n of [2147483650, 2147483640, 2 ** 30]) expect(run(n)).toBe(inJs(body, n));
    const rows = `${ITEMS} for (let y = 0; y < 2; y++) for (let x = 0; x < n; x += 1000) s += a[(y * n + x) & 7] | 0; return s;`;
    for (const n of [16383, 16384, 2 ** 24 + 1]) expect((await compiled(rows)).run(n)).toBe(inJs(rows, n));
    const left = `${ITEMS} for (let i = 0; i < n; i++) { s += a[i] | 0; if (i > 9) return s; } return -1;`;
    expect((await compiled(left)).run(Infinity)).toBe(inJs(left, Infinity));
  });
});
