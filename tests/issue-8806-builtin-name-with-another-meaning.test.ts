// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8806 — a built-in stays readable by its name where the program gives that name to a local too, and as `{ Map }`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolvesBelowGlobal, resolvesBelowScript } from "../src/ir/analysis/ast-scope.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
const row = (name: string, body: string) => it(name, () => agrees(body), 180000);

describe("#8806: a local named like a built-in leaves the built-in alone", () => {
  row(
    "a parameter, a const, a let that is written, a pattern, a nested function, a catch variable",
    `
      function param(Map) { return Map; }
      function local() { const Set = 5; let Math = 1; Math = 6; Math += 1; [Math] = [Math + 1]; return Set + Math; }
      function pattern(o) { const { JSON, Symbol: own } = o; return JSON + own; }
      function nested() { function Object() { return 9; } return Object(); }
      var caught = "";
      try { throw 4; } catch (Number) { caught = Number; }
      var out = [param(3), local(), pattern({ JSON: 1, Symbol: 2 }), nested(), caught].join();
      out += [new Map([[1, 2]]).size, new Set([1, 2]).size, Math.max(3, 4), JSON.stringify([1])].join();
      out += [Object.keys({ a: 1, b: 2 }).length, Number("7"), typeof Symbol.iterator, typeof Map].join();
    `,
  );

  row(
    "a block's const and a loop's let",
    `
      var out = "";
      { const Map = 5; out += Map; }
      for (let Set = 0; Set < 2; Set++) out += Set;
      for (const Math of [7]) out += Math;
      out += new Map([[1, 2]]).size + new Set([1]).size + Math.min(8, 9);
    `,
  );

  row(
    "Node's own shape: built-ins copied to an object and taken from it again under their names",
    `
      const primordials = {};
      primordials["Map"] = Map; primordials["Promise"] = Promise; primordials["Array"] = Array;
      const user = (function () {
        const { Map, Promise, Array } = primordials;
        return () => new Map([[1, 2]]).size + typeof Promise + Array.isArray([]);
      })();
      var out = user() + new Map().size + typeof Promise + (Array === primordials.Array);
    `,
  );

  row(
    "the block function of a sloppy function, which is that function's var",
    `
      function f() { { function Map() { return 5; } } return typeof Map; }
      function g(Set) { return Set; }
      var out = g(1) + new Set([1, 2]).size + typeof g;
    `,
  );
});

describe("#8806: a shorthand property names the built-in it reads", () => {
  row(
    "at top level, in a function, beside a local of the program",
    `
      const mine = 3;
      const o = { Map, Math, mine, undefined, NaN };
      function make() { return { Set, Reflect }; }
      function shadowed(Map) { return { Map }.Map; }
      var out = [o.Map === Map, o.Math.max(1, 2), o.mine, o.undefined, o.NaN, make().Set === Set].join();
      out += [make().Reflect === Reflect, shadowed(8), Object.keys(o)].join();
    `,
  );
});

describe("#8806: a script's `var X;` binds nothing where the global object has X (#7672)", () => {
  row("beside a function's own X", `var Map; function f() { const Map = 2; return Map; } var out = f() + typeof Map;`);
  row(
    "beside a block's own X, written",
    `var Map; { let Map = 1; Map = 2; } var out = new Map([[1, 2]]).size + typeof Map;`,
  );
});

describe("#8806: a name the program rebinds is not the built-in", () => {
  row(
    "a script's own var",
    `var Map = 1; function local(Map) { return Map; } var out = local(2) + typeof Map + typeof Set;`,
  );

  row(
    "a script's own let",
    `
      let WeakMap = function () { return 6; };
      function read() { return WeakMap(); }
      var out = "" + read() + typeof Map + typeof WeakMap;
    `,
  );

  // (#9307) The global object stores a built-in the program writes under its bare name.
  for (const [how, write] of [
    ["a write in a function beside another function's local", `function w() { Map = 1; } w();`],
    ["a write by a pattern", `[Map] = [1];`],
    ["a write in a block whose const ended", `{ const Map = 2; } Map = 1;`],
  ] as const)
    row(how, `function local(Map) { return Map; } ${write} var out = local(1) + typeof Map;`);

  it("a script's function", async () => {
    const source = `function local(Map) { return Map; } function Map() { return 1; } Map(); var out = local(1) + typeof Map;`;
    const { success } = await compileAfterRpc(source, runnerOptions());
    // The Prepared path has no store for a built-in replaced this way: it may refuse or abort, but not answer "function".
    if (success) await abortsAtRunTime(source, runnerOptions(), undefined, freshRealmOut);
  }, 180000);

  // (#8762) The global object stores a built-in the program writes as its member.
  row(
    "a write of the global object's member",
    `function local(Map) { return Map; } globalThis.Map = 1; var out = local(1) + typeof Map;`,
  );
  row("a delete", `function local(Map) { return Map; } delete globalThis.Map; var out = local(1) + typeof Map;`);
});

