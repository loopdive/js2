// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import {
  buildIrUnitInventory,
  createDerivedIrUnitId,
  type IrSourceId,
  type IrUnitId,
  type IrUnitInventory,
} from "../src/ir/identity.js";
import {
  ProgramAbiInvariantError,
  ProgramAbiMap,
  type ProgramAbiDerivedUnitRecord,
  type ProgramAbiInvariantCode,
} from "../src/ir/prepared-program/program-abi.js";
import { ts } from "../src/ts-api.js";

interface SessionFixture {
  readonly inventory: IrUnitInventory;
  readonly sourceId: IrSourceId;
  readonly sourceOrder: number;
  readonly firstUnitId: IrUnitId;
  readonly secondUnitId: IrUnitId;
}

function source(fileName: string, text: string): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function sessionFixture(fileName = "/repo/session.ts"): SessionFixture {
  const file = source(
    fileName,
    `
      function first() {}
      function second() {}
    `,
  );
  const inventory = buildIrUnitInventory([file], { entrySource: file });
  const first = inventory.allUnits.find((unit) => unit.kind === "top-level-function" && unit.displayName === "first");
  const second = inventory.allUnits.find((unit) => unit.kind === "top-level-function" && unit.displayName === "second");
  if (!first || !second) throw new Error("invalid ABI session fixture");
  return {
    inventory,
    sourceId: inventory.sources[0]!.id,
    sourceOrder: inventory.sources[0]!.order,
    firstUnitId: first.id,
    secondUnitId: second.id,
  };
}

function expectInvariant(action: () => unknown, code: ProgramAbiInvariantCode): ProgramAbiInvariantError {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ProgramAbiInvariantError);
  expect((caught as ProgramAbiInvariantError).code).toBe(code);
  return caught as ProgramAbiInvariantError;
}

describe("#3520 ProgramAbiMap derived-unit provenance", () => {
  function baseDerivedRecord(
    fixture: SessionFixture,
    parentId: IrUnitId,
    role: "lifted-closure" | "monomorphization-clone",
    ordinal: number,
  ): ProgramAbiDerivedUnitRecord {
    const parent = fixture.inventory.allUnits.find((unit) => unit.id === parentId)!;
    return {
      id: createDerivedIrUnitId({ parentId, role, ordinal }),
      parentId,
      terminalOwnerId: parent.terminalOwnerId,
      sourceId: fixture.sourceId,
      role,
      ordinal,
    };
  }

  it("rejects invalid IDs, duplicate units, unknown parents/sources/owners, and ownership mismatches", () => {
    const fixture = sessionFixture();
    const valid = baseDerivedRecord(fixture, fixture.firstUnitId, "lifted-closure", 0);
    expectInvariant(() => new ProgramAbiMap(fixture.inventory, [valid, valid]), "duplicate-derived-unit");
    expectInvariant(
      () => new ProgramAbiMap(fixture.inventory, [{ ...valid, id: "not-the-derived-id" as IrUnitId }]),
      "invalid-derived-unit",
    );

    const unknownParent = "ir-unit:v1:unknown" as IrUnitId;
    const unknownParentRecord: ProgramAbiDerivedUnitRecord = {
      ...valid,
      id: createDerivedIrUnitId({ parentId: unknownParent, role: "lifted-closure", ordinal: 0 }),
      parentId: unknownParent,
    };
    expectInvariant(() => new ProgramAbiMap(fixture.inventory, [unknownParentRecord]), "unknown-derived-parent");

    const foreign = sessionFixture("/other/foreign.ts");
    expectInvariant(
      () => new ProgramAbiMap(fixture.inventory, [{ ...valid, sourceId: foreign.sourceId }]),
      "unknown-derived-source",
    );
    expectInvariant(
      () =>
        new ProgramAbiMap(fixture.inventory, [
          { ...valid, terminalOwnerId: "ir-unit:v1:missing-terminal" as IrUnitId },
        ]),
      "unknown-derived-terminal-owner",
    );
    const second = fixture.inventory.allUnits.find((unit) => unit.id === fixture.secondUnitId)!;
    expectInvariant(
      () => new ProgramAbiMap(fixture.inventory, [{ ...valid, terminalOwnerId: second.terminalOwnerId }]),
      "derived-terminal-owner-mismatch",
    );
  });

  it("rejects a known but different source from the parent", () => {
    const firstFile = source("/repo/a.ts", "export function first() {}");
    const secondFile = source("/repo/b.ts", "export function second() {}");
    const inventory = buildIrUnitInventory([firstFile, secondFile], { entrySource: firstFile });
    const parent = inventory.allUnits.find(
      (unit) => unit.kind === "top-level-function" && unit.displayName === "first",
    )!;
    const otherSource = inventory.sources.find((record) => record.id !== parent.sourceId)!;
    const record: ProgramAbiDerivedUnitRecord = {
      id: createDerivedIrUnitId({ parentId: parent.id, role: "lifted-closure", ordinal: 0 }),
      parentId: parent.id,
      terminalOwnerId: parent.terminalOwnerId,
      sourceId: otherSource.id,
      role: "lifted-closure",
      ordinal: 0,
    };
    expectInvariant(() => new ProgramAbiMap(inventory, [record]), "derived-source-mismatch");
  });
});
