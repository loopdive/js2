// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9377: `new Array(n).fill(0)` is a vector of `n` numbers, or the RangeError of a length that no array has. */
import { describeVectorPrograms } from "./helpers/number-vector-programs.js";

const TELL =
  "let r = d.length; for (let k = 0; k < d.length; k++) { const t = d[k]; r = (r * 31 + (t === undefined ? 7 : t !== t ? 5 : t)) % 100003; } return r;";
/** `run` adds up what the function `f` with the body `body` answers for the numbers in `passed`. */
const calls = (body: string, ...passed: readonly string[]): string =>
  `return ${passed.map((value, at) => `f("${value}") * ${at + 1}`).join(" + ")}; }\nfunction f(s) { const n = Number(s) * 1; ${body}`;
const caught = (body: string): string => `try { ${body} } catch (e) { return e instanceof RangeError ? -1 : -2; }`;

describeVectorPrograms(
  "#9377 filled arrays",
  {
    "numbers added to zeros": calls(
      `const m = n | 0, d = new Array(m).fill(0); for (let i = 0; i < m; i++) d[i] += i; ${TELL}`,
      "6",
      "0",
    ),
    "one called without new": calls(
      `const d = Array(n).fill(2.5); for (let i = 1; i < n; i += 2) d[i] = 4; ${TELL}`,
      "4",
    ),
    "a length that is a literal": calls(`const d = new Array(8).fill(1); d[3] = n; ${TELL}`, "4"),
    "a sieve": calls(
      `const m = n | 0, d = new Array(m + 1).fill(1); for (let i = 2; i * i <= m; i++) if (d[i] === 1) for (let j = i * i; j <= m; j += i) d[j] = 0; ${TELL}`,
      "50",
      "1",
    ),
    "a table": calls(
      `const w = n | 0, h = w + 1, d = new Array(w * h).fill(0); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = x * y; ${TELL}`,
      "5",
    ),
    "one that grows": calls(`const d = new Array(n).fill(1); d.push(n); d[d.length] = 3; ${TELL}`, "3"),
    "one filled twice and turned round": calls(`const d = new Array(n).fill(1).fill(2, 1).reverse(); ${TELL}`, "3"),
    "a part of one, stored into as far as it goes": calls(
      `const m = n | 0, d = new Array(m).fill(3).map((x, i) => i).slice(-2); for (let i = 0; i < d.length; i++) d[i] += i; ${TELL}`,
      "6",
    ),
    "one as long as another one": calls(
      `const a = new Array(n).fill(3), d = new Array(a.length + 1).fill(0); for (let i = 0; i < a.length; i++) d[i + 1] = d[i] + a[i]; ${TELL}`,
      "6",
    ),
    "one as long as a typed array": calls(
      `const a = new Uint8Array(n), m = a.length, d = new Array(m).fill(1); ${TELL}`,
      "6",
    ),
    "lengths no array has": calls(
      caught("const d = new Array(n).fill(0); return d.length;"),
      "-1",
      "2.5",
      "x",
      "4294967296",
      "-0",
      "3",
    ),
  },
  {
    "a size that changes while the value is evaluated": calls(
      `let k = n | 0; const d = new Array(k).fill((k += 3)); for (let i = 0; i < k; i++) if (d[i] === undefined) return i; return -1;`,
      "4",
    ),
    "one that is not filled from the start": calls(
      `const d = new Array(n).fill(0, 2); return (d[1] === undefined ? 1 : 2) * 10 + (1 in d ? 1 : 2);`,
      "4",
    ),
    "a length that is a string": calls(`const d = new Array(s).fill(0); return d.length;`, "4"),
    "an element that is told apart from a missing one": calls(
      `const d = new Array(n).fill(0); return d[n] === undefined ? 1 : 2;`,
      "4",
    ),
    "one that takes a string later": calls(
      `const d = new Array(n).fill(0); d[1] = "x"; return typeof d[1] === "string" ? 1 : 2;`,
      "4",
    ),
    "one filled with undefined": calls(
      `const d = new Array(n).fill(undefined); return d[1] === undefined ? 1 : 2;`,
      "4",
    ),
    // Without the `concat`, the array would be a Wasm array of values (#9383).
    "an Array of the program": calls(
      `const Array = function () { this.length = 3; }; Array.prototype.fill = () => [1, "a"].concat(); const d = new Array(n).fill(0); return typeof d[1] === "string" ? 1 : 2;`,
      "4",
    ),
    "a fill of the program": calls(
      `Array.prototype.fill = () => [1, "a"]; const d = new Array(n).fill(0); return typeof d[1] === "string" ? 1 : 2;`,
      "4",
    ),
    "a part of one, read as far as the whole": calls(
      `const m = n | 0, d = new Array(m).fill(4).slice(2); for (let i = 0; i < m; i++) if (d[i] === undefined) return i; return -1;`,
      "6",
    ),
    "the chosen elements of one, stored into as far as the whole": calls(
      `const m = n | 0, d = new Array(m).fill(1).filter((x, i) => i > 3); for (let i = 0; i < m; i++) d[i] = i; ${TELL}`,
      "6",
    ),
    "one filled with strings afterwards": calls(
      `const d = new Array(n).fill(0).fill("x"), t = d[1]; return typeof t === "string" ? 1 : 2;`,
      "6",
    ),
    "one filled from a start that a list holds": calls(
      `const d = new Array(n).fill(...[4, 2]); return d[0] === undefined ? d[2] : 1;`,
      "6",
    ),
    "one as long as an array of strings that a function lengthens": calls(
      `const grow = (x) => { x.push("a", "b"); }; const a = ["x", "yy"], d = new Array(a.length).fill(1); grow(a); let r = 0; for (let i = 0; i < a.length; i++) r = r * 10 + (d[i] === undefined ? 7 : d[i]); return r + n;`,
      "6",
    ),
    "one as long as an array of strings": calls(
      `const a = ["x", "yy"], m = a.length, d = new Array(m).fill(0), e = new Array(a.length).fill(n); for (let i = 0; i < m; i++) d[i] = a[i].length; return d[0] + d[1] * 10 + e[1] * 100 + e.length * 1000;`,
      "6",
    ),
  },
);
