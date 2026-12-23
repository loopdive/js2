// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8681 — a method of Object.prototype read off an object that has none of that name, in a program that never spells
// `Object`: the realm holds its root wherever the program may read one of the root's members.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (name: string, source: string) =>
  it(name, async () => agreesWithNode(source, true, runnerOptions(), freshRealmOut), 240_000);

agrees(
  "every method of the root, off a literal, an instance and an element access",
  `var o = { a: 1 };
function S() { this.self = this; }
var s = new S();
var out = [
  o.toString(), o["toString"](), typeof o.toLocaleString, o.valueOf() === o, o.hasOwnProperty("a"),
  o.hasOwnProperty("b"), o.isPrototypeOf(s), o.propertyIsEnumerable("a"), s.self.toString(), s.hasOwnProperty("self"),
].join();`,
);

agrees(
  "the root's method shows once a wrapper prototype loses its own",
  `delete Number.prototype.toString;
delete String.prototype.toString;
var out = new Number().toString() + Number.prototype.toString() + String.prototype.toString();`,
);

agrees(
  "the constructor of a plain object",
  `var o = {}; var C = o.constructor; var out = typeof C + (new C() !== o) + (C.prototype.isPrototypeOf(o));`,
);

agrees(
  "an own or inherited method of the program is found before the root's",
  `function A() {} A.prototype.toString = function () { return "A"; };
var o = { toString: function () { return "own"; } };
var out = new A().toString() + o.toString(); delete o.toString; out += o.toString();`,
);

agrees(
  "a Symbol's description in a program that holds the root",
  `var root = Object.prototype; var s = Symbol("foo");
var out = [s.description, s.toString(), Symbol("").description === "", Symbol().description === undefined].join();`,
);

agrees(
  "a strict store under the name of a root method on a Symbol throws",
  `"use strict"; var s = Symbol("66"), out = "";
try { s.toString = 0; out = "no"; } catch (e) { out = "" + (e instanceof TypeError); }`,
);

const PRIMITIVE_STORES = `var log = [];
Object.defineProperty(Object.prototype, "viaRoot", { set: function (v) { log.push(typeof this, v); }, configurable: true });
Object.defineProperty(Number.prototype, "own", { set: function (v) { log.push("own" + v); }, configurable: true });
Object.defineProperty(String.prototype, "getOnly", { get: function () { return 1; }, configurable: true });
Object.defineProperty(String.prototype, "fixed", { value: 1, configurable: true });
String.prototype.open = 1;
function as(value) { return value; }
function put(store) { try { log.push(store()); } catch (e) { log.push(e instanceof TypeError); } }
put(function () { return as(5).viaRoot = 7; }); put(function () { return as("s").viaRoot = 8; });
put(function () { return as(5).own = 9; }); put(function () { return as("s").getOnly = 1; });
put(function () { return as("s").fixed = 2; }); put(function () { return as("s").open = 3; });
put(function () { return as(true).toString = 4; }); put(function () { return as("s").absent = 5; });
var out = log.join() + as("s").open + as("s").fixed;`;

agrees("a sloppy store on a primitive runs a setter of its chain and is otherwise ignored", PRIMITIVE_STORES);
agrees(
  "a strict store on a primitive runs a setter of its chain and otherwise throws",
  `"use strict"; ${PRIMITIVE_STORES}`,
);

// The log is a string: a push onto an array would run the setter of "0" itself.
const INDEX_STORES = `var out = "";
Object.defineProperty(String.prototype, "1", { set: function (v) { out += "String" + v; }, configurable: true });
Object.defineProperty(Object.prototype, "0", { set: function (v) { out += "Object" + v; }, configurable: true });
function store(target, v) { try { target[1] = v; target["0"] = v; } catch (e) { out += e instanceof TypeError; } }
store("ab", 1); store("a", 2); store("", 3); store(5, 4);`;

agrees("a sloppy store to an index a string owns leaves the chain alone", INDEX_STORES);
agrees("a strict store to an index a string owns throws", `"use strict"; ${INDEX_STORES}`);
