// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("reads the TypedArray name from the receiver even when the prototype getter is borrowed", async () => {
  await agreesWithNode(
    `var p = Object.getPrototypeOf(Int8Array.prototype), k = Symbol.toStringTag;
var d = Object.getOwnPropertyDescriptor(p,k), get = d.get;
var out = [get.name,get.length,d.configurable,d.enumerable,typeof d.set,
  get.call(new Float64Array(0)),get.call(new Uint8ClampedArray(0)),
  typeof get.call({}),typeof get.call(null)].join("|");`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("uses the current tag once and observes deletion and replacement on the shared prototype", async () => {
  await agreesWithNode(
    `var p = Object.getPrototypeOf(Int8Array.prototype), k = Symbol.toStringTag;
var a = new Int8Array(2), calls = 0;
function tag() { return Object.prototype.toString.call(a); }
var out = tag();
delete p[k];
out += "|" + Object.prototype.hasOwnProperty.call(p,k) + "|" + tag();
Object.defineProperty(p,k,{configurable:true,get:function(){ calls++; return this === a ? "Custom" : "Wrong"; }});
out += "|" + tag() + "|" + calls;
Object.defineProperty(a,k,{value:42});
out += "|" + tag() + "|" + calls;`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
