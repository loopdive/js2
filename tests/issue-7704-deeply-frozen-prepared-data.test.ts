// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7704 — deeply frozen prepared data is read from the value, not from a table of every frozen object. With the
// self-checks off a frozen data root is trusted and passed by reference; a frozen collection is trusted only when its
// members were settled by a producer. With them on, the same roots are trusted only after a walk proves them deeply
// frozen, and a root over a part that can still change throws.
import { afterEach, describe, expect, it } from "vitest";
import {
  freezePreparedIrRuntimeValue,
  freezePreparedIrValue,
  isDeeplyFrozenPreparedIrValue,
  preparedIrDataMismatch,
  preparedIrReadonlyMap,
} from "../src/ir/program/data.js";
import { isImmutablePreparedIrValue } from "../src/ir/program/settled-verdict.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const validationAtStart = preparedValidationEnabled();
afterEach(() => setPreparedValidation(validationAtStart));

describe("#7704 deeply frozen prepared data, self-checks off", () => {
  it("returns a copy it produced by identity on a second call", () => {
    setPreparedValidation(false);
    const copy = freezePreparedIrValue({ rows: [{ name: "a" }], keys: new Map([["k", { v: 1 }]]) });
    expect(isDeeplyFrozenPreparedIrValue(copy as object)).toBe(true);
    expect(freezePreparedIrValue(copy)).toBe(copy);
    const keys = (copy as { keys: ReadonlyMap<string, unknown> }).keys;
    expect(isDeeplyFrozenPreparedIrValue(keys)).toBe(true);
    expect(freezePreparedIrValue(keys)).toBe(keys);
  });

  it("does not trust a frozen map built over a live member, and copies it", () => {
    setPreparedValidation(false);
    const live = { value: 1 };
    const map = preparedIrReadonlyMap([["k", live]]);
    expect(Object.isFrozen(map)).toBe(true);
    expect(isDeeplyFrozenPreparedIrValue(map)).toBe(false);
    expect(isImmutablePreparedIrValue(map)).toBe(false);
    const copy = freezePreparedIrValue(map) as ReadonlyMap<string, { value: number }>;
    expect(copy).not.toBe(map);
    expect(copy.get("k")).not.toBe(live);
    expect(Object.isFrozen(copy.get("k"))).toBe(true);
    live.value = 2;
    expect(copy.get("k")!.value).toBe(1);
  });

  it("shares a frozen array under an unfrozen root, and copies an unfrozen one deeply", () => {
    setPreparedValidation(false);
    const record = { value: 1 };
    const rows = Object.freeze([record]);
    const copy = freezePreparedIrValue({ rows }) as { rows: readonly { value: number }[] };
    // The frozen array is trusted as its producer's promise; this one broke it, so its record is shared.
    expect(copy.rows).toBe(rows);
    const unfrozenRows = [record];
    const deep = freezePreparedIrValue({ rows: unfrozenRows }) as { rows: readonly { value: number }[] };
    expect(deep.rows).not.toBe(unfrozenRows);
    expect(deep.rows[0]).not.toBe(record);
    expect(Object.isFrozen(deep.rows[0])).toBe(true);
  });

  it("freezes the children of an already-frozen top object and settles its collections", () => {
    setPreparedValidation(false);
    const child = { value: 1 };
    const members = preparedIrReadonlyMap([["k", { nested: [1] }]]);
    const top = Object.freeze({ child, members });
    expect(freezePreparedIrRuntimeValue(top)).toBe(top);
    expect(Object.isFrozen(child)).toBe(true);
    expect(Object.isFrozen(members.get("k"))).toBe(true);
    expect(isDeeplyFrozenPreparedIrValue(members)).toBe(true);
  });

  it("(#9964) freezes every element of an array, whatever the array says it holds", () => {
    setPreparedValidation(false);
    const rows = Object.defineProperty([{ value: 1 }, { value: 2 }], "forEach", { value: () => undefined });
    freezePreparedIrRuntimeValue(rows);
    expect(Object.isFrozen(rows) && Object.isFrozen(rows[0]) && Object.isFrozen(rows[1])).toBe(true);
    expect(() => freezePreparedIrRuntimeValue([() => 1])).toThrow("executable functions");
  });

  it("settles no collection when the walk refuses part-way", () => {
    setPreparedValidation(false);
    const inner = preparedIrReadonlyMap([["deep", { when: new Date(0) }]]);
    const outer = preparedIrReadonlyMap([["inner", inner]]);
    expect(() => freezePreparedIrRuntimeValue({ outer })).toThrow("mutable or executable context state");
    expect(isDeeplyFrozenPreparedIrValue(outer)).toBe(false);
    expect(isDeeplyFrozenPreparedIrValue(inner)).toBe(false);
  });
});

