// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9700) A program that replaces a step of the language's iterators gets the values that its own step answers. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import type { ts } from "../src/ts-api.js";

const FIRST = "function first(list) { for (const x of list) return x; }";
/** Each iterator gives "own" twice then, whatever it iterates. */
const replaced = (iterator: string): string =>
  `let left = 2; Object.getPrototypeOf(${iterator}).next = () => ({ done: left-- === 0, value: "own" });`;

const typeOf = (source: string) => {
  const { entryFile, checker } = analyzeMultiSource({ "./main.js": source }, "./main.js", undefined, { allowJs: true });
  const last = entryFile.statements.at(-1) as ts.ExpressionStatement;
  return knownTypes(entryFile, checker, { isCompiled: true }).expression(last.expression);
};

const run = async (source: string, target: "standalone" | "linear"): Promise<unknown> => {
  const wholeProgram = { kind: "prepared-program-required", version: 1 } as const;
  const options = { allowJs: true, skipSemanticDiagnostics: true, target, wholeProgram } as const;
  const result = await compileMulti({ "./main.js": source }, "./main.js", options);
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return (instance.exports.run as () => number)();
};

describe("#9700: a program that replaces a step of the language's iterators", () => {
  it.each([
    ["an array", "[].values()", "[1, 2]"],
    ["a Map's values", "new Map().values()", "new Map([[1, 2]]).values()"],
    ["a generator", "Object.getPrototypeOf((function* () {})())", "(function* () { yield 1; })()"],
  ])("knows that the elements of %s can be the program's", (_, iterator, iterable) => {
    expect(typeOf(`${replaced(iterator)} ${FIRST} first(${iterable});`).types).toContain("string");
  });

  it("knows it of the characters of a string", () => {
    const numbers = replaced('""[Symbol.iterator]()').replace('"own"', "7");
    expect(typeOf(`${numbers} ${FIRST} first("ab");`).types).toContain("int32");
  });

  it("knows it of a getter in the place of a step, and of a function that the file does not create", () => {
    const steps = "Object.getPrototypeOf([].values())";
    const getter = `Object.defineProperty(${steps}, "next", { get: () => () => ({ done: false, value: "own" }) });`;
    expect(typeOf(`${getter} ${FIRST} first([1, 2]);`).types).toContain("string");
    expect(typeOf(`${steps}.next = globalThis.step; ${FIRST} first([1, 2]);`).open).toBeDefined();
  });

  it.each([
    ["an array", "[1, 2].values()"],
    ["a generator", "(function* () { yield 1; })()"],
  ])("knows it where the iterator of %s was made before", (_, iterator) => {
    const later = `const it = ${iterator}; Object.getPrototypeOf(it).next = () => ({ done: false, value: "own" });`;
    expect(typeOf(`${later} it.next().value;`).types).toContain("string");
    expect(typeOf(`${later} ${FIRST} first(it);`).types).toContain("string");
  });

  it("knows it where a function of the language takes the place of a step or of an iteration", () => {
    const step = "const steps = Object.getPrototypeOf([].values()); steps.next = Object.prototype.valueOf;";
    const keys =
      'const all = { a: 1, z: "own" }; let found = 0; for (const key of Object.keys({ a: 1 })) found = all[key];';
    expect(typeOf(`${step} steps.value = "z"; ${keys} found;`).types).toContain("string");
    const entries = "Array.prototype[Symbol.iterator] = Array.prototype.entries;";
    expect(typeOf(`${entries} ${FIRST} first([1, 2]);`).open).toBeDefined();
    const own = "String.prototype[Symbol.iterator] = function* () { yield 1; };";
    expect(typeOf(`${own} ${FIRST} first("ab");`).open).toBeDefined();
  });

  it("still knows the elements where the program leaves the steps alone", () => {
    const { types, open } = typeOf(`${FIRST} first([1, 2]);`);
    expect(open).toBeUndefined();
    expect([...types].sort()).toEqual(["int32", "undefined"]);
  });

  it.each(["standalone", "linear"] as const)("answers as Node does: %s", async (target) => {
    const all = "function all(list) { let sum = 0; for (const x of list) sum += x; return sum; }";
    const length = 'export function run() { return +(all([1, 2]) + "").length; }';
    expect(await run(`${replaced("[].values()")} ${all} ${length}`, target)).toBe(7);
    const twice =
      "function twice(x) { return (x + x).length; } export function run() { return +twice(first([1, 2])); }";
    expect(await run(`${replaced("[].values()")} ${FIRST} ${twice}`, target)).toBe(6);
  });
});
