// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#1761 presize string-build buffer from static trip count", () => {
  itAnswersAsNode([
    [
      "fires on the string-hash build loop (no grow call) and matches JS across trip counts",
      `export function run(n) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz012345";
  let text = "";
  for (let i = 0; i < n; i++) {
    const a = (i * 13) & 31;
    const b = (a + 7) & 31;
    text += alphabet.charAt(a);
    text += alphabet.charAt(b);
    text += ";";
  }
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  return hash | 0;
}`,
      [
        ["run", 0],
        ["run", 1],
        ["run", 2],
        ["run", 5],
        ["run", 33],
        ["run", 100],
        ["run", 1000],
        ["run", 5000],
      ],
    ],
    [
      "fires on the string-hash build loop (no grow call) and matches JS across trip counts (2)",
      `export function run(n) {
  let alphabet = "abcdefghijklmnopqrstuvwxyz012345";
  let text = "";
  for (let i = 0; i < n; i++) {
    const a = (i * 13) & 31;
    const b = (a + 7) & 31;
    text += alphabet.charAt(a);
    text += alphabet.charAt(b);
    text += ";";
  }
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  return hash | 0;
}`,
      {},
    ],
    [
      "presizes a literal-bound loop and produces the exact length",
      `export function run() {
  let s = "";
  for (let i = 0; i < 5; i++) { s += "abc"; }
  return s.length;
}`,
      { run: [] },
    ],
    [
      "sizes a fractional bound by the loop's real trip count, ceil(bound) (#7291)",
      `export function run(n) {
  let s = "";
  for (let i = 0; i < n; i++) { s += "abc"; }
  return s.length;
}`,
      [
        ["run", 2.5],
        ["run", 0.5],
        ["run", 1e-9],
        ["run", 3],
        ["run", 0],
        ["run", -1],
        ["run", NaN],
      ],
    ],
    [
      "does not presize a bound a closure can change while the loop runs (#7291)",
      `export function run(n) {
  const bump = () => { n = n + 1; };
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i < 2) bump(); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2.5],
        ["run", 0.5],
        ["run", 0],
      ],
    ],
    [
      "preserves non-ASCII / surrogate-pair appends byte-for-byte under presize",
      `export function build(n) {
  const alphabet = "abcde\\u00e9\\uD83D\\uDE00z"; // 'abcdeé' + 😀 + 'z'
  let s = "";
  for (let i = 0; i < n; i++) {
    s += alphabet.charAt(i % 9);
  }
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h | 0;
}`,
      [
        ["build", 0],
        ["build", 1],
        ["build", 9],
        ["build", 33],
        ["build", 100],
      ],
    ],
    [
      "keeps the grow path: variable-length append (s += i)",
      `export function run(n){ let s=""; for(let i=0;i<n;i++){ s += i; } return s.length; }`,
      {},
    ],
    [
      "keeps the grow path: early break",
      `export function run(n){ let s=""; for(let i=0;i<n;i++){ if(i>5)break; s+="x"; } return s.length; }`,
      {},
    ],
    [
      "keeps the grow path: conditional append",
      `export function run(n){ let s=""; for(let i=0;i<n;i++){ if(i%2===0){ s+="x"; } } return s.length; }`,
      {},
    ],
    [
      "keeps the grow path: <= bound (non-canonical trip count)",
      `export function run(n){ let s=""; for(let i=0;i<=n;i++){ s+="x"; } return s.length; }`,
      {},
    ],
    [
      "keeps the grow path: continue in body",
      `export function run(n){ let s=""; for(let i=0;i<n;i++){ if(i%2)continue; s+="x"; } return s.length; }`,
      {},
    ],
    [
      "never-iterated presized builder yields an empty string (bound <= 0)",
      `export function run(n) { let s = ""; for (let i = 0; i < n; i++) { s += "x"; } return s.length; }`,
      [
        ["run", 0],
        ["run", -5],
        ["run", 7],
      ],
    ],
    [
      "the body resets the counter [legacy, standalone]",
      `export function run(n) {
  let done = false; let s = "";
  for (let i = 0; i < n; i++) { s += "abc"; if (!done && i === 1) { done = true; i = -3; } }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "the body resets the counter [IR, standalone]",
      `export function run(n: number): number {
  let done = false; let s = "";
  for (let i = 0; i < n; i++) { s += "abc"; if (!done && i === 1) { done = true; i = -3; } }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "a closure in the body resets the counter [legacy, standalone]",
      `export function run(n) {
  let done = false; let s = "";
  for (let i = 0; i < n; i++) { s += "a"; const back = () => { if (!done && i === 1) { done = true; i = -2; } }; back(); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "a closure in the body resets the counter [IR, standalone]",
      `export function run(n: number): number {
  let done = false; let s = "";
  for (let i = 0; i < n; i++) { s += "a"; const back = (): void => { if (!done && i === 1) { done = true; i = -2; } }; back(); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "array destructuring writes the bound [legacy, standalone]",
      `export function run(n) {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) [n] = [5]; }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "array destructuring writes the bound [IR, standalone]",
      `export function run(n: number): number {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) [n] = [5]; }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "object destructuring writes the bound [legacy, standalone]",
      `export function run(n) {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) ({ n } = { n: 5 }); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "object destructuring writes the bound [IR, standalone]",
      `export function run(n: number): number {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) ({ n } = { n: 5 }); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "a direct eval writes the bound [legacy, standalone]",
      `export function run(n) {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) eval("n = 5"); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "a direct eval writes the bound [IR, standalone]",
      `export function run(n: number): number {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) eval("n = 5"); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "a parenthesized eval writes the bound [legacy, standalone]",
      `export function run(n) {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) (eval)("n = 5"); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "a parenthesized eval writes the bound [IR, standalone]",
      `export function run(n: number): number {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) (eval)("n = 5"); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "a for-of target writes the bound [legacy, standalone]",
      `export function run(n) {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) { for (n of [5]) {} } }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "a for-of target writes the bound [IR, standalone]",
      `export function run(n: number): number {
  let s = "";
  for (let i = 0; i < n; i++) { s += "a"; if (i === 0) { for (n of [5]) {} } }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 2.5],
        ["run", 0],
      ],
    ],
    [
      "a top-level function writes a module-level bound [legacy, standalone]",
      `let m = 0;
function grow() { if (m < 6) m++; }
export function run(n) {
  m = n;
  let s = "";
  for (let i = 0; i < m; i++) { s += "a"; grow(); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 0],
      ],
    ],
    [
      "a top-level function writes a module-level bound [IR, standalone]",
      `let m = 0;
function grow(): void { if (m < 6) m++; }
export function run(n: number): number {
  m = n;
  let s = "";
  for (let i = 0; i < m; i++) { s += "a"; grow(); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 0],
      ],
    ],
    [
      "a class field initializer writes a module-level bound [legacy, standalone]",
      `let m = 2;
class K { x = (m = 5); }
export function run(n) {
  let s = "";
  for (let i = 0; i < m; i++) { s += "a"; if (i === n - n) new K(); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 0],
      ],
    ],
    [
      "a class field initializer writes a module-level bound [IR, standalone]",
      `let m = 2;
class K { x = (m = 5); }
export function run(n: number): number {
  let s = "";
  for (let i = 0; i < m; i++) { s += "a"; if (i === n - n) new K(); }
  return s.length;
}`,
      [
        ["run", 3],
        ["run", 2],
        ["run", 0],
      ],
    ],
  ]);
});
