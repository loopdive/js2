// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9628 — `Iterator.zip` and `Iterator.zipKeyed`: test262's files over the library's source in node, compiled programs,
// and which programs link the library.
import { createContext, Script } from "node:vm";
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { GLOBAL_LIBRARIES } from "../src/compiler/global-libraries.js";
import { demandedLibraries } from "../src/compiler/realm-library-supply.js";
import { JOINT_ITERATION } from "../src/stdlib/generated/iterator-library.js";
import { printedBy } from "./helpers/prepared-stdout.js";
import { failingFiles } from "./helpers/temporal-test262.js";

/**
 * V8's `map` lets a closing helper be called again; js2's does not. And the harness has no intrinsics in this realm:
 * the test for the prototype is below.
 */
const FAILS_IN_NODE = /^(suspended-yield-iterator-close-calls-(next|return)|result-is-iterator)\.js$/;

describe.each([
  ["zip", 38],
  ["zipKeyed", 44],
])("Iterator.%s", (name, count) => {
  it("passes test262's files in node", () => {
    const directory = new URL(`../test262/test/built-ins/Iterator/${name}/`, import.meta.url);
    const result = failingFiles(JOINT_ITERATION, directory);
    expect(result.count).toBe(count);
    expect(Object.entries(result.failures).filter(([file]) => !FAILS_IN_NODE.test(file))).toEqual([]);
  });
});

function linked(files: string | Record<string, string>, scriptGoal = false): readonly string[] {
  const program = typeof files === "string" ? { "main.mjs": files } : files;
  const entry = Object.keys(program)[0]!;
  const ast = analyzeMultiSource(program, entry, undefined, { allowJs: true });
  return demandedLibraries(GLOBAL_LIBRARIES, ast, scriptGoal, []).sources.map(({ library }) => library.name);
}

it("is linked to a program that names the realm's Iterator and the method", () => {
  for (const program of [
    "Iterator.zip([[1], [2]]);",
    "const { zipKeyed } = Iterator;",
    "\\u0049terator.zip([[1]]);",
    "globalThis.Iterator.zip([[1]]);",
    { "main.mjs": "import { I } from './a.mjs'; I.zip([[1]]);", "a.mjs": "export const I = Iterator;" },
  ])
    expect(linked(program)).toEqual(["joint-iteration"]);
  for (const program of [
    "import _ from './lodash.mjs'; _.zip([1], [2]);",
    "const symIterator = Symbol.iterator; function wrapperToIterator() {} export const zip = { zip: 1 };",
    "Iterator.from([1]).map((x) => x);",
  ])
    expect(linked(program)).toEqual([]);
  expect(linked({ "main.js": "var Iterator = { zip() {} }; Iterator.zip();" }, true)).toEqual([]);
});

it("reads nothing that a program adds to the prototypes", () => {
  const realm = createContext({});
  const code = `(() => { "use strict"; ${JOINT_ITERATION.replace("export {};", "")} })();
    Array.prototype[1] = "x";
    Object.prototype.get = () => {};
    JSON.stringify([...Iterator.zipKeyed({ a: [1, 2], b: [1] }, { mode: "longest" })].map(({ a, b }) => [a, typeof b]))`;
  expect(new Script(code).runInContext(realm)).toBe('[[1,"number"],[2,"undefined"]]');
});

it("runs compiled", async () => {
  const code = `
    const log = [];
    const closing = (name) => ({ next: () => ({ done: false, value: name }), return: () => (log.push(name), {}) });
    console.log(JSON.stringify([...Iterator.zip([[1, 2, 3], new Set(["a", "b"])])]));
    console.log(JSON.stringify([...Iterator.zip([[1, 2], ["a"]], { mode: "longest", padding: [0, "-"] })]));
    console.log(JSON.stringify([...Iterator.zipKeyed({ n: [1, 2], s: ["a", "b"] })]));
    try { [...Iterator.zip([[1], []], { mode: "strict" })]; } catch (error) { console.log(error.name); }
    for (const [name] of Iterator.zip([closing("x"), closing("y")])) break;
    console.log(log.join());
    const prototypeOf = Object.getPrototypeOf;
    console.log(prototypeOf(Iterator.zip([])) === prototypeOf(Iterator.from([]).map(String)));`;
  const build = await compilePreparedBenchmark(
    { files: { "main.mjs": code }, entry: "main.mjs" },
    { target: "standalone" },
  );
  if (!build.ok) throw new Error(build.error);
  expect(printedBy(build.binary).trim().split("\n")).toEqual([
    '[[1,"a"],[2,"b"]]',
    '[[1,"a"],[2,"-"]]',
    '[{"n":1,"s":"a"},{"n":2,"s":"b"}]',
    "TypeError",
    "y,x",
    "true",
  ]);
}, 120_000);
