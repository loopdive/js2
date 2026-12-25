// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9337: `d[y * width + x]` names an element of a table of `width * height` elements, whatever numbers the program
 * runs with. Where it only looks so, the array is the realm's and answers what the JS engine does.
 */
import { describeVectorPrograms } from "./helpers/number-vector-programs.js";

const TELL =
  "let r = d.length; for (let k = 0; k < d.length; k++) { const t = d[k]; r = (r * 31 + (t === undefined ? 7 : t !== t ? 5 : t)) % 100003; } return r;";
/** `run` adds up what the function `f` of `parameters` answers for each of `passed`. */
const calls = (parameters: string, body: string, ...passed: readonly string[]): string =>
  `return ${passed.map((values, at) => `f(${values}) * ${at + 1}`).join(" + ")}; }\nfunction f(${parameters}) { ${body}`;
/** A number that only the running program knows. */
const TOLD = "const n = Number(s) | 0;";
const fill = (size: string): string => `const d = []; for (let i = 0; i < ${size}; i++) d.push(i * 7 % 11);`;
const each = (row: string, height: string, column: string, width: string, body: string): string =>
  `for (let ${row} = 0; ${row} < ${height}; ${row}++) for (let ${column} = 0; ${column} < ${width}; ${column}++) { ${body} }`;

