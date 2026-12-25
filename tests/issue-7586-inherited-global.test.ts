// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { analyzeMultiSource } from "../src/checker/index.js";
import { ts } from "../src/ts-api.js";
import { unboundProgramGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { expect, it } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("reads inherited global methods as the same function objects as ordinary inherited methods", async () => {
  await agreesWithNode(
    "var o={};var out=typeof hasOwnProperty+','+(o.hasOwnProperty===hasOwnProperty)+','+(o.isPrototypeOf===isPrototypeOf)+','+(o.propertyIsEnumerable===propertyIsEnumerable);",
    true,
    runnerOptions(),
  );
}, 60000);

it("calls an inherited global method through its value, with an undefined receiver when called bare", async () => {
  await agreesWithNode(
    "var out=String(hasOwnProperty.call({a:1},'a'));try{hasOwnProperty('a');out+=',returned'}catch(e){out+=','+(e instanceof TypeError)}",
    true,
    runnerOptions(),
  );
}, 60000);

it("resolves a shadowing parameter first", async () => {
  await agreesWithNode("function f(hasOwnProperty){return typeof hasOwnProperty;}var out=f(1);", true, runnerOptions());
}, 60000);

it("refuses the inherited constructor by name", async () => {
  expect(await refusal("if(typeof constructor!=='function')throw 1;", runnerOptions())).toContain(
    'identifier "constructor" is not in scope',
  );
});

it("leaves an inherited name unresolved when the program might shadow it by a computed key", async () => {
  const source = "var out=typeof hasOwnProperty;function patch(o,k){o[k]=1;}patch(globalThis,'x');";
  expect(await refusal(source, runnerOptions())).toContain('identifier "hasOwnProperty" is not in scope');
});

it("(#9254) reads the property a store to an inherited name creates", async () => {
  await agreesWithNode(
    "var out=typeof hasOwnProperty;hasOwnProperty=1;out+=typeof hasOwnProperty;",
    true,
    runnerOptions(),
  );
}, 60000);

it("still evaluates typeof of a genuinely missing name", async () => {
  await agreesWithNode("var out=typeof nameMissingFromThisRealm;", true, runnerOptions());
}, 60000);

it.each([
  ["", "hasOwnProperty", "object-prototype"],
  ["var o={};o.other=7;", "hasOwnProperty", "object-prototype"],
  ["Object.prototype.hasOwnProperty=1;", "hasOwnProperty", "object-prototype-property"],
  ["this.hasOwnProperty=1;", "hasOwnProperty", undefined],
  [
    "Object.defineProperty(Object.prototype,'hasOwnProperty',{value:1});",
    "hasOwnProperty",
    "object-prototype-property",
  ],
  ["function install(o,key){o[key]=1;}", "toString", "object-prototype-property"],
  ["globalThis.__proto__={};", "toString", undefined],
  ["function f(g){this['toString']=g;}", "toString", undefined],
  ["function f(o,k){o[k]=1;}f(this.valueOf(),'x');", "toString", undefined],
  ["function f(k){globalThis.__defineGetter__(k,f);}", "toString", undefined],
  ["function f(o,k){o[k]=1;return globalThis instanceof o;}", "toString", undefined],
  ["function f(o,k){o[k]=1;return typeof globalThis;}", "toString", "object-prototype-property"],
  ["function f(text){return Function(text);}", "toString", undefined],
  ["function install(key){this[key]=1;}", "hasOwnProperty", undefined],
  ["function f(){hasOwnProperty+='x';}", "hasOwnProperty", undefined],
  ["function f(){isPrototypeOf++;}", "hasOwnProperty", "object-prototype"],
  ["", "foo", "absent"],
  ["Object.prototype.foo=1;", "foo", "global-object"],
])("classifies an unbound read after %j of %s", (setup, name, expected) => {
  const ast = analyzeMultiSource({ "./entry.js": setup + name + ";" }, "./entry.js", undefined, { allowJs: true });
  const stmt = ast.entryFile.statements.at(-1)!;
  if (!ts.isExpressionStatement(stmt) || !ts.isIdentifier(stmt.expression)) throw new Error("expected a name probe");
  expect(unboundProgramGlobal(ast.checker, ast.sourceFiles, new Set())(stmt.expression)).toBe(expected);
});
