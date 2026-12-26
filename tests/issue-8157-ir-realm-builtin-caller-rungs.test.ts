// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8157 — a getter the realm runs natively (a collection's `size`, the buffer and TypedArray getters, RegExp's flag,
// `flags` and `source` getters, Symbol's `description`), called through a value read from its property descriptor:
// the realm's built-in caller answers it with the kernel's own call. Each program is checked against node
// (tests/helpers/prepared-node-agreement.ts).
import { describe, expect, it } from "vitest";
import { NAMED_BUFFER_GETTERS, NATIVE_GETTER_IDS } from "../src/ir/program/builtin-prototype-keys.js";
import { NATIVE_REALM_CATALOG } from "../src/runtime/contracts/native-realm-catalog.js";
import { PROTO_GETTER_ID } from "../src/runtime/contracts/program-accessors.js";
import { ERROR_STACK_GETTER_ID } from "../src/runtime/contracts/realm-error-family.js";
import { REGEXP_LEGACY_STATIC_IDS } from "../src/runtime/contracts/realm-regexp-legacy.js";
import { ITERATOR_GETTER_IDS } from "../src/shared/contracts/iterator-members.js";
import { SPECIES_CONSTRUCTORS, speciesGetterId } from "../src/shared/contracts/realm-species.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8157 — the caller's native getters", () => {
  it("are every catalog getter with a native algorithm apart from the separately gated ones", () => {
    const gated = new Set<string>([
      ...SPECIES_CONSTRUCTORS.map(speciesGetterId),
      ...ITERATOR_GETTER_IDS,
      ERROR_STACK_GETTER_ID,
      PROTO_GETTER_ID,
      ...NAMED_BUFFER_GETTERS.map(({ id }) => id),
      ...REGEXP_LEGACY_STATIC_IDS,
    ]);
    const native = NATIVE_REALM_CATALOG.intrinsics
      .filter(({ callable }) => callable?.implementation === "native" && callable.initialName.startsWith("get "))
      .map(({ id }) => id)
      .filter((id) => !gated.has(id));
    expect(NATIVE_GETTER_IDS.flatMap(([, ids]) => ids).sort()).toEqual(native.sort());
  });
});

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
    // `flags` reads its flag getters in the spec's order (…, unicode, unicodeSets, sticky); Node 22 reads `sticky`
    // before `unicodeSets`, so no program here logs a read of both.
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
      "a descriptor read through an alias of Object and through a computed member of it",
      `var O = Object;
var m = new Map(); m.set(1, 1);
var g = O.getOwnPropertyDescriptor(Map.prototype, "size").get;
var k = "getOwnPropertyDescriptor";
var h = Object[k](Map.prototype, "size").get;
var out = g.call(m) + "|" + h.call(m);`,
    ],
    [
      "Symbol.prototype.description and a getter read through Reflect",
      `var d = Reflect.getOwnPropertyDescriptor(Symbol.prototype, "description").get;
var out = d.call(Symbol("x")) + "|" + String(d.call(Symbol()));`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

it(
  "saved species getters return their exact this and ignore extra arguments",
  async () =>
    agreesWithNode(
      `var constructors = [Array, ArrayBuffer, Map, Set, Promise, RegExp, Object.getPrototypeOf(Int8Array)];
 var token = {};
 var out = "";
 for (var i = 0; i < constructors.length; ++i) {
   var get = Object.getOwnPropertyDescriptor(constructors[i], Symbol.species).get;
   out += (get.call(token, 17) === token) + ":" + (get.call(null) === null) + ":" + (get.call(42) === 42) + ";";
 }`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  300000,
);
