// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { programOnPackage } from "./helpers/program-on-package.js";

/** The provider half — it reads a bag it did not build, exactly as the polyfill does. */
const PROVIDER = `
  export const NS = Object.freeze({
    __proto__: null,
    get(o, k) { return o[k]; },
    getDot(o) { return o.year; },
    keyCount(o) { return Object.keys(o).length; },
    forInCount(o) { var n = 0; for (var k in o) { n++; } return n; },
    hasKey(o, k) { return k in o ? 1 : 0; },
    // 1 = null, 2 = undefined, 3 = something else. A bag field whose value IS
    // null must not read as an absent key.
    kindOf(o, k) { var v = o[k]; return v === null ? 1 : (v === undefined ? 2 : 3); },
    // The polyfill's own shape: a sorted key array, a computed read per key.
    sumFields(o) {
      var names = ["day", "year"];
      names.sort();
      var total = 0;
      for (var i = 0; i < names.length; i++) {
        var v = o[names[i]];
        if (v !== undefined) total += v;
      }
      return total;
    },
  });`;

const CONSUMER = `
  // -1 = threw. Every other answer is the value the provider read back.
  export function litComputed() {
    try { const b = { year: 1976, day: 18 }; return NS.get(b, "year"); } catch (e) { return -1; }
  }
  export function litDot() {
    try { const b = { year: 1976, day: 18 }; return NS.getDot(b); } catch (e) { return -1; }
  }
  export function litVarKey() {
    try { const b = { year: 1976, day: 18 }; const k = "year"; return NS.get(b, k); } catch (e) { return -1; }
  }
  export function classInstance() {
    try {
      class B { constructor() { this.year = 1976; this.day = 18; } }
      return NS.get(new B(), "year");
    } catch (e) { return -1; }
  }
  export function litKeyCount() {
    try { const b = { year: 1976, day: 18, monthCode: 11 }; return NS.keyCount(b); } catch (e) { return -1; }
  }
  export function sortedKeyLoop() {
    try { const b = { year: 1976, day: 18 }; return NS.sumFields(b); } catch (e) { return -1; }
  }
  export function litForIn() {
    try { const b = { year: 1976, day: 18 }; return NS.forInCount(b); } catch (e) { return -1; }
  }
  export function litHas() {
    try { const b = { year: 1976 }; return NS.hasKey(b, "year"); } catch (e) { return -1; }
  }
  export function litHasAbsent() {
    try { const b = { year: 1976 }; return NS.hasKey(b, "nope"); } catch (e) { return -1; }
  }
  // A present key whose VALUE is null, an ABSENT key, and a key whose value is
  // "undefined" must be three distinguishable answers inside the provider. They
  // were not: the null read as absent, which made the polyfill's
  // \"!== undefined\" guard admit it.
  export function nullValued() {
    try { const b = { year: 1976, calendar: null }; return NS.kindOf(b, "calendar"); } catch (e) { return -1; }
  }
  export function absentKey() {
    try { const b = { year: 1976 }; return NS.kindOf(b, "calendar"); } catch (e) { return -1; }
  }
  export function undefinedValued() {
    try { const b = { year: 1976, calendar: undefined }; return NS.kindOf(b, "calendar"); } catch (e) { return -1; }
  }
  export function nullProtoBag() {
    try { const b = Object.create(null); b.year = 1976; return NS.get(b, "year"); } catch (e) { return -1; }
  }
  export function providerOwnBag() {
    try { return NS.get({ year: 1976 }, "year"); } catch (e) { return -1; }
  }
`;

describe("#6600 a consumer-owned carrier read inside a linked standalone provider", () => {
  it("answers the consumer's own fields for a literal bag, a class instance and Object.keys", async () => {
    const ex = await programOnPackage(PROVIDER, CONSUMER);
    expect(ex.litComputed()).toBe(1976);
    expect(ex.litDot()).toBe(1976);
    expect(ex.litVarKey()).toBe(1976);
    expect(ex.classInstance()).toBe(1976);
    expect(ex.litKeyCount()).toBe(3);
    // The polyfill's own read shape, over a sorted key array.
    expect(ex.sortedKeyLoop()).toBe(1976 + 18);
    expect(ex.litForIn()).toBe(2);
    expect(ex.litHas()).toBe(1);
    expect(ex.litHasAbsent()).toBe(0);
    // null · absent · undefined must stay three distinguishable answers.
    expect(ex.nullValued()).toBe(1);
    expect(ex.absentKey()).toBe(2);
    expect(ex.undefinedValued()).toBe(2);
    // Controls: unchanged by this slice, and measured as such.
    expect(ex.nullProtoBag()).toBe(1976);
    expect(ex.providerOwnBag()).toBe(1976);
  });
});
