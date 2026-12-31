// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The typed IR program of a source that is not TypeScript, as the shared preparation, optimizer and backends take it. */
import { irModuleGlobalBindingId } from "../ir/abi-bindings.js";
import type { AllocSiteRegistry } from "../ir/analysis/alloc-registry.js";
import { irUnitCallableBindingId } from "../ir/core/callable-bindings.js";
import type { IrFunction } from "../ir/core/nodes.js";
import type { IrProgramCallableBindingRecord } from "../ir/program/callable-bindings.js";
import type { TypedIrProgramGlobal, TypedIrProgramInput } from "../ir/program/input-contracts.js";
import type { IrModuleInitPlan } from "../ir/program/startup.js";
import { createIrBindingId, createIrUnitId } from "../shared/contracts/identity-values.js";
import type { IrSourceId, IrUnitId } from "../shared/contracts/ir-identity.js";
import type { IrTerminalUnitRecord } from "../shared/contracts/ir-unit-inventory.js";

export interface ProgramFunction {
  readonly id: Pick<IrFunction, "unitId" | "name">;
  readonly position: { readonly line: number; readonly column: number };
  /** The host can call it. */
  readonly exported: boolean;
  readonly code: IrFunction;
}

export interface SourceProgram {
  readonly sourceId: IrSourceId;
  readonly fileName: string;
  /** The code that runs when the module starts. */
  readonly start: ProgramFunction;
  /** The unit of each has its place in the list as its ordinal. */
  readonly functions: readonly ProgramFunction[];
  readonly globals: readonly TypedIrProgramGlobal[];
  readonly allocations: AllocSiteRegistry;
}

export type ProgramInput = Omit<TypedIrProgramInput, "allocations"> & { readonly allocations: AllocSiteRegistry };
type UnitKind = "top-level-function" | "module-init";

export const sourceUnitId = (sourceId: IrSourceId, kind: UnitKind, ordinal: number): IrUnitId =>
  createIrUnitId({ sourceId, lexicalOwnerId: null, kind, ordinal });

export function programInput(program: SourceProgram): ProgramInput {
  const { sourceId, fileName, start, functions, globals, allocations } = program;
  const units = [
    ...functions.map((fn, ordinal) => unitOf(program, fn, "top-level-function", ordinal)),
    unitOf(program, start, "module-init", 0),
  ];
  const source = { id: sourceId, kind: "entry", order: 0, sourceKey: fileName } as const;
  return {
    inventory: {
      sources: [{ ...source, displayName: fileName, originalFileName: fileName }],
      classes: [],
      allUnits: units,
      terminalUnits: units,
    },
    ir: { functions: [...functions.map(({ code }) => code), start.code] },
    derivedUnits: [],
    startup: [startupPlan(program)],
    callables: callablesOf(program),
    globals,
    allocations,
  };
}

/** The preparation wants an extent of each unit in the source; the order of the units stands for it. */
function unitOf(
  { sourceId, fileName }: SourceProgram,
  { id: { unitId: id, name }, position: { line, column } }: ProgramFunction,
  kind: UnitKind,
  ordinal: number,
): IrTerminalUnitRecord {
  const observedKind = kind === "module-init" ? kind : "function";
  return {
    id,
    sourceId,
    lexicalOwnerId: null,
    kind,
    ordinal,
    displayName: name,
    line,
    column,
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
}

const exportedOnes = (functions: readonly ProgramFunction[]) =>
  functions.map((fn, declarationOrdinal) => ({ ...fn, declarationOrdinal })).filter(({ exported }) => exported);

function startupPlan({ sourceId, start, functions, globals }: SourceProgram): IrModuleInitPlan {
  const extent = { start: 0, end: 1 };
  return {
    sourceId,
    unitId: start.id.unitId,
    executable: true,
    bindings: globals.map(({ binding }, declarationOrdinal) => ({
      declarationOrdinal,
      names: [binding.globalRef.name],
      declarationKind: "var",
      mutable: true,
      initialization: "undefined-at-instantiation",
      globalBindingId: irModuleGlobalBindingId(sourceId, declarationOrdinal),
      tdzBindingId: null,
      ...extent,
    })),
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
    exports: exportedOnes(functions).map(({ id: { unitId, name } }) => ({
      externalName: name,
      localName: name,
      targetBindingId: irUnitCallableBindingId(unitId),
      ...extent,
    })),
    // The host starts the module, so that it still has the module when that fails.
    invocation: { target: "standalone", kind: "deferred-export", exactlyOnce: true },
    gaps: [],
  };
}

function callablesOf({ sourceId, functions }: SourceProgram): IrProgramCallableBindingRecord[] {
  const row = ({ unitId, name }: ProgramFunction["id"], declarationOrdinal: number, bindingOrdinal: number) => {
    const bindingId = irUnitCallableBindingId(unitId);
    return {
      bindingId,
      sourceId,
      declarationOrdinal,
      bindingOrdinal,
      localName: name,
      targetBindingId: bindingId,
      canonicalBindingId: bindingId,
      targetUnitId: unitId,
    };
  };
  return [
    ...functions.map(({ id }, ordinal) => ({ ...row(id, ordinal, ordinal), kind: "source" as const })),
    ...exportedOnes(functions).map(({ id, declarationOrdinal }, ordinal) => ({
      ...row(id, declarationOrdinal, ordinal),
      kind: "export-alias" as const,
      bindingId: createIrBindingId({ ownerId: sourceId, domain: "callable", role: "module-export-callable", ordinal }),
    })),
  ];
}
