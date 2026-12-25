// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Python program as the typed IR program that the shared preparation, optimizer and backends take. */
import { AllocSiteRegistry } from "../../ir/analysis/alloc-registry.js";
import { irUnitCallableBindingId } from "../../ir/core/callable-bindings.js";
import type { IrProgramCallableBindingRecord } from "../../ir/program/callable-bindings.js";
import type { TypedIrProgramGlobal, TypedIrProgramInput } from "../../ir/program/input-contracts.js";
import type { IrModuleInitPlan } from "../../ir/program/startup.js";
import type { IrSourceId } from "../../shared/contracts/ir-identity.js";
import type { IrTerminalUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { createIrBindingId, createIrSourceId, createIrUnitId } from "../../shared/contracts/identity-values.js";
import { globalBindings, type PlacedFunction, PythonCode } from "./code.js";
import type { PythonPosition } from "./diagnostics.js";
import { parsePython } from "./parser.js";

export type PythonProgram = Omit<TypedIrProgramInput, "allocations"> & {
  readonly allocations: AllocSiteRegistry;
};

const START: PythonPosition = { line: 1, column: 1 };
const MODULE_INIT = "<module-init>";

type UnitKind = "top-level-function" | "module-init";

export function pythonProgram(source: string, fileName: string): PythonProgram {
  const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: fileName });
  const allocations = new AllocSiteRegistry();
  const unitId = (kind: UnitKind, ordinal: number) => createIrUnitId({ sourceId, lexicalOwnerId: null, kind, ordinal });
  const storageOwner = unitId("module-init", 0);
  const code = new PythonCode(parsePython(source), {
    sourceId,
    start: { unitId: storageOwner, name: MODULE_INIT },
    storageOwner,
    allocations,
    firstGlobal: 0,
    exportsFunctions: true,
    unitId: (ordinal) => unitId("top-level-function", ordinal),
  });
  const start = code.translate();
  const { functions, globals } = code;
  /** The preparation wants an extent of each unit in the source; the order of the units stands for it. */
  const unit = (
    kind: UnitKind,
    ordinal: number,
    { unitId: id, name, position }: Pick<PlacedFunction, "unitId" | "name" | "position">,
  ): IrTerminalUnitRecord => {
    const observedKind = kind === "module-init" ? kind : "function";
    return {
      id,
      sourceId,
      lexicalOwnerId: null,
      kind,
      ordinal,
      displayName: name,
      ...position,
      declarationStart: ordinal,
      declarationEnd: ordinal + 1,
      terminal: true,
      terminalOwnerId: id,
      observedKind,
      legacyKey: `${fileName}::${observedKind}::${name}#0`,
      legacyMatchName: name,
      legacyOrdinal: 0,
      staticClassMember: false,
      legacyBodyAvailable: true,
    };
  };
  const units = [
    ...functions.map((placed) => unit("top-level-function", placed.ordinal, placed)),
    unit("module-init", 0, { ...start, position: START }),
  ];
  return {
    inventory: {
      sources: [
        {
          id: sourceId,
          kind: "entry",
          order: 0,
          sourceKey: fileName,
          displayName: fileName,
          originalFileName: fileName,
        },
      ],
      classes: [],
      allUnits: units,
      terminalUnits: units,
    },
    ir: { functions: [...functions.map(({ code: translated }) => translated!), start] },
    derivedUnits: [],
    startup: [startupPlan(sourceId, start.unitId, functions, globals)],
    callables: callables(sourceId, functions),
    globals,
    allocations,
  };
}

const exportedOnes = (functions: readonly PlacedFunction[]) => functions.filter(({ exported }) => exported);

function startupPlan(
  sourceId: IrSourceId,
  unitId: IrModuleInitPlan["unitId"],
  functions: readonly PlacedFunction[],
  globals: readonly TypedIrProgramGlobal[],
): IrModuleInitPlan {
  const extent = { start: 0, end: 1 };
  return {
    sourceId,
    unitId,
    executable: true,
    bindings: globalBindings(sourceId, globals),
    liveSeeds: [],
    evaluations: [
      {
        key: `${sourceId}:eval:0`,
        kind: "statement",
        sourceOrdinal: 0,
        statementOrdinal: 0,
        nestedOrdinal: 0,
        ...extent,
        classId: null,
        bindingIds: [],
        legacyKey: "statement:0:1",
      },
    ],
    exports: exportedOnes(functions).map(({ unitId: target, name }) => ({
      externalName: name,
      localName: name,
      targetBindingId: irUnitCallableBindingId(target),
      ...extent,
    })),
    // The host starts the module, so that it still has the module when that raises.
    invocation: {
      target: "standalone",
      kind: "deferred-export",
      exactlyOnce: true,
    },
    gaps: [],
  };
}

function callables(sourceId: IrSourceId, functions: readonly PlacedFunction[]): IrProgramCallableBindingRecord[] {
  const row = (placed: PlacedFunction, bindingOrdinal: number) => {
    const bindingId = irUnitCallableBindingId(placed.unitId);
    return {
      bindingId,
      sourceId,
      declarationOrdinal: placed.ordinal,
      bindingOrdinal,
      localName: placed.name,
      targetBindingId: bindingId,
      canonicalBindingId: bindingId,
      targetUnitId: placed.unitId,
    };
  };
  return [
    ...functions.map((placed, ordinal) => ({ ...row(placed, ordinal), kind: "source" as const })),
    ...exportedOnes(functions).map((placed, ordinal) => ({
      ...row(placed, ordinal),
      kind: "export-alias" as const,
      bindingId: createIrBindingId({ ownerId: sourceId, domain: "callable", role: "module-export-callable", ordinal }),
    })),
  ];
}
