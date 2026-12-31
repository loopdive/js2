// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — `Number(v)` of values that are known only at run time, in the module's own setup, and with `Number` rebound.
import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const DYNAMIC = `
function conv(x) { return Number(x); }
export function run() {
  var n = 0;
  if (conv({ valueOf: function () { return 7; } }) === 7) n += 1;
  if (conv([5]) === 5) n += 2;
  if (conv("0x10") === 16) n += 4;
  if (conv(null) === 0) n += 8;
  if (conv(undefined) !== conv(undefined)) n += 16;
  if (conv(true) === 1) n += 32;
  if (conv("abc") !== conv("abc")) n += 64;
  if (conv(new Number(9)) === 9) n += 128;
  if (conv({ toString: function () { return "12"; } }) === 12) n += 256;
  var threw = 0; try { conv(Symbol()); } catch (e) { threw = e instanceof TypeError ? 1 : 2; }
  if (threw === 1) n += 512;
  if (conv([]) === 0 && conv([1, 2]) !== conv([1, 2])) n += 1024;
  return n;
}`;

const MODULE_INIT = `
const a = Number("0x10") + Number(" 42 ") + Number("") + Number(true) + Number(false) + Number(null);
const b = Number();
const c = Number(Number.MAX_VALUE) === Number.MAX_VALUE && Number(Number.NaN) !== Number(Number.NaN);
const d = Number(-0) === 0 && 1 / Number(-0) === Number.NEGATIVE_INFINITY;
export function run() { var n = 0; if (a === 59) n += 1; if (b === 0) n += 2; if (c) n += 4; if (d) n += 8; return n; }`;

const REBOUND = `
var Number = function (x) { return 7; };
function viaShadow(x) { return Number(x); }
export function run() { return viaShadow("1") === 7 ? 1 : 0; }`;

it.each([
  ["of a dynamic value", DYNAMIC, 2047],
  ["in the module's setup", MODULE_INIT, 15],
  ["with another function named Number", REBOUND, 1],
])("Number(v) %s answers as in Node", async (_, source, answer) => {
  expect(await bothAnswers(source, "run")).toEqual({ js2: answer, node: answer });
});
