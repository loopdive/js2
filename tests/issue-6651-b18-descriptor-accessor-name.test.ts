// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6651, B18) An accessor that is read from a property descriptor answers its own name, not "get" or "set".
import { describe } from "vitest";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

describe("#6651 B18: the name of an accessor", () => {
  scriptRowsAgreeWithNode([
    [
      "answers the real getter name through the `getter && getter.name` guard (the test262 row's spelling)",
      `
var result = -1;
function getGetterName(obj) {
    var getter = Object.getOwnPropertyDescriptor(obj, Symbol.species).get;
    return getter && getter.name;
}
var m = 0;
if (getGetterName(Array) === "get [Symbol.species]")
    m += 1;
if (getGetterName(Map) === "get [Symbol.species]")
    m += 2;
if (getGetterName(Promise) === "get [Symbol.species]")
    m += 4;
if (getGetterName(RegExp) === "get [Symbol.species]")
    m += 8;
if (getGetterName(Set) === "get [Symbol.species]")
    m += 16;
result = m;
return result;`,
    ],
    [
      "answers the real getter name through a ternary guard and a static receiver",
      `
var result = -1;
var m = 0;
var g1 = Object.getOwnPropertyDescriptor(Array, Symbol.species).get;
if ((g1 ? g1.name : "x") === "get [Symbol.species]")
    m += 1;
var g2 = Object.getOwnPropertyDescriptor(Array, Symbol.species).get;
if ((g2 && g2.name) === "get [Symbol.species]")
    m += 2;
result = m;
return result;`,
    ],
    [
      "without a guard",
      `
var result = -1;
var m = 0;
var d = Object.getOwnPropertyDescriptor(Array, Symbol.species);
if (d.get.name === "get [Symbol.species]")
    m += 1;
var g = d.get;
if ((g && g).name === "get [Symbol.species]")
    m += 2;
if (g["name"] === "get [Symbol.species]")
    m += 4;
if (g.length === 0)
    m += 8;
result = m;
return result;`,
    ],
    [
      'an anonymous accessor under an object-literal `get` key IS named "get"',
      `
var result = -1;
var host = {};
Object.defineProperty(host, "x", { get: function () { return 1; }, configurable: true });
var g = Object.getOwnPropertyDescriptor(host, "x").get;
result = (g && g.name) === "get" ? 1 : 0;
return result;`,
    ],
    [
      "a NAMED accessor keeps its own name, not the slot's",
      `
var result = -1;
var host = {};
Object.defineProperty(host, "x", { get: function realGet() { return 1; }, configurable: true });
var m = 0;
var g = Object.getOwnPropertyDescriptor(host, "x").get;
if ((g && g.name) === "realGet")
    m += 1;
var host2 = {};
Object.defineProperty(host2, "y", { set: function realSet(v) { }, configurable: true });
var s = Object.getOwnPropertyDescriptor(host2, "y").set;
if ((s && s.name) === "realSet")
    m += 2;
result = m;
return result;`,
    ],
    [
      "a named function read out of an ordinary property keeps its own name",
      `
var result = -1;
function foo() { }
var bag = { get: foo, other: foo };
var m = 0;
var a = bag.get;
if ((a && a.name) === "foo")
    m += 1;
var b = bag.other;
if ((b && b.name) === "foo")
    m += 2;
result = m;
return result;`,
    ],
    [
      "a getter read through a function",
      `
var result = -1;
function getGetterName(obj) {
    var getter = Object.getOwnPropertyDescriptor(obj, Symbol.species).get;
    return getter && getter.name;
}
result = getGetterName(Array) === "get [Symbol.species]" ? 1 : 0;
return result;`,
    ],
  ]);
});
