// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10206: the realm holds a built-in without the keys that the program does not name. A key that is none of these is
// proven missing by its hash, and the read goes on to the parent, as JavaScript does.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PRELUDE = `"use strict";
var out = "";
function put(v) { out += typeof v + (typeof v === "function" ? v.name : String(v)) + ";"; }
function gone(o) { return o.gone; }
function at(o, k) { return o[k]; }
class A { static s() {} } class B extends A {}
function* generator() {}
var values = [new Date(5), /x/g, new Map([[1, 2]]), new Set([1]), [1, 2], new Error("e"), new Uint8Array(2), Promise.resolve(1),
  new WeakMap(), Date, RegExp, Map, Set, Array, Error, Uint8Array, Promise, Object, Function.prototype, Object.prototype,
  Date.prototype, RegExp.prototype, Map.prototype, function f(a, b) {}, () => 1, A, B, new B(), generator, generator()];
function all(k) { values.forEach(function (o) { put(at(o, k)); }); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "missing keys, and keys of parents, on built-ins of all kinds",
    `values.forEach(function (o) { put(gone(o)); });
["gone", "isBuffer", "", "0", "-0", "hasOwnProperty", "s", "valueOf", "isPrototypeOf", "name", "length"].forEach(all);
put(at(new Date(5), Symbol.iterator)); put(typeof at(new Map(), Symbol.iterator)); put(at(Date, Symbol.species));`,
  ],
  [
    "keys that arrive and go again on each level of the chain",
    `[Date.prototype, Function.prototype, Object.prototype, RegExp.prototype, Date, A].forEach(function (holder, i) {
  holder.gone = "on" + i; values.forEach(function (o) { put(gone(o)); });
  delete holder.gone; values.forEach(function (o) { put(gone(o)); });
});
Object.defineProperty(Function.prototype, "gone", { get: function () { return this === Date ? "Date" : "other"; }, configurable: true });
values.forEach(function (o) { put(gone(o)); });
delete Function.prototype.gone;
Object.defineProperty(Date.prototype, "gone", { get: function () { return this.getTime(); }, configurable: true });
values.slice(0, 10).forEach(function (o) { put(gone(o)); });
delete Date.prototype.gone; put(gone(values[0]));`,
  ],
  [
    "changed parents of built-ins",
    `Object.setPrototypeOf(A, { gone: "beside" }); put(gone(A)); put(gone(B)); put(gone(RegExp));
var date = new Date(1), map = new Map(), f = function () {};
Object.setPrototypeOf(date, { gone: "from the new parent" }); put(gone(date)); put(gone(new Date(2))); put(typeof at(date, "getTime"));
Object.setPrototypeOf(map, null); put(gone(map)); put(at(map, "isPrototypeOf"));
Object.setPrototypeOf(f, Map.prototype); put(gone(f)); put(typeof at(f, "call")); put(typeof at(f, "hasOwnProperty"));
Object.setPrototypeOf(f, null); put(gone(f)); put(at(f, "call"));`,
  ],
  [
    "names made at run time, also of methods that the program has",
    `["get" + "Time", "to" + "String", "set", "for" + "Each", "ex" + "ec", "gone" + 1, "p" + "rototype"].forEach(function (k) {
  put(typeof at(new Date(1), k)); put(typeof at(new Map(), k)); put(typeof at(/x/, k)); put(typeof at(A, k));
});
put(new Date(7).getTime()); put(new Map([[1, 3]]).get(1)); new Map().set(1, 1); [1].forEach(function () {}); put(/a/.exec("a")[0]);`,
  ],
];

describe("#10206 misses of built-ins held in part", { timeout: SLOW }, () => {
  it.each(ROWS)("%s", (_name, body) => agreesWithNode(PRELUDE + body, true, runnerOptions(), freshRealmOut));

  it.each([
    ["new Date(1)", '"to" + "GMTString"', "%Date.prototype%"],
    ["/x/", '"com" + "pile"', "%RegExp.prototype%"],
    ["Array", '"fr" + "om"', "%Array%"],
    ["String", '"r" + "aw"', "%String%"],
  ])("a left-out key of %s is no miss", async (value, key, row) => {
    const source = `function read(o, k) { return o[k]; } var f = read(${value}, ${key});`;
    expect(await abortsAtRunTime(source)).toMatch(new RegExp(`:builtins:unmodelled:${row}$`));
  });

  it("the quick read asks for the hash of the key", async () => {
    const source = `var out = "" + [new Date(5), Date].map(function (o) { return typeof o.gone; });`;
    const { errors, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    const asked = watFunctionNames(wat!).findIndex((name) => name.endsWith(":heldInPartMiss"));
    expect(watFunction(wat!, "__get_with_property_read_base")).toMatch(new RegExp(`call ${asked}\\n`));
  });
});
