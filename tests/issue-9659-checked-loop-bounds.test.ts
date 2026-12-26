// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9659) Which loops run in two copies by a check of their bounds, and that both answer what the JS engine does. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";

async function compiled(body: string): Promise<{ run: (n: number) => unknown; wat: string }> {
  const result = await compile(`export function run(p: number): number { const n = +("" + p); ${body} }`, {
    target: "standalone",
    fileName: "loop-bounds.ts",
    emitWat: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return { run: instance.exports.run as (n: number) => unknown, wat: result.wat };
}

/** How often a program checks a bound. The limit is in no source below. */
const checksIn = (wat: string): number => wat.match(/f64\.const 1073741824\b/g)?.length ?? 0;

const ITEMS = "const a = [3, 1, 4, 1, 5, 9, 2, 6]; let s = 0;";
const BOUNDS = [0, -0, 1, 3, 7.5, 8, -4, NaN];

const inJs = (body: string, n: number): unknown => new Function("n", body)(n);

describe("#9659 a loop is checked in front", () => {
  it.each<[string, string, number]>([
    ["a masked counter", `${ITEMS} for (let i = 0; i < n; i++) s += a[i & 7]; return s;`, 1],
    ["an element", `${ITEMS} for (let i = 0; i < n; i++) { if (i < 8) s += a[i]; } return s;`, 1],
    ["`while`", `${ITEMS} let i = 0; while (i < n) { s += a[i] | 0; i++; } return s + i;`, 1],
    ["a computed bound", `${ITEMS} for (let i = 0; i < n / 2; i++) s += a[i * 2] | 0; return s;`, 1],
    ["counting down", `${ITEMS} for (let i = 0; i > -n; i--) s += a[7 + i] | 0; return s;`, 1],
    ["a nest", `${ITEMS} for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) s += a[i + j] | 0; return s;`, 1],
    [
      "a bound that changes",
      `${ITEMS} let m = n; for (let i = 0; i < m; i++) { s += a[i] | 0; m -= 0.5; } return s;`,
      0,
    ],
    [
      "a sum that is read behind a `try`",
      `${ITEMS} try { for (let i = 0; i < n; i++) s += a[i] | 0; if (s < 0) throw 1; } catch { return -1; } return s;`,
      1,
    ],
    ["`do`", `${ITEMS} let i = 0; do { s += a[i] | 0; i++; } while (i < n); return s;`, 0],
    ["no index", `let s = 0; for (let i = 0; i < n; i++) s += i / 3; return s;`, 0],
  ])("%s", async (_name, body, checks) => {
    const { run, wat } = await compiled(body);
    for (const n of BOUNDS) expect(run(n)).toBe(inJs(body, n));
    expect(checksIn(wat)).toBe(checks);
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
      `${ITEMS} let k = 5; try { for (let i = 0; i < n; i++) { k = i; s += a[i] | 0; if (i > 2) throw 1; } } catch { s += 1000; } return s + k * 100;`,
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

  it("leaves a bound past the limit to the general copy", async () => {
    const body = `${ITEMS} for (let i = 2147483640; i < n; i++) s += (a[i - 2147483640] | 0) + (i - 2147483640); return s;`;
    const { run } = await compiled(body);
    for (const n of [2147483650, 2147483640, 2 ** 30]) expect(run(n)).toBe(inJs(body, n));
    const left = `${ITEMS} for (let i = 0; i < n; i++) { s += a[i] | 0; if (i > 9) return s; } return -1;`;
    expect((await compiled(left)).run(Infinity)).toBe(inJs(left, Infinity));
  });
});
