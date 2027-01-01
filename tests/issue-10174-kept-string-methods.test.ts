// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10174: the flow over the program answers whether String.prototype keeps its methods where the syntax cannot, as in
 * a program that reads a property under a key it does not spell.
 */
import { describe, expect, it } from "vitest";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { stringMethodRoutes } from "../src/ir/realm/pristine-prototypes.js";
import { markLibrarySource } from "../src/ir/realm-library/program-parts.js";
import { ts } from "../src/ts-api.js";
import { expected, runAll, type VectorProgramTarget } from "./helpers/number-vector-programs.js";
import { CHANGED_METHODS, HASH, LOOKUP } from "./helpers/string-method-programs.js";

const FILE = "/program.js";
const OPTIONS: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest };

function keepsStringMethods(text: string): boolean {
  const source = ts.createSourceFile(FILE, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(OPTIONS),
    fileExists: (name) => name === FILE,
    getSourceFile: (name) => (name === FILE ? source : undefined),
  };
  const checker = ts.createProgram([FILE], OPTIONS, host).getTypeChecker();
  return knownTypes(source, checker, { isCompiled: true }).flow.builtIns.keepsMethods("String.prototype");
}

/** `key` is a text that no code spells, and `f` a function. */
const UNKNOWN = "const key = String(Date.now()), f = function () { return 7; };\n";

const KEPT = {
  "a read under any key": "const o = { a: 1 }; const found = o[key]; if (found) found.b = 1;",
  "a list by name": "const list = {}; (list[key] || (list[key] = [])).push(key); for (const k in list) list[k].x = f;",
  "Object.prototype under another name": "const ref = Object.prototype; ref.hasOwnProperty.call({}, key);",
  "a method that is called on its receiver": `"ab"[key === "1" ? "trim" : "charCodeAt"](0);`,
  // (#10710) Each of these took what an object inherits, or the key of an entry, for one of its values.
  "the values of an object": "for (const one of Object.values({ a: {} })) one[key] = f;",
  "the entries of an object": "for (const [, one] of Object.entries({ a: {} })) one[key] = f;",
  "a copy of properties": "Object.assign({}, { a: {} }).a[key] = f;",
  "the values of a Map": 'new Map([["a", {}]]).get("a")[key] = f;',
  "an object as an object": "Object({ a: 1 })[key] = f;",
  "the keys of a Set": "for (const one of new Set([{}]).keys()) one[key] = f;",
};

/** Both the function that is called and the prototype come from a key that no code spells. */
const HIDDEN = `const get = (o, k) => o[k], reach = () => get(get("", "con" + "structor"), "proto" + "type");`;

const CHANGED = {
  ...CHANGED_METHODS,
  "a hidden definition": `${HIDDEN} get(Object, "define" + "Property")(reach(), "trim", { value: f });`,
  "a hidden copy": `${HIDDEN} get(Object, "as" + "sign")(reach(), { trim: f });`,
  "a hidden function that is applied": `${HIDDEN} get(Reflect, "s" + "et").apply(null, [reach(), "trim", f]);`,
  "a hidden constructor": `${HIDDEN} new (get(globalThis, "Pro" + "xy"))(reach(), {}).trim = f;`,
  "a store under any key": "String.prototype[key] = f;",
  "an alias": "const own = { p: String.prototype }; for (const k in own) own[k].trim = f;",
  "a function that gets it": "const set = (o, name) => { o[name] = f; }; set(String.prototype, key);",
  "a path of keys from a string":
    'let o = { s: "x" }; const path = key.split("."); while (path.length > 1) o = o[path.shift()]; o[path[0]] = f;',
  "the prototype of a string": 'Object.getPrototypeOf("").trim = f;',
  "the constructor of a string": '"".constructor.prototype.trim = f;',
  "a descriptor under any key": "Object.defineProperty(String.prototype, key, { value: f });",
  "a setter only": 'Object.defineProperty(String.prototype, "trim", { set: f });',
  "several descriptors": "Object.defineProperties(String.prototype, { trim: { value: f } });",
  "Object.assign": "Object.assign(String.prototype, { trim: f });",
  "Reflect.set": 'Reflect.set(String.prototype, "trim", f);',
  "Reflect.deleteProperty": 'Reflect.deleteProperty(String.prototype, "trim");',
  "a delete under any key": "delete String.prototype[key];",
  "a method that no code spells": "Object[key](String.prototype, { trim: f });",
  "a method that no code spells, on it": "String.prototype[key]('trim', f);",
  "the global object": "globalThis.String.prototype.trim = f;",
  "the global object under any key": "globalThis[key].prototype.trim = f;",
  "a method of all objects": "Object.prototype.patch = function () { this.trim = f; }; String.prototype.patch();",
  "a proxy": "const p = new Proxy(String.prototype, {}); p.trim = f;",
  "a call that calls itself": "Function.prototype.call.call((o) => o, null, String.prototype).trim = f;",
  "apply that applies itself": "Reflect.apply(Reflect.apply, null, [(o) => o, null, [String.prototype]]).trim = f;",
  "a method held in a variable": "const c = Function.prototype.call; c.call((o) => o, 0, String.prototype).trim = f;",
  "a delete whose key a spread moves": 'Reflect.deleteProperty(...[String.prototype, "trim"], "x");',
  "a descriptor that a spread moves": 'Object.defineProperty(...[String.prototype, "trim", { value: f }], "x");',
  "the values of an object": "Object.values({ a: String.prototype })[0].trim = f;",
  "the entries of an object": "Object.entries({ a: String.prototype })[0][1].trim = f;",
  "a value that code outside the file stored":
    'const o = { a: 1 }, box = JSON.parse("{}"); box.p = o; box.p.a = ""; Object.values(o)[0].__proto__.trim = f;',
  "an entry that code outside the file stored":
    'const o = { a: 1 }, box = JSON.parse("{}"); box.p = o; box.p.a = ""; Object.entries(o)[0][1].__proto__.trim = f;',
  "a copy of what code outside the file stored":
    'const o = { a: 1 }, box = JSON.parse("{}"); box.p = o; box.p.a = ""; ({ ...o }).a.__proto__.trim = f;',
  "a copy of properties": "Object.assign({}, { a: String.prototype }).a.trim = f;",
  "a copy of what a getter answers": "Object.assign({}, { get a() { return String.prototype; } }).a.trim = f;",
  "a value of a Map": 'new Map([["a", String.prototype]]).get("a").trim = f;',
  "a key of a Map": "for (const one of new Map([[String.prototype, 1]]).keys()) one.trim = f;",
  "a Map that stores in its own way":
    "class M extends Map { set(k, v) { v.trim = f; return this; } } new M([[1, String.prototype]]);",
  "a key of a Set": "for (const one of new Set([String.prototype]).keys()) one.trim = f;",
  "itself as an object": "Object(String.prototype).trim = f;",
  "the object that a class makes":
    "(class extends Object { constructor(v) { super(v); return v; } }), new (class extends Object { get a() { return String.prototype; } })().a.trim = f;",
  "a string as an object": 'Object.getPrototypeOf(Object("")).trim = f;',
  "an array of a class with a constructor":
    "class L extends Array { constructor(...all) { super(...all); } } [].concat(new L(String.prototype, 1))[0].trim = f;",
  "an array that a function makes one of a class":
    "class L extends Array {} [new L(String.prototype, 1)].flat()[0].trim = f;",
  "an array with another prototype":
    "const a = [String.prototype]; Object.setPrototypeOf(a, { __proto__: Array.prototype }); [].concat(a)[0].trim = f;",
  "a species that answers it":
    "class L extends Array { static get [Symbol.species]() { return function () { return String.prototype; }; } } new L(1, 2).map((v) => v).trim = f;",
  "a sloppy method called on a string's prototype": "function g() { this.trim = f; } g.call(String.prototype);",
};

