// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9393: `new Array(n)` that a loop fills is a vector of numbers, whose holes are NaN where only ToNumber sees them. */
import { describeVectorPrograms } from "./helpers/number-vector-programs.js";

const TELL =
  "let r = d.length; for (let k = 0; k < d.length; k++) { const t = d[k]; r = (r * 31 + (t === undefined ? 7 : t !== t ? 5 : t)) % 100003; } return r;";
const SUM = "let r = d.length; for (let k = 0; k < d.length; k++) r = (r * 31 + (d[k] | 0)) % 100003; return r;";
/** `run` adds up what the function `f` with the body `body` answers for the numbers in `passed`. */
const calls = (body: string, ...passed: readonly string[]): string =>
  `return ${passed.map((value, at) => `f("${value}") * ${at + 1}`).join(" + ")}; }\nfunction f(s) { const n = Number(s) * 1; ${body}`;
const caught = (body: string): string => `try { ${body} } catch (e) { return e instanceof RangeError ? -1 : -2; }`;

describeVectorPrograms(
  "#9393 arrays that a loop fills",
  {
    "one filled up to the number it was made with": calls(
      `const d = new Array(n); for (let i = 0; i < n; i++) d[i] = i * 0.5; ${TELL}`,
      "6",
      "0",
    ),
    "one filled up to its length": calls(
      `const d = Array(n), k = n * 2; for (let i = 0; i < d.length; ++i) { const v = i * k; d[i] = v; } ${TELL}`,
      "5",
    ),
    "a step of its own between": calls(
      `const m = n | 0; const d = new Array(m + 1); let q = 3; for (let i = 0; i <= m; i++) { q = (q * 7 + i) % 11; d[i] = q; } ${TELL}`,
      "9",
    ),
    "sums of what came before": calls(
      `const m = n | 0, d = new Array(m + 1); d[0] = 0; for (let i = 1; i <= m; i++) d[i] = d[i - 1] + i; ${SUM}`,
      "7",
      "0",
    ),
    "a short one with holes, read as numbers": calls(`const d = new Array(16); d[3] = n; d[7] = n + 1; ${SUM}`, "6"),
    "a hole added to a number": calls(
      `const d = new Array(4); d[1] = n; const t = d[2] + 1; return t === t ? 1 : 2;`,
      "6",
    ),
    "one made again in a loop": calls(
      `let q = 0; for (let j = 0; j < 4; j++) { const m = n + j, d = new Array(m); for (let i = 0; i < m; i++) d[i] = i + j; for (let i = 0; i < d.length; i++) q = q * 3 % 1009 + d[i]; } return q;`,
      "3",
    ),
    "one that grows once it is full": calls(
      `const d = new Array(n); for (let i = 0; i < n; i++) d[i] = i; d.push(n * 2); d.reverse(); ${TELL}`,
      "4",
    ),
    "one sorted once it is full": calls(
      `const d = new Array(n); for (let i = 0; i < n; i++) d[i] = i * 7 % 5; d.sort((a, b) => a - b); ${TELL}`,
      "6",
    ),
    "lengths no array has": calls(
      caught(`const d = new Array(n); for (let i = 0; i < n; i++) d[i] = i; ${TELL}`),
      "-1",
      "1.5",
      "NaN",
      "4294967296",
      "3",
    ),
  },
  {
    "a loop that starts too late": calls(`const d = new Array(n); for (let i = 1; i < n; i++) d[i] = i; ${TELL}`, "6"),
    "a loop that ends too early": calls(
      `const d = new Array(n + 1); for (let i = 0; i < n; i++) d[i] = i; ${TELL}`,
      "6",
    ),
    "a loop that leaves some out": calls(
      `const d = new Array(n); for (let i = 0; i < n; i++) { if (i === 3) continue; d[i] = i; } ${TELL}`,
      "6",
    ),
    "a loop that stores under a condition": calls(
      `const d = new Array(n); for (let i = 0; i < n; i++) if (i !== 3) d[i] = i; ${TELL}`,
      "6",
    ),
    "a loop that is left early": calls(
      `const d = new Array(n); for (let i = 0; i < n; i++) { if (i === 3) break; d[i] = i; } ${TELL}`,
      "6",
    ),
    "a loop that reads what it has not stored yet": calls(
      `const d = new Array(n); let h = 0; for (let i = 0; i < n; i++) { if (d[i] === undefined) h++; d[i] = i; } return h;`,
      "6",
    ),
    "a counter with two steps": calls(
      `const d = new Array(n); for (let i = 0; i < n; i++) { d[i] = i; if (i === 2) i++; } ${TELL}`,
      "6",
    ),
    "a read before the loop": calls(
      `const d = new Array(n); const t = d[0]; for (let i = 0; i < n; i++) d[i] = i; return t === undefined ? 1 : 2;`,
      "6",
    ),
    "missing elements stored": calls(
      `const a = [1, 2]; const d = new Array(n); for (let i = 0; i < n; i++) d[i] = a[i]; ${TELL}`,
      "4",
    ),
    "a long one with few elements": calls(
      `const d = new Array(n); d[2] = 5; d[n - 1] = 7; return d.length + d[2] + d[n - 1];`,
      "4000000000",
    ),
    "a size that is an element": `const d = new Array("4"); d[1] = 2; return d.length + d[1];`,
    "one a handler sees too early": calls(
      `try { var d = new Array(n); for (let i = 0; i < n; i++) { if (i === 2) throw 1; d[i] = i; } } catch (e) { return d[4] === undefined ? 1 : 2; } return 3;`,
      "6",
    ),
    "a loop whose head reads a hole": calls(
      `const d = new Array(6); let q = 0; for (let i = 0, t = d[2]; i < 6; i++) { if (t === undefined) q++; d[i] = i; } return q;`,
      "6",
    ),
    "a loop whose head asks for some element": calls(
      `const d = new Array(n); let q = 0; for (let i = 0, t = d.some((v) => true) ? 1 : 2; i < n; i++) { d[i] = i; q += t; } return q;`,
      "6",
    ),
    "a condition that asks for some element": calls(
      `const d = new Array(6); for (let i = 0; i < (d.some((v) => true) ? 6 : 5); i++) d[i] = i; ${TELL}`,
      "6",
    ),
    "a search in a long one that ends soon": calls(
      `const d = new Array(n); for (let i = 0; i < n; i++) { d[i] = i * i; if (d[i] > 100) return i; } return -1;`,
      "3000000000",
    ),
    "a long one that few passes store into": calls(
      `const d = new Array(n); for (let i = 0; i < n; i++) if (i % 10000000 === 0) d[i] = i; return d.length;`,
      "200000000",
    ),
    "a long one that some error leaves": calls(
      `try { const d = new Array(n); for (let i = 0; i < n; i++) { if (i === 3) throw 1; d[i] = i; } } catch (e) { return 3; } return 4;`,
      "4000000000",
    ),
    "a long one left for the code around it": calls(
      `outer: { const d = new Array(n); for (let i = 0; i < n; i++) { if (i === 3) break outer; d[i] = i; } } return 5;`,
      "4000000000",
    ),
    "a loop that some error leaves": calls(
      caught(
        `const d = new Array(n); for (let i = 0; i < n; i++) { if (i > 4) throw new RangeError("x"); d[i] = i; } ${TELL}`,
      ),
      "4",
      "8",
    ),
    "one a function reads where a loop left a hole": calls(
      `const d = new Array(n); for (let i = 1; i < n; i++) d[i] = i; return g(d); }\nfunction g(d) { let r = 0; for (let i = 0; i < d.length; i++) { const t = d[i]; r = r * 3 + (t === undefined ? 1 : t); } return r;`,
      "6",
    ),
  },
);