it("#8806: a module's own binding leaves the built-in to its other uses", async () => {
  const source = `
    function own() { const Map = 2; return Map; }
    export const Set = 4;
    if (own() + new Map([[1, 2]]).size + Set !== 7) throw 1;`;
  const result = await compileAfterRpc(source, preparedOptions());
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
}, 180000);

describe("#8806: a module's top-level binding that is written leaves the built-in to the other files", () => {
  const entry = `import { x } from "./b.js"; export function run() { return new Map([[1, 2]]).size + x; }`;
  const compiled = (files: Record<string, string>) =>
    compileMulti({ "entry.js": entry, ...files }, "entry.js", {
      ...preparedOptions(),
      fileName: "entry.js",
    } as never);
  const runOf = (result: Awaited<ReturnType<typeof compiled>>): number => {
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), {});
    (exports.__module_init as (() => void) | undefined)?.();
    return (exports.run as () => number)();
  };

  it.each([
    ["a let", `let Map = 4; Map = 6; export const x = Map;`, 7],
    ["an exported let", `export let Map = 4; Map += 2; export const x = Map;`, 7],
    ["a var of a block", `{ var Map = 1; } Map = 3; export const x = Map;`, 4],
    [
      "a pattern, written in a function",
      `let { Map } = { Map: 2 }; (() => { [Map] = [8]; })(); export const x = Map;`,
      9,
    ],
  ])("%s", async (_how, module, expected) => {
    const result = await compiled({ "b.js": module });
    expect(runOf(result)).toBe(expected);
  });

  it("(#9307) keeps its binding beside another module's write of the global", async () => {
    const result = await compiled({
      "b.js": `import "./c.js"; let Map = 1; Map = 2; export const x = Map;`,
      "c.js": `Map = function () { this.size = 50; }; export {};`,
    });
    expect(runOf(result)).toBe(52);
  });
});

describe("#8806: which writes reach the global of their name", () => {
  /** Of the last identifier `X` in `text`: whether a scope below the script, and below the global one, binds it. */
  const resolves = (text: string) => {
    const file = ts.createSourceFile("t.ts", text, ts.ScriptTarget.ESNext, true);
    let last: ts.Identifier | undefined;
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && node.text === "X") last = node;
      ts.forEachChild(node, visit);
    };
    visit(file);
    return [resolvesBelowScript(last!), resolvesBelowGlobal(last!)];
  };

  it.each([
    ["a module's let", "let X = 1; export {}; X = 2;", [false, true]],
    ["a module's import", "import { X } from './b'; X = 2;", [false, true]],
    ["a script's let", "let X = 1; X = 2;", [false, false]],
    ["a declared name of a module", "declare let X: any; export {}; X = 2;", [false, false]],
    ["a var of a module class's static block", "class C { static { var X = 1; } } export {}; X = 2;", [false, false]],
    ["a block function of a static block", "class C { static { { function X() {} } X = 2; } }", [false, false]],
    ["a block function of a module", "{ function X() {} } export {}; X = 2;", [false, false]],
    ["a function's let", "function f() { let X; X = 2; }", [true, true]],
    ["a block that ended", "function f() { { let X; } X = 2; }", [false, false]],
    ["a block function of a sloppy function", "function f() { { function X() {} } X = 2; }", [true, true]],
    ["the function of an if clause, inside it", "if (1) function X() { X = 2; }", [true, true]],
    ["a class's static block's var, inside it", "class C { static { var X; X = 2; } }", [true, true]],
    ["a function expression's own name", "(function X() { X = 2; });", [false, false]],
  ])("%s", (_how, text, expected) => {
    expect(resolves(text)).toEqual(expected);
  });
});

it(
  "#8806: a write of a function's own variable does not make a global of its name",
  () =>
    agrees(`
    { let q = 1; q = 2; }
    (function () { let q; [q] = [1]; for (q of [1]); })();
    var out = typeof q;
    try { q; } catch (e) { out += e instanceof ReferenceError; }`),
  180000,
);
