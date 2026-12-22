// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("constructs TypedArrays with the selected prototype and intact elements", async () => {
  await agreesWithNode(
    `
function Target() {}
var proto = {};
Target.prototype = proto;
var a = Reflect.construct(Int8Array, [[257, -2]], Target);
Target.prototype = null;
var b = Reflect.construct(Uint16Array, [2], Target);
var c = Reflect.construct(Float32Array, [3]);
var out = [Object.getPrototypeOf(a) === proto, a[0], a[1],
  Object.getPrototypeOf(b) === Uint16Array.prototype, b.length,
  c.length, c instanceof Float32Array].join("|");`,
    true,
    runnerOptions(),
  );
}, 180000);

it("validates newTarget before obtaining the list and reads extra arguments once", async () => {
  await agreesWithNode(
    `
var events = "";
var args = {get length() {events += "l"; return 4;}, get 0() {events += "a"; return 2;},
  get 3() {events += "d"; return 0;}};
try { Reflect.construct(Int8Array, args, {}); } catch (e) {events += e instanceof TypeError;}
var a = Reflect.construct(Int8Array, args);
var out = events + "|" + a.length;`,
    true,
    runnerOptions(),
  );
}, 180000);

it("copies TypedArray slots without consulting shadowed length or iterator", async () => {
  await agreesWithNode(
    `
var source = new Int16Array([257, -2]);
Object.defineProperty(source, "length", {get: function () {throw 1;}});
Object.defineProperty(source, Symbol.iterator, {get: function () {throw 2;}});
var a = Reflect.construct(Int8Array, [source]);
var b = new Int16Array(source);
source[0] = 0;
var out = [a.length, a[0], a[1], b.length, b[0], b[1]].join("|");`,
    true,
    runnerOptions(),
  );
}, 180000);
