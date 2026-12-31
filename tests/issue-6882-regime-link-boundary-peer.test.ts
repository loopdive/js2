// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6882: `in`, for…in, `Object.keys`, calls and `typeof` on the values of another file; `typeof` of a symbol.
import { expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
class Clock {
  constructor(h) { this._h = h; }
  get hour() { return this._h; }
}
function twice(x) { return x * 2; }
const bag = { a: 1, b: 2 };
export const NS = { Clock, twice, bag };
`;

// Every probe returns a number: strings would cross the export boundary as
// native strings, which is not the question here.
const CONSUMER = `
export function hasPresent() { return ("a" in NS.bag) ? 1 : 0; }
export function hasAbsent() { return ("z" in NS.bag) ? 1 : 0; }
export function hasOnNamespace() { return ("twice" in NS) ? 1 : 0; }
export function hasOnInstance() { const c = new NS.Clock(3); return ("_h" in c ? 1 : 0) + ("hour" in c ? 10 : 0) + ("nope" in c ? 100 : 0); }
export function keys() { const k = Object.keys(NS.bag); return k.length * 100 + (k[0] === "a" ? 10 : 0) + (k[1] === "b" ? 1 : 0); }
export function forIn() { let s = ""; let n = 0; for (const k in NS.bag) { s += k; n++; } return n * 10 + (s === "ab" ? 1 : 0); }
export function callValue() { const f = NS.twice; return f(21); }
export function callApply() { return NS.twice.apply(null, [5]); }
export function callCall() { return NS.twice.call(null, 6); }
export function typeofFunction() { return typeof NS.twice === "function" ? 1 : 0; }
export function typeofClass() { return typeof NS.Clock === "function" ? 1 : 0; }
export function typeofObject() { return typeof NS.bag === "object" ? 1 : 0; }
export function typeofLocal() { const f = NS.twice; return typeof f === "function" ? 1 : 0; }
`;

const EXPECTED = {
  hasPresent: 1,
  hasAbsent: 0,
  hasOnNamespace: 1,
  hasOnInstance: 11,
  keys: 211,
  forIn: 21,
  callValue: 42,
  callApply: 10,
  callCall: 12,
  typeofFunction: 1,
  typeofClass: 1,
  typeofObject: 1,
  typeofLocal: 1,
};

it("#6882 reads and calls the values of another file", async () => {
  const exports = await exportsOfTwoFiles(PROVIDER, "NS", CONSUMER);
  expect(Object.fromEntries(Object.keys(EXPECTED).map((name) => [name, exports[name]!()]))).toEqual(EXPECTED);
});

it("#6882 the type of a symbol is never object", async () => {
  const source = `function callIt(f) { return f(1); }
function isObj(v) { return ("object" == typeof v && v !== null) || "function" == typeof v ? 1 : 0; }
export function run() { return isObj(Symbol()) * 100 + callIt((x) => 10); }`;
  const exports = await js2Exports(source, { allowJs: true, skipSemanticDiagnostics: true });
  expect(exports.run!()).toBe(10);
});
