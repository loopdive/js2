// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10198: the flow over the program knows the global object as one object: a store into it changes no other object of
 * the language, and what is stored in it, by any way, is what its names give.
 */
import { describe, expect, it } from "vitest";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { objectsOf } from "../src/ir/analysis/object-flow/known.js";
import { ts } from "../src/ts-api.js";
import { exportsInNode, expectScriptCompletes } from "./helpers/answers-as-node.js";
import { runAll } from "./helpers/number-vector-programs.js";

const FILE = "/program.js";
const OPTIONS: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest };

/** What the flow over the program `text` knows, and its last expression. */
function flowOver(text: string) {
  const source = ts.createSourceFile(FILE, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(OPTIONS),
    fileExists: (name) => name === FILE,
    getSourceFile: (name) => (name === FILE ? source : undefined),
  };
  const checker = ts.createProgram([FILE], OPTIONS, host).getTypeChecker();
  const { expression } = source.statements.at(-1) as ts.ExpressionStatement;
  return { known: knownTypes(source, checker, { isCompiled: true }), last: expression };
}

const keepsStringMethods = (text: string): boolean =>
  flowOver(text).known.flow.builtIns.keepsMethods("String.prototype");

/** `key` is a text that no code spells, and `f` a function. */
const UNKNOWN = "const key = String(Date.now()), f = function () { return 7; };\n";

const STORES = {
  "a store": "globalThis.program = f;",
  "a store through this": "(function () { this.program = f; })();",
  "a store in a helper": "const set = (o, value) => { o.program = value; }; set(globalThis, f);",
  "a descriptor": 'Object.defineProperty(globalThis, "program", { value: f });',
};

const CHANGED = {
  "a store into its String": "globalThis.String.prototype.trim = f;",
  "a store into what it holds": "globalThis.held = String.prototype; globalThis.held.trim = f;",
  "a store through a name it holds": "globalThis.held = String.prototype; held.trim = f;",
  "a store through any of its names": "globalThis[key].prototype.trim = f;",
  "a prototype that the host can reach": "globalThis.held = String.prototype;",
};

describe("#10198 String.prototype and the global object", () => {
  it.each(Object.entries(STORES))("keeps its methods with %s", (_, code) => {
    expect(keepsStringMethods(UNKNOWN + code)).toBe(true);
  });

  it.each(Object.entries(STORES))("gives other objects nothing with %s", (_, code) => {
    const { known, last } = flowOver(`${UNKNOWN}${code}\n(Math.program);`);
    expect(known.expression(last)).toMatchObject({ types: new Set(["undefined"]), open: undefined });
  });

  it.each(Object.entries(CHANGED))("can lose them with %s", (_, code) => {
    expect(keepsStringMethods(UNKNOWN + code)).toBe(false);
  });
});

it("#10198 a function of the script can take the place of one of the language", () => {
  const { known, last } = flowOver("function parseInt() {}\n(globalThis.parseInt);");
  expect(known.expression(last).open).toBeDefined();
});

it("#10198 a deleted name gives what Object.prototype has", () => {
  const stores = "function P() {} Object.prototype.above = new P(); globalThis.above = 1; delete globalThis.above;";
  const { known, last } = flowOver(`${stores}\n(above);`);
  expect(objectsOf(known.expression(last)).map(({ name }) => name)).toEqual(["P"]);
});

