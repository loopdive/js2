// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { asValueId, type IrClassShape, type IrType, irVal } from "../src/ir/nodes.js";
import { FixedParts } from "../src/ir/packed/fixed-parts.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { preparedIrRuntimeAbiAnchor } from "../src/ir/program/runtime-abi-identity.js";
import { createTestIrClassId } from "./helpers/ir-identities.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

it("requires a unique entry for each source list, including mutable records and accessors", () => {
  const { inventory } = requireProgram(prepareWholeIrProgram(sourceInput()));
  const entry = preparedIrRuntimeAbiAnchor(inventory);
  const source = { ...entry, kind: "source" as typeof entry.kind };
  const lookup = (sources: typeof inventory.sources) => preparedIrRuntimeAbiAnchor({ ...inventory, sources });
  const copied = Object.freeze({ ...entry });
  const list = Object.freeze([source, copied]);
  expect(lookup(list)).toBe(copied);
  source.kind = "entry";
  expect(() => lookup(list)).toThrow("one exact entry");
  const dynamic = Object.freeze({
    ...entry,
    get kind() {
      return source.kind;
    },
  });
  const indirect = Object.freeze([dynamic]);
  expect(lookup(indirect)).toBe(dynamic);
  source.kind = "source";
  expect(() => lookup(indirect)).toThrow("one exact entry");
  expect(preparedIrRuntimeAbiAnchor(inventory)).toBe(entry);
});

const shape: IrClassShape = Object.freeze({
  className: "Pair",
  classId: createTestIrClassId("Pair"),
  fields: Object.freeze([]),
  methods: Object.freeze([]),
  constructorParams: Object.freeze([]),
});
const typeOf = (shape: IrClassShape) => Object.freeze({ kind: "class", shape } as const);

function numbers() {
  const parts = new FixedParts();
  return (resultType: IrType) =>
    parts.numberOf({ kind: "class.new", shape, args: [], result: asValueId(1), resultType });
}

it("retains the complete class type key across fresh wrappers and independent shapes", () => {
  const key = numbers();
  const original = key(typeOf(shape));
  expect(key(typeOf(shape))).toBe(original);
  expect(key(typeOf({ ...shape }))).toBe(original);
  expect(key(typeOf({ ...shape, className: "Other" }))).not.toBe(original);
  expect(key(Object.freeze({ shape, kind: "class" } as const))).not.toBe(original);
  expect(key(Object.freeze({ ...typeOf(shape), extra: 1 }))).not.toBe(original);
});

it("reads a changed field list even below a frozen class shape", () => {
  const key = numbers();
  const fields = [{ name: "x", type: irVal({ kind: "f64" }) }];
  const current = Object.freeze({ ...shape, fields });
  const original = key(typeOf(current));
  fields[0]!.name = "y";
  expect(key(typeOf(current))).not.toBe(original);
});
