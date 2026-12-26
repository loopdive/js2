// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8323) A program with a Symbol of its own looks up @@toPrimitive to convert an object, and finds Date.prototype's.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const SETUP = `const symbol = Symbol("s"); const id = (x) => x;\n`;

async function printed(source: string): Promise<string> {
  const result = await compile(source, {
    ir: true,
    fileName: "program.mjs",
    target: "standalone",
    optimize: false,
  });
  if (!result.success) throw new Error(result.errors[0]?.message);
  return printedBy(result.binary).trim();
}

const CASES: readonly (readonly [name: string, source: string, expected: string])[] = [
  ["subtracts a number", `console.log(id(new Date(1234)) - 34);`, "1200"],
  ["compares", `console.log(+id(new Date(5)), id(new Date(1)) < id(new Date(2)));`, "5 true"],
  ["adds as a string", `const d = new Date(7); console.log(id(d) + 1 === d.toString() + "1");`, "true"],
  ["equals its string", `const d = new Date(7); console.log(id(d) == d.toString());`, "true"],
  [
    "calls the date's own methods",
    `const d = new Date(7); d.valueOf = () => 5; d.toString = () => "t"; console.log(id(d) + 1, id(d) * 2);`,
    "t1 10",
  ],
  ["finds a method by its name", `console.log(id({ [Symbol.toPrimitive]: (hint) => hint }) + "");`, "default"],
  [
    "finds one by a computed name",
    `const name = ["to", "Primitive"].join(""); console.log(id({ [Symbol[name]]: (hint) => hint }) + "");`,
    "default",
  ],
  [
    "finds one whose symbol came from another binding",
    `const { toPrimitive } = Symbol; console.log(id({ [toPrimitive]: (hint) => hint }) + "");`,
    "default",
  ],
  [
    "finds one whose symbol came from what Symbol.valueOf answers",
    `const key = Symbol.valueOf().toPrimitive; console.log(id({ [key]: (hint) => hint }) + "");`,
    "default",
  ],
  [
    "asks an heir of Date.prototype for its string",
    `const d = Object.create(Date.prototype); d.valueOf = () => 5; d.toString = () => "t"; console.log(id(d) + 1);`,
    "t1",
  ],
  [
    "splits by a RegExp where the program lists symbols",
    `Object.getOwnPropertySymbols({}); console.log("a-b".split(id(/-/)).join());`,
    "a,b",
  ],
  ["converts a Symbol object", `const o = Object(symbol); console.log(id(o) == symbol);`, "true"],
  [
    "asks a proxy for the method",
    `const keys = [];
     const p = new Proxy({}, { get(t, k) { keys.push(typeof k); return k === "toString" ? () => "p" : undefined; } });
     console.log(id(p) + "", keys[0]);`,
    "p symbol",
  ],
];

describe("conversion to a primitive in a program that holds a Symbol", { timeout: 60_000 }, () => {
  it.each(CASES)("%s", async (_, source, expected) => {
    expect(await printed(SETUP + source)).toBe(expected);
  });

  it.each(["1", "Symbol.toPrimitive"])("converts a Date where Symbol is a parameter, read as %s", async (read) => {
    const source = `const id = (x) => x; const f = (Symbol) => [Symbol, ${read}]; f({});
      const d = new Date(7); console.log(id(d) + 1 === String(d) + "1", id(d) == String(d));`;
    expect(await printed(source)).toBe("true true");
  });
});
