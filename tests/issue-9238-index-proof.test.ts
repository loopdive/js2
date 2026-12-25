// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9238: an array stays a vector where the code around an access shows that the index names an element, in whatever
 * way it counts. Where it only looks so, the array is the realm's and answers what the JS engine does.
 */
import { expect, it } from "vitest";
import { build, describeVectorPrograms, expected, filled, program } from "./helpers/number-vector-programs.js";

const SUM = "let r = 0; for (let k = 0; k < a.length; k++) r = (r * 31 + a[k]) % 100003; return r;";
const FILL = filled(12, "i * 7 % 11");
const FIVE = filled(5, "i + 7");
const TELL = "return t === undefined ? -1 : t;";
/** Calls `f` of `body` with each of `values`; the answers make one number. */
const calls = (body: string, ...values: readonly string[]): string =>
  `const f = (n) => { ${body} }; let s = 0; ${values.map((value) => `s = (s * 37 + f(${value})) % 1000003;`).join(" ")} return s;`;
/** Holds 7, 8, … for each `i` below 5 and above `n`: nothing for NaN. */
const ABOVE = "const a = []; for (let i = 0; i < 5; i++) if (i > n) a.push(i + 7);";

describeVectorPrograms(
  "#9238 indexes",
  {
    "bubble sort": `${FILL} const n = a.length; for (let i = 0; i < n; i++) for (let j = 0; j < n - i - 1; j++) if (a[j] > a[j + 1]) { const t = a[j]; a[j] = a[j + 1]; a[j + 1] = t; } ${SUM}`,
    "insertion sort": `${FILL} for (let i = 1; i < a.length; i++) { const v = a[i]; let j = i - 1; while (j >= 0 && a[j] > v) { a[j + 1] = a[j]; j--; } a[j + 1] = v; } ${SUM}`,
    "selection sort": `${FILL} for (let i = 0; i < a.length; i++) { let m = i; for (let j = i + 1; j < a.length; j++) if (a[j] < a[m]) m = j; const t = a[i]; a[i] = a[m]; a[m] = t; } ${SUM}`,
    "an array reversed from both ends": `${FILL} let lo = 0, hi = a.length - 1; while (lo < hi) { const t = a[lo]; a[lo] = a[hi]; a[hi] = t; lo++; hi--; } ${SUM}`,
    "an array reversed by its middle": `${FILL} const n = a.length; for (let i = 0; i < n >> 1; i++) { const t = a[i]; a[i] = a[n - 1 - i]; a[n - 1 - i] = t; } ${SUM}`,
    "sums of all elements before": `${FILL} for (let i = 1; i < a.length; i++) a[i] = a[i] + a[i - 1]; ${SUM}`,
    "a local that starts at the length": `${FILL} for (let i = a.length - 1; i > 0; i--) a[i] = a[i - 1] + i; ${SUM}`,
    "a loop that counts down": `${FILL} for (let i = a.length - 2; i >= 0; i--) a[i] += a[i + 1]; ${SUM}`,
    "a binary search": `${filled(20, "i * 3")} let lo = 0, hi = a.length - 1, at = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; const v = a[mid]; if (v === 21) { at = mid; break; } if (v < 21) lo = mid + 1; else hi = mid - 1; } return at;`,
    "a sieve of any size": calls(
      `const a = [], m = n | 0; for (let i = 0; i < m; i++) a.push(1); for (let i = 2; i * i < m; i++) if (a[i] === 1) for (let j = i * i; j < m; j += i) a[j] = 0; ${SUM}`,
      "50",
      "0",
      "7",
    ),
    "a grid": `const a = []; for (let y = 0; y < 6; y++) for (let x = 0; x < 5; x++) a.push(x * y); for (let y = 1; y < 6; y++) for (let x = 0; x < 5; x++) a[y * 5 + x] += a[(y - 1) * 5 + x]; ${SUM}`,
    "a store right behind the end": `const a = []; for (let i = 0; i < 9; i++) a[a.length] = i; let i = a.length; a[i] = 4; ${SUM}`,
    "an index checked by an early continue": `${FILL} let s = 0; for (let i = -3; i < 20; i++) { if (i < 0 || i >= a.length) continue; const t = a[i]; if (t === undefined) return -1; s += t; } return s;`,
    "an index checked behind an early return": calls(
      `${FILL} const i = n | 0; if (i < 0 || i >= a.length) return 99; const t = a[i]; ${TELL}`,
      "3",
      "-1",
      "12",
      "11",
      "NaN",
    ),
    "a stored value that makes the array larger": `${FILL} const n = a.length; for (let i = 0; i < n; i++) a[i] = a.push(i); ${SUM}`,
  },
  {
    "one element too many": `${FILL} let i = 0; while (i <= a.length) { const t = a[i]; if (t === undefined) return i; i++; } return -1;`,
    "one element too few": `${FILL} for (let i = a.length - 1; i >= -1; i--) { const t = a[i]; if (t === undefined) return i; } return 5;`,
    "an index past the end behind a pop": `${FILL} let n = 0; for (let i = 0; i < a.length; i++) { a.pop(); const t = a[i]; if (t === undefined) n++; } return n;`,
    "a length read before a pop": `${FILL} const n = a.length; a.pop(); const t = a[n - 1]; ${TELL}`,
    "an index that a condition excludes": `${FILL} for (let i = 0; i < 40; i++) { if (i < a.length) continue; const t = a[i]; ${TELL} } return 0;`,
    "an index behind a break": `${FILL} let i = 0; for (; i < a.length; i++) if (a[i] > 90) break; const t = a[i]; ${TELL}`,
    "an index that is a fraction": `${FILL} for (let i = 0.5; i < a.length; i++) { const t = a[i]; ${TELL} } return 0;`,
    "half of an odd index": `${FILL} for (let i = 1; i < a.length; i++) { const t = a[i / 2]; if (t === undefined) return i; } return 0;`,
    "a counter the body changes": `${FILL} for (let i = 0; i < a.length; i++) { i += 5; const t = a[i]; if (t === undefined) return i; } return 0;`,
    "a counter a closure changes": `${FILL} let i = 0; const go = () => { i = 30; }; for (; i < a.length; i++) { go(); const t = a[i]; ${TELL} } return 0;`,
    "the length of another array": `${FILL} const b = []; b.push(1); for (let i = 0; i < a.length; i++) { const t = b[i]; if (t === undefined) return i; } return 0;`,
    "an array made anew in each round": `${FILL} let n = 0; for (let k = 0; k < 3; k++) { const b = []; if (k === 1) b.push(4); const t = b[0]; if (t === undefined) n++; } return n * 100 + a[1];`,
    "NaN made an integer by an or": calls(
      `${ABOVE} if (!(n > a.length - 1) && !(n < 0)) { const t = a[n | 0]; ${TELL} } return -2;`,
      "NaN",
      "0",
      "1",
    ),
    "NaN made an integer by a shift": calls(
      `${ABOVE} if (!(n > a.length - 1) && !(n < 0)) { const t = a[(n + n) >> 1]; ${TELL} } return -2;`,
      "NaN",
      "0",
      "1",
    ),
    "a break through a finally that moves the index": `${FIVE} let i = 0; for (;;) { i = 0; try { break; } finally { i = 50; } } const t = a[i]; ${TELL}`,
    "a continue through a finally that moves the index": `${FIVE} let i = 0; for (let k = 0; k < 3; k++) { const t = a[i]; if (t === undefined) return -5; i = 0; try { if (k < 9) continue; } finally { i = 50; } i = 0; } return 1;`,
    "a pop in the head of a for-of": `${FIVE} const m = a.length; let t = 0; for (const x of [a.pop()]) t = a[m - 1]; ${TELL}`,
    "a store at an index that the head of a for-of moves": `${FIVE} let i = 0; for (const x of [(i = 50)]) a[i] = 3; return a.length;`,
    "an index that a default in the head of a for-of moves": `${FIVE} let i = 0, t = 0; for (const [x = (i = 50)] of [[]]) t = a[i]; ${TELL}`,
    "an index in a pattern, moved by the value it takes apart": `${FIVE} let i = 0, x = 0; [x = a[i] * 1] = [((i = 50), undefined)]; return x !== x ? -5 : x;`,
    "an index stepped in a pattern, set by the value it takes apart": `const a = []; a.push(7); let x = 0, i = 9; [x = i++] = [((i = 0), undefined)]; const t = a[i]; ${TELL}`,
    "a counter below the rest of a division by a fraction": `const a = []; a.push(1); a.push(2); let c = 0; for (let i = 0; i < 40; i++) { const r = i % 2.9; for (let j = 0; j < r; j++) { const t = a[j]; if (t === undefined) return -5; c += t; } } return c;`,
    "a counter below a difference that was rounded": calls(
      `if (!(n >= 0 && n < 100)) return 0; const c = n + 1; const d = c - n; const a = []; a.push(1); for (let j = 0; j < d; j++) { const t = a[j]; if (t === undefined) return -5; } return 1;`,
      "1.0000000000000007",
      "1",
    ),
    "many stores far behind the end": `const a = []; for (let i = 0; i < 400; i++) a[a.length + 1000000] = 1; return a.length;`,
  },
);

/** The proof walks from place to place. A function of any length has to compile, whether its array is a vector or not. */
it.each<readonly [string, string]>([
  [
    "statements between an index and its use",
    `const add = (x) => { s = s + x; }; let j = 3; ${"add(1);".repeat(3000)} return a[j] * 1 + s;`,
  ],
  [
    "steps that depend on each other",
    `let i = 0; ${"if (i < a.length - 1) i++; s += a[i] * 1;".repeat(400)} return s;`,
  ],
])("compiles a function of many %s", { timeout: 120_000 }, async (_, rest) => {
  const source = program(`${FIVE} let s = 0; ${rest}`);
  expect((await build(source)).value).toBe(expected(source));
});
