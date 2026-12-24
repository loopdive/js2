// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9132) A literal `Function(…)` in any module of a program, and the global object that `Function("return this")()`
// answers under a name of its own, against Node.
import { describe, expect, it } from "vitest";
import { literalDynamicCodeTexts, sourcesBesideEntry } from "../src/ir/eval/literal-dynamic-code.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { packagePrintsAsNode } from "./helpers/prepared-module-agreement.js";

const ROOT = `var root = (typeof self == "object" && self && self.Object === Object && self) || Function("return this")();\n`;
const READ = "var get = (object, key) => (object == null ? undefined : object[key]);\n";

const PROGRAMS: Record<string, { entry: string; [module: string]: string }> = {
  "a text per site, of the entry and of the module": {
    entry: `import { f } from "./a.js"; const g = Function("return 1"); console.log(f(), g(), Function("return 3")());`,
    a: `const h = Function("return 2"); export const f = () => h();`,
  },
  "parameters, the name and a fresh function per run": {
    entry: `import { add, make } from "./a.js"; console.log(add(1, 2), add.length, add.name, make()(4), make() === make());`,
    a: `export const add = new Function("a", "b", "return a + b"); export function make() { return Function("x", "return x * 2"); }`,
  },
  "the global object, and undefined in strict code": {
    entry: `import { root, strict } from "./a.js"; console.log(root === globalThis, strict === undefined);`,
    a: `${ROOT}export { root }; export const strict = Function("'use strict'; return this")();`,
  },
  "a replaced global": {
    entry: `import { f } from "./a.js"; globalThis.Function = () => () => "mine"; console.log(f());`,
    a: `export const f = () => Function("return this")();`,
  },
  "a parameter of that name": {
    entry: `import { f } from "./a.js"; console.log(f((text) => () => text));`,
    a: `export const f = (Function) => Function("return this")();`,
  },
  "members of the named object": {
    entry: `import { all } from "./a.js"; console.log(all());`,
    a: `${ROOT}var S = root.Symbol, B = root.NothingHere; export const all = () => [typeof S, typeof S.iterator, typeof B].join();`,
  },
  "a built-in named beside it, called and constructed": {
    entry: `import { M, D, P } from "./a.js"; const m = new M([[1, 2]]); m.set("a", 1); console.log(m.size, m.get("a"), new D(new ArrayBuffer(2)).byteLength, typeof P.resolve, M === Map);`,
    a: `${ROOT}${READ}export const M = get(root, "Map"), D = get(root, "DataView"), P = get(root, "Promise");`,
  },
  "a parameter that takes it by an assignment, as lodash's context does": {
    entry: `import { size } from "./a.js"; console.log(size([1, 2, 2]));`,
    a: `${ROOT}function run(context) { context = context == null ? root : context; var Set = context.Set, max = context.Math.max; return (list) => max(new Set(list).size, 0); } export const size = run();`,
  },
  "iterables given to a constructor the object may replace": {
    entry: `import { put } from "./a.js"; const it = { [Symbol.iterator]() { return [1, 1, 2][Symbol.iterator](); } }; put({}, "Set", 1); console.log(new Set(it).size, [...new Map([[1, 2]]).keys()].join());`,
    a: `${ROOT}export const put = (object, key, value) => { object[key] = value; }; export const f = () => { root.Set = 1; root.Map = 2; };`,
  },
  "another name of the same spelling": {
    entry: `import { f } from "./a.js"; console.log(f({ Set: 3 }), new Set([1, 1]).size);`,
    a: `${ROOT}export const f = (root) => { root.Map = 4; return [root.Set, root.Map].join(); }; root.nothing;`,
  },
  "a site in a cycle of modules and one only import() reaches": {
    entry: `import { a } from "./a.js"; console.log(a()); import("./z.js").then(({ late }) => console.log(late));`,
    a: `import { b } from "./b.js"; export function a() { return b() + Function("return 'a'")(); } export const own = "o";`,
    b: `import { own } from "./a.js"; export function b() { return own + Function("return 'b'")(); }`,
    z: `export const late = Function("return 'z'")();`,
  },
  "a write by a key that is known when it runs": {
    entry: `import { put } from "./a.js"; put("Map", 5); console.log(typeof Map, Map);`,
    a: `${ROOT}export const put = (key, value) => { root[key] = value; return root.Map; };`,
  },
};

describe("#9132 a package prints what Node prints", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_what, { entry, ...modules }) => {
    const files = Object.entries(modules).map(([name, text]) => [`${name}.js`, text]);
    await packagePrintsAsNode({ "entry.mjs": entry, ...Object.fromEntries(files) });
  });
});

it("#9132 the sites of other sources are numbered after the entry's, by file name", () => {
  const files = {
    "entry.js": `import "./b.js"; import "./a.js"; Function("return 0"); eval("1");`,
    "a.js": `Function("return 1"); export {};`,
    "b.js": `new Function("return 2"); eval("2"); export {};`,
  };
  const { sourceFiles, entryFile } = analyzeMultiSource(files, "entry.js", undefined, { allowJs: true });
  const others = sourcesBesideEntry(sourceFiles, entryFile);
  const texts = literalDynamicCodeTexts("entry.js", files["entry.js"], false, others).filter(
    ({ kind }) => kind === "function",
  );
  expect(texts.map(({ name, text }) => [name, /return \d/.exec(text)![0]])).toEqual([
    ["<function:0>.js", "return 0"],
    ["<function:1>.js", "return 1"],
    ["<function:2>.js", "return 2"],
  ]);
});
