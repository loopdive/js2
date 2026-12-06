// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { objectWriteRuntime } from "./helpers/native-object-write-fixture.js";

describe("Prepared ordinary object growth", () => {
  it("rehashes a wrapped collision cluster while dropping deleted entries", () => {
    const r = objectWriteRuntime().runtime;
    const o = r.createNull();
    const keys = [15, 31, 47, 63].map((id) => r.symbol(id));
    // All four start at the last bucket even after the 8-slot table doubles.
    expect(keys.map((key) => r.hash(key) & 15)).toEqual([15, 15, 15, 15]);
    keys.forEach((key, i) => r.data(o, key, i, 191));
    const refs = keys.map((key) => r.entryRef(o, key));
    const table = r.tableRef(o);
    r.tombstone(o, keys[1]!);
    r.grow(o);
    expect(Object.is(r.tableRef(o), table)).toBe(false);
    expect(r.stats(o)).toEqual([3, 0, flags.nullPrototype, 4, 16]);
    for (const i of [0, 2, 3]) {
      expect(Object.is(r.entryRef(o, keys[i]!), refs[i])).toBe(true);
      expect(r.entry(o, keys[i]!).slice(0, 3)).toEqual([7, i, i]);
    }
    expect(r.has(o, keys[1]!)).toBe(0);
    r.data(o, keys[1]!, 91, 191);
    expect(Object.is(r.entryRef(o, keys[1]!), refs[1])).toBe(false);
    expect(r.entry(o, keys[1]!).slice(0, 3)).toEqual([7, 4, 91]);
    r.data(o, keys[2]!, 17, 191);
    expect(Object.is(r.entryRef(o, keys[2]!), refs[2])).toBe(true);
    expect(r.entry(o, keys[2]!).slice(0, 3)).toEqual([7, 2, 17]);
  });

  it("recovers from a warmed string hint now occupied by another live key", () => {
    const r = objectWriteRuntime().runtime;
    const o = r.createNull();
    const key = r.key(14);
    const other = r.symbol(7);
    expect([r.hash(key) & 15, r.hash(other) & 15]).toEqual([15, 7]);
    r.data(o, key, 29, 191);
    r.data(o, other, 41, 191);
    expect(r.get(o, key, o)).toEqual([1, 29]);
    expect(r.stringSlotHint(key)).toBe(7);
    r.grow(o);
    expect(r.stringSlotHint(key)).toBe(7);
    expect(r.get(o, other, o)).toEqual([1, 41]);
    expect(r.get(o, key, o)).toEqual([1, 29]);
    expect(r.stringSlotHint(key)).toBe(15);
  });

  it("relocates every existing property when the internal grow runs on a non-extensible receiver", () => {
    const r = objectWriteRuntime(false, () => 73).runtime;
    const proto = r.createNull();
    const o = r.createWithPrototype(proto);
    r.data(proto, r.key(4), 37, 191);
    r.data(o, r.key(0), 11, 191);
    const getter = () => 73;
    const setter = () => {};
    r.accessor(o, r.key(1), getter, setter, 822);
    r.flags(o, flags.nonExtensible);
    r.grow(o);
    expect(r.stats(o)).toEqual([2, 0, flags.nonExtensible, 2, 16]);
    expect(r.get(o, r.key(0), o)).toEqual([1, 11]);
    expect(r.get(o, r.key(1), o)).toEqual([1, 73]);
    const entry = r.entry(o, r.key(1));
    expect(Object.is(entry[3], getter)).toBe(true);
    expect(Object.is(entry[4], setter)).toBe(true);
    expect(r.get(o, r.key(4), o)).toEqual([1, 37]);
    expect(() => r.data(o, r.key(5), 99, 191)).toThrow();
  });
});