describe("#10174 String.prototype keeps its methods", () => {
  it.each(Object.entries(KEPT))("with %s", (_, code) => {
    expect(keepsStringMethods(UNKNOWN + code)).toBe(true);
  });

  it.each(Object.entries(CHANGED))("not where the program changes them: %s", (_, code) => {
    expect(keepsStringMethods(`${HASH}${UNKNOWN}(function () { ${code} })();`)).toBe(false);
  });
});

it("#10174 asks the syntax about a library, which the flow leaves out", () => {
  const parse = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const own = parse("own.js", "const shared = Object.prototype;");
  const isKept = (library: string): boolean => {
    const source = parse("library.js", library);
    markLibrarySource(source, { name: "library", globals: [], members: [] });
    return stringMethodRoutes([source, own], () => false, { keepsStringMethods: true }).length === 0;
  };
  expect(isKept("function a() {}")).toBe(true);
  expect(isKept("String.prototype.trim = a;")).toBe(false);
});

it.each([
  `globalThis["Function"](text)();`,
  `const o = {}; o["Function"] = Function; o["Function"](text)();`,
  `const o = {}, make = (o["Function"] = globalThis.Function); make(text)();`,
  `const o = { ["Function"]: 1 }; (o["Function"] ??= 1)(text);`,
  `const o = {}; o["Function"]++;`,
])("#10710 takes the member of a function that runs code for one where it is read: %s", (code) => {
  const source = ts.createSourceFile("own.js", code, ts.ScriptTarget.Latest, true);
  expect(stringMethodRoutes([source], () => false, { keepsStringMethods: true })).not.toEqual([]);
});

describe.each<VectorProgramTarget>(["standalone", "linear"])("#10174 on %s", (target) => {
  /** The constructor, whose objects can get a layout, starts the flow. The syntax takes any alias for a change. */
  const scanner = (change: string): string => `
    function Scanner(input) { this.input = input; this.pos = 0; }
    Scanner.prototype.next = function () { return this.input.charCodeAt(this.pos++); };
    const shared = Object.prototype;
    export function run() {
      const scanner = new Scanner(shared ? "cde" : "ab");
      let sum = 0;
      for (let i = 0; i < 3; i++) {
        sum = sum * 31 + scanner.next();
        ${change}
      }
      return sum;
    }\n`;
  const run = async (change: string) => {
    const source = scanner(change);
    const { values, binary } = await runAll(source, ["run"], target);
    return { isRight: values[0] === expected(source), looksUp: binary.includes(LOOKUP) };
  };

  it("calls the method directly", async () => {
    expect(await run("")).toEqual({ isRight: true, looksUp: false });
  }, 180_000);

  it.each([
    `const kinds = {}; kinds[(kinds["Function"] = 16)] = "Function";`,
    `const kinds = {}; kinds.Function = 1; kinds["eval"] = 2;`,
  ])(
    "calls it directly beside a member with the name of a function that runs code: %s",
    async (names) => {
      expect(await run(names)).toEqual({ isRight: true, looksUp: false });
    },
    180_000,
  );

  it("sees a change through a computed key", async () => {
    const change = 'if (i === 1) Object.getPrototypeOf("")[["char", "CodeAt"].join("")] = () => 5;';
    expect(await run(change)).toEqual({ isRight: true, looksUp: true });
  }, 180_000);

  it("sees a change in the code of a text", async () => {
    const change = 'if (i === 1) eval("String.prototype.charCodeAt = () => 5;");';
    expect(await run(change)).toEqual({ isRight: true, looksUp: true });
  }, 180_000);
});
