// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8399) The own keys of a String object and of a string on the Prepared path: Object.keys lists a String object's
// indices (the kernel's walk formats them and reads their attribute), and the statics that ToObject their argument
// (keys, getOwnPropertyNames, getOwnPropertyDescriptor) take a string through its String object. A string as the
// properties map of defineProperties and create needs none: with characters it is a TypeError, else it defines nothing.
import { expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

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
var out = keys.join("|") + "/" + owned + "/" + visited + "/" + Object.keys("ab").join("|") + "/" + Object.keys(("abc")).length + Object.keys("").length;`);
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

it("lists a string's keys in a program that names no String object, and leaves String.prototype pristine", async () => {
  await agrees(`function list(v) { return v === 1 ? Object.getOwnPropertyNames("ab") : Object.keys(v); }
function described() { return Object.getOwnPropertyDescriptor("ab", "0").value; }
function tag(v) { v.toString = function () { return "T"; }; return "" + v; }
function write(v) { v.constructor = 3; v.valueOf = 3; v.at = 3; v.hasOwnProperty = 3; return typeof v; }
function strict(v) { "use strict"; try { v.valueOf = 3; } catch (e) { return String(e instanceof TypeError); } return "none"; }
var out = tag("s") + tag({}) + write("s") + write({}) + strict("s") + strict({}) + list({ q: 1 }) + list(1) + described();`);
}, 180_000);

it("aborts by name for a computed string in a program that makes no String object", async () => {
  await abortsAtRunTime(
    `function keysOf(value) { return Object.keys(value).length; }
var out = keysOf("ab");`,
    runnerOptions(),
    "Object.keys of a string: needs an unheld String object",
  );
}, 180_000);
