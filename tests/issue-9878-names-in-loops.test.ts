// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9878) A bundler's loop that gives a module object its exports pairs each name with its own function.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { laneOptions } from "./helpers/backend-parity.js";

const LIBRARY = `
  function Box(v) { this.v = v; }
  function open(box) { return (box).v + 1; }`;
const RUN = `
  export function run(n) { return lib.open(new lib.Box(n | 0)); }`;

const DEFINE = `var define = Object.defineProperty;
  var publish = (target, all) => { for (var name in all) define(target, name, { get: all[name], enumerable: true }); };`;

/** Programs whose `lib` has a getter for `Box` and one for `open`. */
const BUNDLES: Readonly<Record<string, string>> = {
  "a loop over the names": `${DEFINE} var lib = {};
    publish(lib, { Box: () => Box, open: () => open }); ${LIBRARY} ${RUN}`,
  "a minified loop": `var d=Object.defineProperty,e=(t,r)=>{for(var n in r)d(t,n,{get:r[n],enumerable:!0})},lib={};
    e(lib,{Box:()=>Box,open:()=>open}); ${LIBRARY} ${RUN}`,
  "one helper for two modules": `${DEFINE} var lib = {}, other = {};
    publish(lib, { Box: () => Box, open: () => open }); publish(other, { one: () => 1 }); ${LIBRARY} ${RUN}`,
  "a helper that asks for the names": `
    var req = { has: (object, name) => Object.prototype.hasOwnProperty.call(object, name) };
    req.define = (exports, all) => {
      for (var key in all)
        if (req.has(all, key) && !req.has(exports, key))
          Object.defineProperty(exports, key, { enumerable: true, get: all[key] });
    };
    var lib = {}; req.define(lib, { Box: () => Box, open: () => open }); ${LIBRARY} ${RUN}`,
  "a helper that copies": `
    var names = Object.getOwnPropertyNames, has = Object.prototype.hasOwnProperty;
    var copy = (to, from) => {
      for (let key of names(from))
        if (!has.call(to, key)) Object.defineProperty(to, key, { get: () => from[key], enumerable: true });
      return to;
    };
    ${LIBRARY} var lib = copy({}, { Box, open }); ${RUN}`,
  "a bundle in a function": `var bundle = (() => { ${DEFINE} var lib = {}, all = {};
      publish(all, { run: () => run }); publish(lib, { Box: () => Box, open: () => open });
      ${LIBRARY} ${RUN.replace("export ", "")} return all; })();
    export const run = bundle.run;`,
};

/** Programs where a turn does something for the code around it or for a later turn, with what `run` gives. */
const AFTER_A_TURN: Readonly<Record<string, readonly [string, number]>> = {
  "a var of the body is read after the loop": [
    `function find(all) { for (var k in all) { var hit = all[k]; if (hit.v === 4) break; } return hit; }
     ${LIBRARY} export function run() { return find({ a: new Box(1), b: new Box(4), c: { z: 1, v: 9 } }).v; }`,
    4,
  ],
  "a var of the body is read in the next turn": [
    `export function run() { var from = { a: 7, b: 9 }, to = { a: 0, b: 0 };
      for (const k in from) { to[k] = v === undefined ? 0 : v + 1; var v = from[k]; } return to.b; }`,
    8,
  ],
  "a function made in a turn finds the last name in a var": [
    `var from = { a: 1, b: "t" }, to = { a: 0, b: "x" }, all = [];
     for (var k in from) { const v = from[k]; all.push(() => { to[k] = v; }); }
     all[0](); export function run() { return to.b + 1; }`,
    2,
  ],
  "a text has several indexes": [
    `var all = []; for (const i in "ab") { const o = { x: 1 }; all.push(o); }
     all[0].x = "s"; export function run() { return all[1].x + 1; }`,
    2,
  ],
  "a turn is a loop itself": [
    `var all = []; for (const k in { a: 1 }) for (let i = 0; i < 2; i++) all.push({ x: 1 });
     all[0].x = "s"; export function run() { return all[1].x + 1; }`,
    2,
  ],
  "arrays have an iterator of the program": [
    `var to = { b: 1 }; Array.prototype[Symbol.iterator] = function* () { yield "b"; };
     for (const k of Object.keys({ a: 1 })) to[k] = "text"; export function run() { return to.b === "text" ? 1 : 0; }`,
    1,
  ],
};

