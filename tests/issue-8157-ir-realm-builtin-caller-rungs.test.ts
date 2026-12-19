// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8157 — a getter the realm runs natively (a collection's `size`, the buffer and TypedArray getters, RegExp's flag,
// `flags` and `source` getters, Symbol's `description`), called through a value read from its property descriptor:
// the realm's built-in caller answers it with the kernel's own call. Each program is checked against node
// (tests/helpers/prepared-node-agreement.ts).
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8157 — native getters called through a value agree with node", () => {
  it.each([
    [
      "Map and Set size: a collection of its kind, the TypeError for any other this, `new` of the getter",
      `function te(g) { try { return String(g()); } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var size = Object.getOwnPropertyDescriptor(Map.prototype, "size").get;
var setSize = Object.getOwnPropertyDescriptor(Set.prototype, "size").get;
var m = new Map(); m.set(1, 2); m.set(3, 4);
var s = new Set(); s.add(1);
var detached = size;
var out = size.call(m) + "|" + setSize.call(s) + "|" + te(function () { return size.call(s); })
  + te(function () { return size.call(1); }) + te(function () { return size.call({}); })
  + te(function () { return detached(); }) + te(function () { return new size(); });`,
    ],
    [
      "DataView, ArrayBuffer and TypedArray getters, each refusing another buffer kind",
      `function te(g) { try { return String(g()); } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var b = new ArrayBuffer(8);
var dv = new DataView(b, 2, 4);
var ta = new Int8Array(b, 1, 3);
var get = function (o, k) { return Object.getOwnPropertyDescriptor(o, k).get; };
var TA = Object.getPrototypeOf(Int8Array.prototype);
var out = (get(DataView.prototype, "buffer").call(dv) === b) + "|" + get(DataView.prototype, "byteOffset").call(dv)
  + "|" + get(DataView.prototype, "byteLength").call(dv) + "|" + get(ArrayBuffer.prototype, "byteLength").call(b)
  + "|" + get(TA, "length").call(ta) + "|" + get(TA, "byteOffset").call(ta)
  + te(function () { return get(ArrayBuffer.prototype, "byteLength").call(dv); })
  + te(function () { return get(DataView.prototype, "buffer").call(b); })
  + te(function () { return get(DataView.prototype, "buffer").call(ta); });`,
    ],
    [
      "RegExp getters: a RegExp, RegExp.prototype, flags over an ordinary object's own getters",
      `function te(g) { try { return String(g()); } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var get = function (k) { return Object.getOwnPropertyDescriptor(RegExp.prototype, k).get; };
var log = "";
var o = { get global() { log += "g"; return 1; }, get sticky() { log += "y"; return ""; } };
var out = get("global").call(/a/g) + "|" + get("global").call(/a/) + "|" + get("global").call(RegExp.prototype)
  + "|" + get("source").call(/ab+/) + "|" + get("flags").call(/a/gim) + "|" + get("flags").call(o) + log
  + te(function () { return get("global").call({}); }) + te(function () { return get("flags").call(1); });`,
    ],
    [
      "Symbol.prototype.description and a getter read through Reflect",
      `var d = Reflect.getOwnPropertyDescriptor(Symbol.prototype, "description").get;
var out = d.call(Symbol("x")) + "|" + String(d.call(Symbol()));`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});
