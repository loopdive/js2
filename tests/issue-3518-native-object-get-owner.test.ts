// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { prepareGetterProgram } from "./helpers/native-getter-invocation-fixture.js";

const SOURCE = `export function run(seed: number): number {
  const captured = seed;
  const object = { get value(): number {
    if (captured < 0) throw 99;
    return captured + 4;
  } };
  return object.value;
}`;
const RECEIVER_SOURCE =
  "export function run(): number { const object = { marker: 7, get value(): number { return this.marker; } }; return object.value; }";
function sourceOracle(text = SOURCE): (value: number) => number {
  const exports: { run?: (value: number) => number } = {};
  runInNewContext(
    ts.transpileModule(text, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText,
    { exports },
    { timeout: 1000 },
  );
  if (!exports.run) throw Error("source oracle has no run");
  return exports.run;
}

/** Preserve compiler records' prototypes and native contents without invoking accessors. */
function snapshotData<T>(input: T) {
  const copies = new Map<object, object>();
  const pairs: [object, object][] = [];
  const clone = (value: unknown): unknown => {
    if (value === null || typeof value !== "object") return value;
    if (copies.has(value)) return copies.get(value);
    let copy: object;
    if (value instanceof Map) copy = new Map();
    else if (value instanceof Set) copy = new Set();
    else if (value instanceof ArrayBuffer) copy = value.slice(0);
    else if (value instanceof Uint8Array)
      copy = new Uint8Array(clone(value.buffer) as ArrayBuffer, value.byteOffset, value.byteLength);
    else if (ArrayBuffer.isView(value)) throw Error("unsupported snapshot view");
    else copy = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));
    Object.setPrototypeOf(copy, Object.getPrototypeOf(value));
    copies.set(value, copy);
    pairs.push([value, copy]);
    return copy;
  };
  const data = clone(input) as T;
  // Queue traversal preserves cycles through collection entries, own fields, and buffer aliases.
  for (const [value, copy] of pairs) {
    if (value instanceof Map)
      for (const [key, entry] of value) (copy as Map<unknown, unknown>).set(clone(key), clone(entry));
    if (value instanceof Set) for (const entry of value) (copy as Set<unknown>).add(clone(entry));
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (Object.hasOwn(descriptor, "value")) descriptor.value = clone(descriptor.value);
      Object.defineProperty(copy, key, descriptor);
    }
  }
  return { data, prototypes: pairs.map(([value]) => Object.getPrototypeOf(value)) };
}
function unchangedData(value: unknown, action: () => void) {
  const before = snapshotData(value);
  action();
  const after = snapshotData(value);
  expect(after.prototypes).toHaveLength(before.prototypes.length);
  expect(after.prototypes.every((prototype, index) => Object.is(prototype, before.prototypes[index]))).toBe(true);
  expect(after.data).toStrictEqual(before.data);
}

function snapshotControl() {
  const shared = Object.assign(Object.create(null), { value: 7 }) as { value: number };
  const buffer = new ArrayBuffer(8);
  const value = {
    shared,
    alias: shared,
    buffer,
    bytes: new Uint8Array(buffer, 2, 3),
    view: new Uint8Array(buffer, 1, 4),
    map: new Map<unknown, unknown>(),
    set: new Set<unknown>(),
    self: undefined as unknown,
  };
  value.bytes.set([3, 4, 5]);
  value.self = value;
  value.map.set(shared, value);
  value.set.add(shared).add(value);
  return value;
}
describe("physical-module snapshot controls", () => {
  it("preserves prototypes, collection contents, buffer aliases, and cycles", () => {
    const value = snapshotControl();
    const copy = snapshotData(value).data;
    unchangedData(value, () => {});
    expect(copy).toStrictEqual(value);
    expect(Object.is(copy, value)).toBe(false);
    expect(Object.getPrototypeOf(copy.shared)).toBeNull();
    expect(Object.is(copy.shared, value.shared)).toBe(false);
    expect(copy.alias).toBe(copy.shared);
    expect(copy.self).toBe(copy);
    expect(copy.map.get(copy.shared)).toBe(copy);
    expect(copy.set.has(copy.shared) && copy.set.has(copy)).toBe(true);
    expect(copy.bytes.buffer).toBe(copy.buffer);
    expect(copy.view.buffer).toBe(copy.buffer);
    expect(Object.is(copy.buffer, value.buffer)).toBe(false);
    expect([...copy.bytes]).toStrictEqual([3, 4, 5]);
  });
  it.each([
    [
      "data",
      (value: ReturnType<typeof snapshotControl>) => {
        value.shared.value++;
      },
    ],
    [
      "prototype with the same constructor",
      (value: ReturnType<typeof snapshotControl>) => {
        Object.setPrototypeOf(value, { changed: true });
      },
    ],
    [
      "Map entry",
      (value: ReturnType<typeof snapshotControl>) => {
        value.map.set(value.shared, null);
      },
    ],
    [
      "Set member",
      (value: ReturnType<typeof snapshotControl>) => {
        value.set.delete(value.shared);
      },
    ],
    [
      "typed-array bytes",
      (value: ReturnType<typeof snapshotControl>) => {
        value.bytes[0] = 99;
      },
    ],
    [
      "alias",
      (value: ReturnType<typeof snapshotControl>) => {
        value.alias = Object.assign(Object.create(null), value.shared);
      },
    ],
    [
      "cycle",
      (value: ReturnType<typeof snapshotControl>) => {
        value.self = value.shared;
      },
    ],
  ] as const)("detects a changed %s after its unchanged positive", (_name, mutate) => {
    const value = snapshotControl();
    unchangedData(value, () => {});
    expect(() => unchangedData(value, () => mutate(value))).toThrow();
  });
});

describe("source and public-path limits retained", () => {
  it("retains the genuine receiver-observing source refusal beside its Node oracle", () => {
    expect(sourceOracle(RECEIVER_SOURCE)(0)).toBe(7);
    expect(() => prepareGetterProgram(RECEIVER_SOURCE)).toThrow(/'this' reference outside an instance method body/);
  });
});
