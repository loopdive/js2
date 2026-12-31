// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7291 — a text that a loop builds with `+=` (`let s = ""; for (…) s += e`).
// Every program answers as in Node.
import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

/** Folds `inner()`'s string into one number. */
const HASHED_TEST = `
export function test(): number { const s = inner(); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1000003; return h + s.length * 1000003; }`;

const CASES: Record<string, string> = {
  "the #1580 string-hash shape": `
function build(n: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz012345";
  let text = "";
  for (let i = 0; i < n; i++) { const a = (i * 13) & 31; const b = (a + 7) & 31; text += alphabet.charAt(a); text += alphabet.charAt(b); text += ";"; }
  return text;
}
function inner(): string { return build(50); }`,
  "charAt out of range and at NaN appends nothing / the first unit": `
function build(n: number): string {
  const a = "xyz";
  let s = "";
  for (let i = 0; i < n; i++) { s += a.charAt(i * 2 - 3); s += a.charAt(NaN); }
  return s;
}
function inner(): string { return build(6); }`,
  "charAt on a concatenated (non-flat) receiver flattens it": `
function build(n: number): string {
  let r = "abc";
  r = r + "defg";
  let s = "";
  for (let i = 0; i < n; i++) { s += r.charAt(i % 7); }
  return s;
}
function inner(): string { return build(20); }`,
  "a fractional and a negative bound size the presized buffer by ceil": `
function build(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) { s += "ab"; s += "c"; }
  return s;
}
function inner(): string { return build(2.5) + "|" + build(0.5) + "|" + build(-3) + "|" + build(0); }`,
  "an exported builder also called in the file": `
export function run(n: number): number {
  const alphabet = "abcdefghijklmnopqrstuvwxyz012345";
  let text = "";
  for (let i = 0; i < n; i++) { const a = (i * 13) & 31; const b = (a + 7) & 31; text += alphabet.charAt(a); text += alphabet.charAt(b); text += ";"; }
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return hash | 0;
}
function inner(): string { return "" + run(10) + "|" + run(1000); }`,
  "a surrogate pair split by charAt keeps both units": `
function build(n: number): string {
  const a = "a\\uD83D\\uDE00b";
  let s = "";
  for (let i = 0; i < n; i++) s += a.charAt(i % 4);
  return s;
}
function inner(): string { return build(9) + "|" + build(9).length; }`,
  "multi-unit and computed string appends across growth": `
function build(n: number): string {
  const a = "p\u00e9r";
  let s = "";
  for (let i = 0; i < n; i++) { s += "-"; s += "ok"; s += a; s += a.charAt(i % 3); }
  return s;
}
function inner(): string { return build(40); }`,
  "break and continue": `
function build(n: number): string {
  const a = "0123456789";
  let s = "";
  for (let i = 0; i < n; i++) { if (i % 3 === 0) continue; if (i > 20) break; s += "x"; s += a.charAt(i % 10); }
  return s;
}
function inner(): string { return build(100); }`,
  "a number append": `
function build(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) { s += i; s += i * 0.5; }
  return s;
}
function inner(): string { return build(40); }`,
  "an append that throws leaves the builder consistent": `
function piece(i: number): string { if (i % 4 === 2) throw new Error("p" + i); return "q" + i; }
function build(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) { try { s += piece(i); } catch (e) { s += "!"; } }
  return s;
}
function inner(): string { return build(12); }`,
  "a text that a closure reads": `
function build(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += "c";
  const read = () => s + "/" + s.length;
  return read();
}
function inner(): string { return build(7); }`,
  "a text built in a generator": `
function* gen(n: number): Generator<string> {
  let s = "";
  for (let i = 0; i < n; i++) s += "g";
  yield s;
}
function inner(): string { return gen(5).next().value; }`,
};

it.each(Object.entries(CASES))("#7291 %s", async (_, source) => {
  const { js2, node } = await bothAnswers(source + HASHED_TEST, "test");
  expect(js2).toBe(node);
});