it("(#9964) refuses an accessor with the self-checks on", () => {
  setPreparedValidation(true);
  expect(() =>
    freezePreparedIrRuntimeValue({
      get value() {
        return 1;
      },
    }),
  ).toThrow("must be non-executable data");
});

describe("#7704 an array with a foreign prototype is never vouched for", () => {
  class Rows extends Array<number> {}
  it.each([false, true])("self-checks %s", (validation) => {
    setPreparedValidation(validation);
    const rows = Rows.from([1]);
    const members = preparedIrReadonlyMap([["rows", rows]]);
    freezePreparedIrRuntimeValue(Object.freeze({ members }));
    expect(Object.isFrozen(rows)).toBe(true);
    expect(isDeeplyFrozenPreparedIrValue(members)).toBe(false);
    expect(isImmutablePreparedIrValue(members)).toBe(false);
  });

  it.each([false, true])("refuses an array subclass on the copy path, self-checks %s", (validation) => {
    setPreparedValidation(validation);
    expect(() => freezePreparedIrValue(new Map([["rows", Rows.from([1])]]))).toThrow("unsupported mutable Rows");
  });

  it("copies an array with an own constructor as a plain array, holes kept", () => {
    setPreparedValidation(false);
    const rows = Object.defineProperty([1], "constructor", { value: Rows });
    rows[2] = 3;
    const copy = freezePreparedIrValue(new Map([["rows", rows]])) as ReadonlyMap<string, unknown[]>;
    expect(Object.getPrototypeOf(copy.get("rows"))).toBe(Array.prototype);
    expect(1 in copy.get("rows")!).toBe(false);
  });
});

describe("#7704 a frozen collection subclass is never walked or settled", () => {
  const FrozenMap = preparedIrReadonlyMap([]).constructor as new (
    entries: Iterable<readonly [unknown, unknown]>,
  ) => object;
  const hidden = { mutable: 1 };
  class Plain extends FrozenMap {}
  class Liar extends FrozenMap {
    *[Symbol.iterator]() {}
    get() {
      return hidden;
    }
  }
  it.each([
    ["plain", Plain],
    ["liar-iterator", Liar],
  ])("%s subclass member", (_name, Subclass) => {
    setPreparedValidation(false);
    const outer = preparedIrReadonlyMap([["inner", new Subclass([["k", hidden]])]]);
    expect(() => freezePreparedIrRuntimeValue(outer)).toThrow("mutable or executable context state");
    expect(Object.isFrozen(hidden)).toBe(false);
    expect(isDeeplyFrozenPreparedIrValue(outer)).toBe(false);
    expect(isImmutablePreparedIrValue(outer)).toBe(false);
    setPreparedValidation(true);
    expect(isImmutablePreparedIrValue(outer)).toBe(false);
  });
});

describe("#7704 deeply frozen prepared data, self-checks on", () => {
  it("trusts a root its walk proved deeply frozen, as with them off", () => {
    setPreparedValidation(true);
    const copy = freezePreparedIrValue({ rows: [{ name: "a" }], keys: new Map([["k", { v: 1 }]]) });
    expect(isDeeplyFrozenPreparedIrValue(copy as object)).toBe(true);
    expect(freezePreparedIrValue(copy)).toBe(copy);
    expect(preparedIrDataMismatch(copy, copy)).toBeUndefined();
  });

  it("throws on a frozen record over a mutable array and names the node", () => {
    setPreparedValidation(true);
    const shallow = Object.freeze({ rows: Object.freeze([Object.freeze({ cells: [1] })]) });
    const message = "a root frozen as prepared data holds a part that can still change at (root).rows.0.cells";
    expect(() => isDeeplyFrozenPreparedIrValue(shallow)).toThrow(message);
    expect(() => freezePreparedIrValue({ shallow })).toThrow(message);
  });

  it("throws on a frozen array over a mutable record, the case the self-checks-off test shares", () => {
    setPreparedValidation(true);
    expect(() => freezePreparedIrValue({ rows: Object.freeze([{ value: 1 }]) })).toThrow("at (root).0");
  });

  it("throws on an accessor or a function under a frozen root", () => {
    setPreparedValidation(true);
    const accessor = Object.freeze(Object.defineProperty({}, "value", { get: () => 1, enumerable: true }));
    expect(() => isDeeplyFrozenPreparedIrValue(Object.freeze({ accessor }))).toThrow("at (root).accessor.value");
    expect(() => isDeeplyFrozenPreparedIrValue(Object.freeze([() => 1]))).toThrow("at (root).0");
  });
});
