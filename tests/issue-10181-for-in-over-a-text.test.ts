// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10181) A for-in over a value that nothing types walks the object of a primitive: a string's indices, and what a
// program adds to the prototypes. It stopped the program.

import { expect, it } from "vitest";
import { runWasiCommand } from "./helpers/wasi-command.js";

const NAMES = `const names = (value) => { const out = []; for (const key in value) out.push(key); return out.join(); };`;

const answersOf = async (source: string): Promise<string[]> => {
  const { out } = await runWasiCommand(`${NAMES}\n${source}`, { compile: { fileName: "program.js" } });
  return out.trimEnd().split("\n");
};

it("walks a text where the function gets an array and an object too", async () => {
  const program = `
    function only(s) { let r = ""; for (const i in s) r += s[i] === "*" ? "s" : "."; return r === "s." ? 1 : 0; }
    for (let n = 0; n < 4; n++) console.log(only([["*"], "*a", "*a", {}][n & 3]));`;
  expect(await answersOf(program)).toEqual(["0", "1", "1", "0"]);
}, 120_000);

it("walks every other primitive as an object without names", async () => {
  const program = `for (const value of ["ab", "", 5, true, null, undefined, 7n, Symbol("a"), [1, , 3], { b: 1, 1: 0 }])
    console.log("[" + names(value) + "]");`;
  expect(await answersOf(program)).toEqual(["[0,1]", ...Array(7).fill("[]"), "[0,2]", "[1,b]"]);
}, 120_000);

it("lists what the program adds to the prototypes", async () => {
  const program = `
    String.prototype.extra = 1; Number.prototype.more = 1; BigInt.prototype.big = 1; Symbol.prototype.sign = 1;
    for (const value of ["ab", 3, 3n, Symbol()]) console.log(names(value));`;
  expect(await answersOf(program)).toEqual(["0,1,extra", "more", "big", "sign"]);
}, 120_000);
