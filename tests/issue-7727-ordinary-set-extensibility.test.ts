// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7727 — OrdinarySet checks the receiver's extensibility before it creates a property only where the program can make
// an object non-extensible (`nonExtensibleObjects`: `Object.preventExtensions`, `freeze`, `seal`). Every other program
// keeps main's body, byte for byte.
import { describe, expect, it } from "vitest";
import { buildSourceObjectSetDefinition } from "../src/runtime/wasmgc/values/source-object-bodies.js";

const IS_EXTENSIBLE = 90;
const operands = {
  lookup: 1,
  findOrdinary: 2,
  findOwn: 3,
  objects: [],
  defineData: 4,
  bag: 5,
  entryTypeIdx: 6,
  objectTypeIdx: 7,
  isExtensible: IS_EXTENSIBLE,
  match: 8,
  entries: [],
  newVector: 9,
  push: 10,
  vectorTypeIdx: 11,
  callVector: 12,
} as unknown as Parameters<typeof buildSourceObjectSetDefinition>[0];
const callsIsExtensible = (d: Parameters<typeof buildSourceObjectSetDefinition>[0]) =>
  JSON.stringify(buildSourceObjectSetDefinition(d).body).includes(`"funcIdx":${IS_EXTENSIBLE}`);

describe("#7727 — OrdinarySet's extensibility check", () => {
  it("is absent where no object can become non-extensible", () => {
    expect(callsIsExtensible(operands)).toBe(false);
  });
  it("is emitted where the program can make an object non-extensible", () => {
    expect(callsIsExtensible({ ...operands, nonExtensibleObjects: true })).toBe(true);
  });
});
