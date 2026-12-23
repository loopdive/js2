// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8537: the sort of a number vector (#8369), with a comparison function in place of its calls and as text. */
import { describe, expect, it } from "vitest";
import { build, describeVectorPrograms, filled, program } from "./helpers/number-vector-programs.js";

const mixed = (length: number): string => filled(length, `(i * 37 + 13) % ${length}`);
/** A number that tells the order of the elements of `a`. */
const ORDER = "let h = 0; for (let i = 0; i < a.length; i++) h = (h * 31 + a[i]) % 1000003; return h;";

const VECTORS: Record<string, string> = {
  "a sort upwards": `${mixed(50)} a.sort((x, y) => x - y); ${ORDER}`,
  "a sort downwards": `${mixed(33)} a.sort((x, y) => y - x); ${ORDER}`,
  "a sort that keeps equal elements in order": `${mixed(50)} a.sort((x, y) => x % 5 - y % 5); ${ORDER}`,
  "a comparison with several returns": `${mixed(50)} a.sort(function (x, y) { if (x % 7 < y % 7) return -1; if (x % 7 > y % 7) return 1; return y - x; }); ${ORDER}`,
  "a comparison that answers NaN": `${mixed(9)} a.sort((x, y) => 0 / 0); ${ORDER}`,
  "a sort as text": `${mixed(120)} a.sort(); ${ORDER}`,
  "a sort as text of both zeros": `const a = []; for (let i = 0; i < 6; i++) a.push(i % 2 ? -0 : 0); a.push(-1); a.sort(); return a.reduce((s, x) => s * 2 + (1 / x < 0 ? 1 : 0), 0);`,
  "a sort as text of any numbers": `const a = []; a.push(1e21); a.push(-1); a.push(0.5); a.push(-0); a.push(1 / 0); a.push(-1 / 0); a.push(0 / 0); a.push(100); a.push(2); a.sort(); return a.indexOf(-1) + 10 * a.indexOf(-1 / 0) + 100 * a.indexOf(0) + 1000 * a.indexOf(0.5) + 10000 * a.indexOf(100) + 100000 * a.indexOf(1e21) + 1000000 * a.indexOf(2) + 10000000 * a.indexOf(1 / 0) + 100000000 * a.indexOf(NaN);`,
  "sorts of no and of one element": `${filled(1, "7")} a.sort((x, y) => x - y); a.sort(); const x = a[0] * 10; a.pop(); a.sort((x, y) => x - y); a.sort(); return x + a.length;`,
  "what a sort answers": `${filled(5, "5 - i")} const b = a.sort((x, y) => x - y); b[0] = 77; return a[0] * 10 + b[4];`,
  "the array while it is sorted": `${filled(9, "9 - i")} let s = 0; a.sort((x, y) => { s += a.indexOf(9) + a.length - 9; return x - y; }); return s * 10 + a[0];`,
  "a sort that throws": `${mixed(9)} try { a.sort((x, y) => { throw new Error("x"); }); } catch (e) { ${ORDER} } return 0;`,
  "a sort of a copy": `${mixed(30)} const b = a.slice().sort((x, y) => x - y); return b[0] * 100 + b[29] + a[0] * 1000;`,
  "a sort in a chain": `${mixed(30)} return a.filter((x) => x % 2).sort((x, y) => y - x).map((x) => x * 2).reduce((s, x) => (s * 31 + x) % 1000003, 0);`,
  "a sort by one of two numbers": `const a = []; for (let i = 0; i < 6; i++) a.push((i * 5) % 7); a.sort((x, y) => (x < y ? -1 : 1)); return a.reduce((s, x) => s * 10 + x, 0);`,
};

const REALM_ARRAYS: Record<string, string> = {
  "a comparison that changes the array": `${filled(9, "9 - i")} a.sort((x, y) => { a[0] = 5; return x - y; }); return a.length;`,
  "a comparison without an answer": `${filled(9, "9 - i")} a.sort((x, y) => { x - y; }); return a[0] + a[8] * 10;`,
  "a comparison function that is undefined": `${mixed(12)} a.sort(undefined); ${ORDER}`,
  "a sort of holes": `const a = []; a[4] = 1; a[2] = 3; a.sort((x, y) => x - y); return a[0] * 10 + a[1] + a.length * 100;`,
};

describeVectorPrograms("#8537 number vector sort", VECTORS, REALM_ARRAYS);

describe("#8537 a comparison function that contradicts itself", () => {
  // The order is the engine's own then (§23.1.3.30): only the elements have to be the same.
  const body = `${mixed(33)} let n = 0; a.sort((x, y) => { n = (n * 7 + 3) % 11; return n - 5; }); let s = 0; for (let i = 0; i < 33; i++) s += a[i] * a[i] * a[i]; return s + a.length;`;
  it.each(["standalone", "linear"] as const)("loses no element on %s", async (target) => {
    expect(await build(program(body), target)).toEqual({ value: ((32 * 33) / 2) ** 2 + 33, vector: true });
  });
});
