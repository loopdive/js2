// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// `indexOf` with a needle that is known while compiling, and with needles that are not.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

/** What `test` answers, which has to be what it answers in Node. */
async function indexIn(source: string, ...args: unknown[]): Promise<unknown> {
  const { js2, node } = await bothAnswers(source, "test", args, { optimize: 4 });
  expect(js2).toBe(node);
  return js2;
}

describe("native constant-needle indexOf", () => {
  it("finds and misses a short const-alias needle from dynamic receivers and positions", async () => {
    const source = `
      export function test(which: number, from: number): number {
        const texts: string[] = ["xxjumpyy", "no match", "jump", "jumpjump"];
        const text = texts[which];
        const needle = "jump";
        return text.indexOf(needle, from);
      }
    `;
    expect(await indexIn(source, 0, 0)).toBe(2);
    expect(await indexIn(source, 1, 0)).toBe(-1);
    expect(await indexIn(source, 2, -20)).toBe(0);
    expect(await indexIn(source, 3, 1)).toBe(4);
    expect(await indexIn(source, 3, 20)).toBe(-1);
  });

  it("compares UTF-16 code units and flattens rope receivers", async () => {
    const source = `
      export function test(count: number): number {
        let text = "head";
        for (let i = 0; i < count; i = i + 1) text = text + "x";
        text = text + "💡tail";
        const needle = "💡";
        return text.indexOf(needle);
      }
    `;
    expect(await indexIn(source, 0)).toBe(4);
    expect(await indexIn(source, 1)).toBe(5);
    expect(await indexIn(source, 7)).toBe(11);
  });

  it.each([
    [
      "through two names",
      `export function test(text: string): number { const a = "jump"; const b = a; return text.indexOf(b); }`,
    ],
    [
      "that a branch changes",
      `export function test(text: string, choose: number): number {
         let needle = "jump";
         if (choose) needle = "none";
         return text.indexOf(needle);
       }`,
    ],
    [
      "from a list",
      `export function test(text: string, choose: number): number {
         const needles = ["jump", "none"];
         return text.indexOf(needles[choose]);
       }`,
    ],
    ["of one character", `export function test(text: string): number { return text.indexOf("x"); }`],
    ["of nine characters", `export function test(text: string): number { return text.indexOf("123456789"); }`],
  ])("finds a needle %s", async (_, source) => {
    for (const text of ["none", "xxjump", "123456789", ""])
      for (const choose of [0, 1]) await indexIn(source, text, choose);
  });
});
