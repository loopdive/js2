// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8634) The brands of the realm's objects share one word with each other and with the object's own flags. Two that
 * coincide are a wrong answer no other test need notice, so the table is compared here.
 */
import { describe, expect, it } from "vitest";
import { NOT_CONSTRUCTOR } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import {
  BUILTIN_FIXED_FLAG,
  BUILTIN_GUARDED_FLAG,
  BUILTIN_IDENTITY_ONLY_FLAG,
} from "../src/runtime/wasmgc/values/builtin-function-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import {
  BRAND_NUMBER_BITS,
  REALM_BRAND,
  anyBrand,
  isNumberedBrand,
  type RealmBrand,
} from "../src/shared/contracts/realm-brands.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 90_000;
const brands = Object.entries(REALM_BRAND) as [name: string, brand: RealmBrand][];
const numbers = brands.filter(([, brand]) => isNumberedBrand(brand));
const bits = brands.filter(([, brand]) => !isNumberedBrand(brand));

describe("#8634 the table of realm brands", () => {
  it("gives every brand a value of its own", () => {
    expect(new Set(brands.map(([, brand]) => brand)).size).toBe(brands.length);
  });

  it("gives a bit brand one bit, that no other brand, number or object flag has", () => {
    const { nonExtensible, sealed, frozen, nullPrototype } = ORDINARY_OBJECT_DESCRIPTOR_ENCODING;
    const objectFlags = [nonExtensible, sealed, frozen, nullPrototype, NOT_CONSTRUCTOR];
    const builtinFlags = [BUILTIN_IDENTITY_ONLY_FLAG, BUILTIN_FIXED_FLAG, BUILTIN_GUARDED_FLAG];
    let taken = [...objectFlags, ...builtinFlags].reduce((all, flag) => all | flag, BRAND_NUMBER_BITS);
    for (const [name, brand] of bits) {
      expect([name, brand & (brand - 1)]).toEqual([name, 0]);
      expect([name, brand & taken]).toEqual([name, 0]);
      taken |= brand;
    }
  });

  it("keeps a numbered brand within the bits of the number", () => {
    for (const [name, brand] of numbers) expect([name, brand & ~BRAND_NUMBER_BITS]).toEqual([name, 0]);
  });

  it("takes only bits together", () => {
    expect(anyBrand(REALM_BRAND.dataView, REALM_BRAND.typedArray)).toBe(REALM_BRAND.dataView | REALM_BRAND.typedArray);
    // @ts-expect-error A union of numbers is a third number.
    anyBrand(REALM_BRAND.Map, REALM_BRAND.Set);
    // @ts-expect-error So is one written out, and it is no brand.
    const union: RealmBrand = REALM_BRAND.Map | REALM_BRAND.Set;
    expect(brands.some(([, brand]) => brand === union)).toBe(true);
  });

  // A numbered brand asked of an object that has another number, a bit or neither, and a bit asked of a number.
  it.each([
    [
      "iterators",
      `var objects = [[1], (function* () { yield 1; })(), [1].values(), new Map().keys(), new Set().values(), new Map(), {}];
function test(k, o) {
  if (k === 5) { if (Array.isArray(o)) return; throw new TypeError(); }
  objects[k].next.call(o);
}`,
      [1, 2, 3, 4, 5],
    ],
    [
      "collections",
      `var objects = [new Map(), new Set(), new WeakMap(), new WeakSet(), new Map().keys(), [1], {}];
function test(k, o) {
  if (k === 0) Map.prototype.has.call(o, o);
  if (k === 1) Set.prototype.has.call(o, o);
  if (k === 2) WeakMap.prototype.has.call(o, o);
  if (k === 3) WeakSet.prototype.has.call(o, o);
  if (k === 4) mapSize.call(o);
}
var mapSize = Object.getOwnPropertyDescriptor(Map.prototype, "size").get;`,
      [0, 1, 2, 3, 4],
    ],
  ])(
    "tells the %s from each other and from the rest",
    async (_name, test, asked) => {
      const source = `${test}
var asked = [${asked}], out = "";
for (var i = 0; i < asked.length; i++) {
  for (var j = 0; j < objects.length; j++) {
    var held = "1";
    try { test(asked[i], objects[j]); } catch (e) { held = e instanceof TypeError ? "0" : "?"; }
    out += held;
  }
  out += ";";
}`;
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );
});
