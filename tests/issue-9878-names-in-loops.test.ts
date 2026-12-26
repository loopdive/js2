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
    ["another function lists them", `for (const key of Object.values(from)) to[key] = "text";`],
  ])("where %s, any property can be the one", (_, loop) => {
    const { typesOf } = flowOf(`var from = { a: "text" }, to = { b: 1 }; ${loop}
      export function run() { return to.b; }`);
    expect(typesOf("to.b")).toContain("string");
  });
});

describe.each(["wasmgc", "linear"] as const)("#9878 on %s", (backend) => {
  it.each(Object.entries(BUNDLES))("%s runs", async (_, source) => {
    const entry = `import { run } from "./bundle.js"; export function test(): number { return run(4); }`;
    const result = await compileMulti({ "bundle.js": source, "main.ts": entry }, "main.ts", {
      ...laneOptions(backend),
      allowJs: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.errors).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    expect((exports.test as () => number)()).toBe(5);
  });
});