/** What changes the global object, or what it inherits, and then a value that shows it. */
const PROGRAMS = {
  "a function of the language replaced": "globalThis.parseInt = () => 5; return parseInt('8') + new Point(1).x;",
  "Math replaced": "globalThis.Math = { max: () => 5 }; return Math.max(1, 2);",
  "a function removed": "delete globalThis.parseInt; return typeof parseInt === 'undefined' ? 1 : 2;",
  "a new name": "globalThis.fresh = new Point(6); return fresh.x + globalThis.fresh.x;",
  "a new name that changes its kind":
    "globalThis.fresh = 1; const a = fresh + 1; globalThis.fresh = 'ab'; return a + fresh.length;",
  "a new name under a computed key": "globalThis[['fre', 'sh'].join('')] = 4; return fresh + 1;",
  "a getter": "Object.defineProperty(globalThis, 'fresh', { get: () => new Point(3) }); return fresh.x;",
  "a name of Object.prototype": "Object.prototype.above = new Point(8); return above.x + globalThis.above.x;",
  "a name of Object.prototype that is also stored":
    "Object.prototype.above = new Point(8); globalThis.above = new Point(9); const own = above.x; delete globalThis.above; return own * 10 + above.x;",
  "a new name in a helper":
    "((o, k) => { o[k] = new Point(5); })(globalThis, 'fresh'); return fresh.x + globalThis.fresh.x;",
  "a new name by assign": "Object.assign(globalThis, { fresh: new Point(5) }); return fresh.x;",
  "a new name by a descriptor": "Object.defineProperty(globalThis, 'fresh', { value: new Point(5) }); return fresh.x;",
  "an instance in a function that its prototype has":
    "Object.setPrototypeOf(globalThis, { above(p) { return p.x; } }); return above(new Point(6));",
  "an instance in a function that its prototype gets later":
    "const o = {}; globalThis.__proto__ = o; o.above = (p) => p.x; return above(new Point(6));",
  "a constructor from a getter of its prototype":
    "Object.setPrototypeOf(globalThis, { get Above() { return Point; } }); return new Above(4).x;",
  "a prototype of its own": "Object.setPrototypeOf(globalThis, { above: 9 }); return above + globalThis.above;",
  "a prototype by __proto__": "globalThis.__proto__ = { above: 9 }; return above + globalThis.above;",
  "a store into an instance that it holds":
    "const p = new Point(1); globalThis.held = p; globalThis.held.x = 'abc'; return p.x.length;",
  "a store into an instance under a computed key":
    "const p = new Point(1); globalThis['he' + 'ld'] = p; held.x = 'abc'; return p.x.length;",
  "a method called on it":
    "globalThis.fresh = 2; globalThis.get = function () { return this.fresh; }; return globalThis.get();",
  "a copy": "globalThis.fresh = new Point(4); return { ...globalThis }.fresh.x;",
  "its keys": "globalThis.fresh = 1; return Object.keys(globalThis).includes('fresh') ? 1 : 2;",
  "an instance that inherits from it": "globalThis.fresh = 3; return Object.create(globalThis).fresh;",
};

describe.each(["standalone", "linear"] as const)("#10198 on %s", (target) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_, code) => {
    const source = `function Point(x) { this.x = x; }\nexport function run() { ${code} }\n`;
    const { values } = await runAll(source, ["run"], target);
    expect(values).toEqual([exportsInNode(source).run!()]);
  });
});

/** Scripts, which end with an error where the answer is another one. */
const SCRIPTS = {
  "a deleted function of the language that Object.prototype has": `delete parseInt;
    Object.prototype.parseInt = function (p) { p.x = "abc"; };
    var p = new Point(1); globalThis.parseInt(p); check(p.x.length === 3);`,
  "a stored name that is deleted": `Object.prototype.above = new Point(8); globalThis.above = new Point(9);
    check(above.x === 9); delete globalThis.above; check(above.x === 8);`,
  "a sloppy constructor called without new": `Point(7); check(x + new Point(1).x === 8);`,
  "a sloppy method called without an object": `Point.prototype.get = function () { return this.x; };
    globalThis.x = "abc"; const get = Point.prototype.get; check(get().length + new Point(1).get() === 4);`,
  "a sloppy function called with and without an object": `function get() { return this.x; }
    globalThis.x = 5; check(get() + get.call(new Point(1)) === 6);`,
};

it.each(Object.entries(SCRIPTS))("#10198 in a script: %s", async (_, code) => {
  await expectScriptCompletes(`function Point(x) { this.x = x; }
    function check(isRight) { if (!isRight) throw new Error("wrong"); }\n${code}`);
});