describeVectorPrograms(
  "#9337 tables",
  {
    "a square": calls(
      "s",
      `${TOLD} ${fill("n * n")} ${each("i", "n", "j", "n", "d[i * n + j] += j;")} ${TELL}`,
      '"9"',
      '"0"',
      '"-3"',
    ),
    "all shortest ways": calls(
      "s",
      `${TOLD} ${fill("n * n")} for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) { const x = d[i * n + k]; for (let j = 0; j < n; j++) { const t = x + d[k * n + j]; if (t < d[i * n + j]) d[i * n + j] = t; } } ${TELL}`,
      '"6"',
    ),
    "names for the size, the last row and the start of a row": calls(
      "s",
      `${TOLD} const w = n + 2, h = n - 1, size = h * w; ${fill("size")} const last = h - 1; for (let y = last; y >= 0; y--) { const at = w * y; for (let x = 0; x <= n + 1; x++) d[at + x] = x * y; } ${TELL}`,
      '"6"',
      '"1"',
    ),
    "several numbers for each place": calls(
      "s",
      `${TOLD} const w = n, h = 3; ${fill("w * h * 4")} ${each("y", "h", "x", "w", "const o = (y * w + x) * 4; d[o] = x; d[o + 3] = y;")} ${TELL}`,
      '"5"',
    ),
    "names of names, and one that names itself": calls(
      "s",
      `${TOLD} if (n < 0) { const w = n * w; return w; } const a = n * n, b = a * a, c = b * b, e = c * c, g = e * e, h = g * g, k = h * h, l = k * k, m = l * l, o = m * m, p = o * o; ${fill("a")} for (let i = 0; i < a; i++) d[i] += p; ${TELL}`,
      '"1"',
    ),
    "a width that is a product itself": calls(
      "s",
      `const w = (Number(s) | 0) * 3, h = w + 1; ${fill("w * h")} ${each("y", "h", "x", "w", "d[y * w + x] += y;")} ${TELL}`,
      '"2"',
    ),
    "three dimensions": calls(
      "s",
      `${TOLD} ${fill("n * n * n")} for (let z = 0; z < n; z++) ${each("y", "n", "x", "n", "d[(z * n + y) * n + x] += x; d[z * n * n + y * n + x] += z;")} ${TELL}`,
      '"4"',
    ),
    "one row and column more": calls(
      "s",
      `${TOLD} ${fill("(n + 1) * (n + 1)")} for (let i = 1; i <= n; i++) for (let j = 1; j <= n; j++) d[i * (n + 1) + j] = d[(i - 1) * (n + 1) + j - 1] + 1; ${TELL}`,
      '"5"',
    ),
    "rows swapped below the diagonal": calls(
      "s",
      `${TOLD} ${fill("n * n")} for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (d[r * n + c] > d[p * n + c]) p = r; for (let k = 0; k < n; k++) { const t = d[c * n + k]; d[c * n + k] = d[p * n + k]; d[p * n + k] = t; } } ${TELL}`,
      '"5"',
    ),
    "sizes that every call passes": calls(
      "w, h",
      `${fill("w * h")} ${each("y", "h", "x", "w", "d[y * w + x] += y;")} ${TELL}`,
      "4, 7",
      "0, 3",
      "2 + 3, 1",
    ),
    "a function that calls itself with a greater size": calls(
      "w",
      `if (w > 20) return 1; ${fill("w * w")} ${each("y", "w", "x", "w", "d[y * w + x] += y;")} const more = f(w * 2 + 1); ${TELL.replace("return r", "return r + more")}`,
      "3",
    ),
    "a sieve up to and with a number that is no integer": calls(
      "s",
      `const n = Number(s) * 1; const d = []; for (let i = 0; i <= n; i++) d.push(1); for (let i = 2; i * i <= n; i++) if (d[i] === 1) for (let j = i * i; j <= n; j += i) d[j] = 0; ${TELL}`,
      '"30"',
      '"49.5"',
      '"x"',
    ),
  },
  {
    "a width that changes": calls(
      "s",
      `let w = Number(s) | 0; const h = 3; ${fill("w * h")} w = 900000; for (let x = 0; x < w; x += 300000) d[2 * w + x] = 1; ${TELL}`,
      '"5"',
    ),
    "a name of a width that changes": calls(
      "s",
      `let w = Number(s) | 0; const h = 3, size = w * h; w = w + 3000000; ${fill("size")} d[2 * w + 1] = 1; return d.length;`,
      '"5"',
    ),
    "columns counted to the height": calls(
      "s",
      `${TOLD} const w = n, h = n + 2; ${fill("w * h")} ${each("y", "h", "x", "h", "if (d[y * w + x] === undefined) return y * 100 + x;")} return -1;`,
      '"5"',
    ),
    "one row too many": calls(
      "s",
      `${TOLD} ${fill("n * n")} for (let y = 0; y <= n; y++) for (let x = 0; x < n; x++) if (d[y * n + x] === undefined) return y * 100 + x; return -1;`,
      '"5"',
    ),
    "a width that is a fraction": calls(
      "s",
      `const w = Number(s) * 1, h = 4; ${fill("w * h")} ${each("y", "h", "x", "w", "d[y * w + x] = 1;")} ${TELL}`,
      '"2.5"',
    ),
    "a call that passes a fraction": calls(
      "w",
      `${fill("w * 4")} ${each("y", "4", "x", "w", "d[y * w + x] = 1;")} ${TELL}`,
      "3",
      "2.5",
    ),
    "an index that may be the bound": calls(
      "s",
      `const n = Number(s) * 1; const d = []; for (let i = 0; i < n; i++) d.push(1); for (let j = 0; j <= n; j++) if (d[j] === undefined) return j; return -1;`,
      '"30"',
      '"7.5"',
    ),
    "a sum that is rounded up to the bound": calls(
      "s",
      `const n = Number(s) * 1; const d = []; for (let i = 0; i < 2; i++) d.push(i); if (n < 1) { const j = n + 1; if (d[j] === undefined) return j; } return -1;`,
      '"0.9999999999999999"',
      '"0"',
    ),
    "a square with something taken away": calls(
      "s",
      `const n = Number(s) | 0; const d = []; for (let i = 0; i <= n; i++) d.push(i); for (let i = 2; i * i - 3 <= n; i++) if (d[i] === undefined) return i; return -1;`,
      '"1"',
    ),
    "a default that changes another parameter": calls(
      "w, h = (w = 2.5)",
      `${fill("w * 4")} ${each("y", "4", "x", "w", "d[y * w + x] = 1;")} ${TELL}`,
      "4",
    ),
    "a height that is no number": calls(
      "s",
      `const y = Number(s) & 1023, w = 3, h = Math.max(y + 1, Number("x") * 1); ${fill("w * h")} for (let x = 0; x < w; x++) d[y * w + x] = 1; ${TELL}`,
      '"7"',
    ),
    "a name that a closure reads after its operand changed": calls(
      "s",
      `const d = []; let k = Number(s) | 0, read = () => -1; for (let c = 0; c < 2; c++) { k = k + 3; const m = k; if (c === 0) read = () => { for (let i = 0; i < m; i++) d.push(1); for (let j = 0; j < k; j++) { const t = d[j]; if (t === undefined) return j; } return -1; }; } return read();`,
      '"1"',
    ),
    "fractions multiplied in another order": calls(
      "s",
      `const n = Number(s) * 1; ${fill("3 * 10 * n")} for (let j = 0; j < n * 3 * 10; j++) { const t = d[j]; if (t === undefined) return j; } return -1;`,
      '"0.1"',
    ),
    "a place that is rounded up to the size": calls(
      "w, h, x, y",
      `const d = []; for (let i = 1; i <= w * h; i++) d.push(1); if (x <= w - 1 && y <= h - 1) for (let j = 0; j <= y * w + x; j++) { const t = d[j]; if (t === undefined) return j; } return -1;`,
      "1.857142857142857, 7, 0.857142857142857, 6",
    ),
    "a sum that is rounded down to the bound": calls(
      "s",
      `const n = Number(s) * 1; const d = [1]; if (n + 1 <= d.length + 1) for (let j = 0; j < n; j++) { const t = d[j]; if (t === undefined) return j; } return -1;`,
      '"1.0000000000000002"',
    ),
    "an index that is less than the length only one step before": calls(
      "s",
      `${TOLD} ${fill("n")} for (let i = 0; i - 1 < d.length; i++) if (d[i] === undefined) return i; return -1;`,
      '"5"',
    ),
    "a store behind the end": calls(
      "s",
      `${TOLD} ${fill("n")} for (let i = 8; i - 3 < d.length; i += 3) { if (i > 20) break; d[i] = 2; } ${TELL}`,
      '"9"',
    ),
    "sums in sums, which can be asked about in many ways": calls(
      "s",
      `const w = Number(s) * 1; const d = [1, 2, 3]; d[Math.min(2, ${"(".repeat(14)}w${" * 2 + (w & 1))".repeat(14)})] = 1; ${TELL}`,
      '"0"',
    ),
  },
);
