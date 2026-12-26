// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9700) A program that replaces a built-in gets what its own code answers, and no type of the built-in. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

const FIRST = "function first(list) { for (const x of list) return x; }";
const NEXT =
  'const steps = Object.getPrototypeOf([][Symbol.iterator]()); steps.next = () => ({ done: false, value: "own" });';

/** What replaces the built-in, and an expression whose value is the text "own" then. */
const REPLACED: Record<string, readonly [string, string]> = {
  "the iteration of arrays": [
    `Array.prototype[Symbol.iterator] = function* () { yield "own"; }; ${FIRST}`,
    "first([1, 2])",
  ],
  "the same with defineProperty": [
    `Object.defineProperty(Array.prototype, Symbol.iterator, { value: function* () { yield "own"; } }); ${FIRST}`,
    "first([1, 2])",
  ],
  "what a spread gives": [
    'Array.prototype[Symbol.iterator] = function* () { yield "own"; }; function same(x) { return x; }',
    "same(...[1, 2])",
  ],
  "the iteration of a Set": [
    `Set.prototype[Symbol.iterator] = function* () { yield "own"; }; ${FIRST}`,
    "first(new Set([1]))",
  ],
  "the steps of array iterators": [`${NEXT} ${FIRST}`, "first([1, 2])"],
  "a step that the program asks for": [NEXT, "[1][Symbol.iterator]().next().value"],
  "a global object": ['globalThis.Math = { floor() { return "own"; } };', "Math.floor(3.5)"],
  "a global function": ['globalThis.Number = () => "own";', 'Number("12")'],
  "a global by defineProperty": [
    'Object.defineProperty(globalThis, "Math", { value: { floor() { return "own"; } } });',
    "Math.floor(3.5)",
  ],
  "a global under a computed name": [
    'for (const name of ["isNaN", "isFinite"]) globalThis[name] = () => "own";',
    "isNaN(1)",
  ],
  "a global by the name of the object alone": [
    'function install(target) { target.isNaN = () => "own"; } install(globalThis);',
    "isNaN(1)",
  ],
};
const cases = Object.entries(REPLACED).map(([what, [change, read]]) => ({ what, change, read }));

const typeOf = (source: string) => {
  const { entryFile, checker } = analyzeMultiSource({ "./main.js": source }, "./main.js", undefined, { allowJs: true });
  const last = entryFile.statements.at(-1) as ts.ExpressionStatement;
  return knownTypes(entryFile, checker, { isCompiled: true }).expression(last.expression);
};

const wholeProgram = { kind: "prepared-program-required", version: 1 } as const;
const run = async (files: Record<string, string>, target: "standalone" | "linear"): Promise<unknown> => {
  const options = { allowJs: true, skipSemanticDiagnostics: true, target, wholeProgram } as const;
  const result = await compileMulti(files, "./main.js", options);
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return (instance.exports.run as () => number)();
};

describe("#9700: a program that replaces a built-in", () => {
  it.each(cases)("does not trust the type of $what", ({ change, read }) => {
    expect(typeOf(`${change} ${read};`).open).toBeDefined();
  });

  it("still knows the types of built-ins that it leaves alone", () => {
    const { open, types } = typeOf(`${FIRST} globalThis.mine = 1; Math.mine = 2; first([1, 2]) + Math.floor(3.5);`);
    expect(open).toBeUndefined();
    expect([...types].every((type) => type === "number" || type === "int32")).toBe(true);
  });

  it.each([
    ["the iteration of arrays", "the iteration of a Set", "a global object", "a global function"],
    ["the same with defineProperty", "a global by defineProperty"],
    ["the steps of array iterators"],
  ])("answers as Node does: %s", async (...names) => {
    const rows = names.map((name) => REPLACED[name]!);
    const changes = rows.map(([change]) => change.replace(FIRST, "")).join("\n");
    const lengths = rows.map(([, read]) => `add(${read}, "").length`).join(" + ");
    const main = `${changes} ${FIRST} function add(a, b) { return a + b; }
      export function run() { return +(${lengths}); }`;
    const answers = await Promise.all(
      (["standalone", "linear"] as const).map((target) => run({ "./main.js": main }, target)),
    );
    expect(answers).toEqual([3 * rows.length, 3 * rows.length]);
  });
});
