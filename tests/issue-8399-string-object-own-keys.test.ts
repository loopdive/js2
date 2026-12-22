// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8399) The own keys of a String object and of a string on the Prepared path: Object.keys lists a String object's
// indices (the kernel's walk formats them and reads their attribute), and the statics that ToObject their argument
// (keys, getOwnPropertyNames, getOwnPropertyDescriptor) take a string through its String object. A string as the
// properties map of defineProperties and create needs none: with characters it is a TypeError, else it defines nothing.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { programObjects } from "../src/ir/objects/source-plain-objects.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

/** Whether the source analysis lets `source` hold String objects (the realm's String object then exists). */
const mayHoldStringObjects = (source: string): boolean => {
  const ast = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
  return programObjects(ast.sourceFiles, false, {
    isPristineGlobal: pristineBuiltinGlobal(ast.checker, ast.sourceFiles),
    foldsBuiltinMember: foldsBuiltinMember(ast.checker, ast.sourceFiles),
  }).mayHoldStringObjects;
};

it("makes a String object for a string literal where an Object static converts its argument", () => {
  for (const call of [
    'Object.keys("ab")',
    "Object.getOwnPropertyNames('ab')",
    'Object.getOwnPropertyDescriptor("ab", "0")',
    'Object.keys(("ab"))',
  ])
    expect(mayHoldStringObjects(`export const v = ${call};`), call).toBe(true);
  for (const call of [
    'Object.keys({ a: "ab" })',
    'Object.defineProperties({}, "ab")',
    'Object.create(null, "")',
    'Object.freeze("ab")',
  ])
    expect(mayHoldStringObjects(`export const v = ${call};`), call).toBe(false);
});

it("lists the enumerable own keys of a String object, in own-key order, and of a string", async () => {
  await agrees(`var s = new String("xyz");
s[-20] = -20;
s[20] = 20;
Object.defineProperty(s, "hidden", { value: 1, enumerable: false, configurable: true });
Object.defineProperty(s, "shown", { get: function () {}, enumerable: true, configurable: true });
var keys = Object.keys(s);
var owned = "";
for (var i = 0; i < keys.length; i++) owned += String(s.hasOwnProperty(keys[i]));
var visited = "";
for (var p in s) if (s.hasOwnProperty(p)) visited += p + ",";
var out = keys.join("|") + "/" + owned + "/" + visited + "/" + Object.keys("ab").join("|") + "/" + Object.keys("").length;`);
}, 180_000);

it("lists a string's own names and reads its own descriptors through its String object", async () => {
  await agrees(`var names = Object.getOwnPropertyNames("abc");
var index = Object.getOwnPropertyDescriptor("abc", "1");
var length = Object.getOwnPropertyDescriptor("abc", "length");
var out = names.join("|") + "/" + index.value + index.writable + index.enumerable + index.configurable + "/" +
  length.value + length.writable + length.enumerable + length.configurable + "/" +
  typeof Object.getOwnPropertyDescriptor("abc", "3") + "/" + Object.getOwnPropertyNames("").join("|");`);
}, 180_000);

it("takes a string as the properties map of defineProperties and create", async () => {
  await agrees(`var target = { "123": 100 };
var same = Object.defineProperties(target, "") === target;
var created = Object.create(null, "");
function caught(define) { try { define(); } catch (e) { return String(e instanceof TypeError); } return "none"; }
var letters = "a";
var out = String(same) + "/" + Object.getOwnPropertyNames(created).length + "/" + Object.keys(target).join("|") + "/" +
  caught(function () { Object.defineProperties(target, "a"); }) + caught(function () { Object.create({}, letters); }) +
  caught(function () { Object.create({}, new String("ab")); }) +
  caught(function () { Object.defineProperties(target, new String("")); }) + "/" + Object.keys(target).join("|");`);
}, 180_000);

it("answers an index key's absence by `in` where the program may hold String objects", async () => {
  await agrees(`function unused() { return Object.keys("ab"); }
var a = new String("a");
var out = String("0" in {}) + String("0" in a) + String("5" in a) + String(0 in a) + String(1 in a) +
  String("0" in Object.create(a)) + String("1" in Object.create(a)) + String("3" in [1]) + String("0" in String.prototype);`);
}, 180_000);

it("aborts by name for a computed string in a program that makes no String object", async () => {
  await abortsAtRunTime(
    `function keysOf(value) { return Object.keys(value).length; }
var out = keysOf("ab");`,
    runnerOptions(),
    "Object.keys of a string: needs an unheld String object",
  );
}, 180_000);