function flowOf(source: string) {
  const { entryFile, checker } = analyzeMultiSource({ "./main.js": source }, "./main.js", undefined, { allowJs: true });
  const known = knownTypes(entryFile, checker, { isCompiled: true });
  /** What the first expression with this text can be. */
  const typesOf = (text: string): readonly string[] => {
    const find = (node: ts.Node): ts.Node | undefined =>
      ts.isExpression(node) && node.getText() === text ? node : ts.forEachChild(node, find);
    const { types, open } = known.expression(find(entryFile) as ts.Expression);
    return [...types].map((type) => (typeof type === "string" ? type : type.name)).concat(open ? ["unknown"] : []);
  };
  const accessors = new Set([...known.flow.objects()].flatMap((object) => [...object.accessorNames()]));
  return { accessors, typesOf };
}

describe("#9878 names that a loop goes through", () => {
  it.each(Object.entries(BUNDLES))("%s: only the spelled names have getters", (_, source) => {
    const { accessors, typesOf } = flowOf(source);
    expect(accessors).toContain("Box");
    expect(accessors).toContain("open");
    expect(accessors).not.toContain("");
    expect(accessors).not.toContain("undefined");
    expect(typesOf("(box)")).toEqual(["Box"]);
    expect(typesOf("(box).v")).not.toContain("unknown");
  });

  it("each name gets its own value", () => {
    const { typesOf } = flowOf(`var from = { a: 1, b: "text" }, to = {};
      for (const key in from) to[key] = from[key];
      export function run() { return [to.a, to.b].length; }`);
    expect(typesOf("to.a")).not.toContain("string");
    expect(typesOf("to.b")).not.toContain("int32");
  });

  it.each([
    ["the loop changes its variable", `for (var key in from) { key = key + "x"; to[key] = from[key]; }`],
    ["the names are not known", `for (const key in JSON.parse('{"a":1}')) to[key] = "text";`],
    ["another function lists them", `for (const key of Object.values(from)) to[key.toLowerCase()] = "text";`],
  ])("where %s, any property can be the one", (_, loop) => {
    const { typesOf } = flowOf(`var from = { a: "text" }, to = { b: 1 }; ${loop}
      export function run() { return to.b; }`);
    expect(typesOf("to.b")).toContain("string");
  });
});

describe("#9878 what is no name's own", () => {
  it.each([
    ["a var of the body", `for (const k in from) { var v = from[k]; }`, "v"],
    ["a var of a pattern", `for (const k in from) { var { v } = { v: from[k] }; }`, "v"],
    ["a function that reads the loop's var later", `for (var k in from) { var get = () => from[k]; }`, "get()"],
    ["each index of a text", `var v = [0, 0]; for (const i in "ab") v[i] = "text";`, "v[1]"],
  ])("%s", (_, loop, read) => {
    const { typesOf } = flowOf(`var from = { a: 1, b: "text" }; ${loop} export function run() { return (${read}); }`);
    expect(typesOf(`(${read})`)).toContain("string");
  });

  it.each([
    ["the iterator", `Array.prototype[Symbol.iterator] = function* () { yield "b"; };`],
    ["its next", `Object.getPrototypeOf([][Symbol.iterator]()).next = () => ({ done: true, value: "b" });`],
  ])("names of a list where the program replaces %s of arrays", (_, change) => {
    const { typesOf } = flowOf(`${change} var to = { b: 1 }; for (const k of Object.keys({ a: 1 })) to[k] = "text";
      export function run() { return to.b; }`);
    expect(typesOf("to.b")).toContain("string");
  });

  it("many names in many calls take no longer than without them", () => {
    const names = Array.from({ length: 200 }, (_, i) => `a${i}: ${i}`).join();
    const calls = Array.from({ length: 200 }, (_, i) => `copy({}, { b${i}: 1, ${names} });`).join("\n");
    const start = performance.now();
    flowOf(`function copy(to, from) { for (const k in from) to[k] = from[k]; } ${calls} export function run() {}`);
    expect(performance.now() - start).toBeLessThan(10_000);
  });
});

describe.each(["wasmgc", "linear"] as const)("#9878 on %s", (backend) => {
  it.each([
    ...Object.entries(BUNDLES).map(([name, source]) => [name, source, 5] as const),
    ...Object.entries(AFTER_A_TURN).map(([name, [source, answer]]) => [name, source, answer] as const),
  ])("%s", async (_, source, answer) => {
    const entry = `import { run } from "./bundle.js"; export function test(): number { return run(4); }`;
    const result = await compileMulti({ "bundle.js": source, "main.ts": entry }, "main.ts", {
      ...laneOptions(backend),
      allowJs: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.errors).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    expect((exports.test as () => number)()).toBe(answer);
  });
});
