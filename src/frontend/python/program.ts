// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Python program as the typed IR program that the shared preparation, optimizer and backends take. */
import { irModuleGlobalBindingId, irModuleGlobalRef } from "../../ir/abi-bindings.js";
import { AllocSiteRegistry } from "../../ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../../ir/builder.js";
import { irUnitCallableBindingId, irUnitFuncRef } from "../../ir/core/callable-bindings.js";
import type { IrFunction } from "../../ir/core/nodes.js";
import type { IrFuncRef, IrGlobalRef } from "../../ir/core/value-references.js";
import type { IrProgramCallableBindingRecord } from "../../ir/program/callable-bindings.js";
import type { TypedIrProgramGlobal, TypedIrProgramInput } from "../../ir/program/input-contracts.js";
import type { IrModuleInitPlan } from "../../ir/program/startup.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrTerminalUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { createIrBindingId, createIrSourceId, createIrUnitId } from "../../shared/contracts/identity-values.js";
import { type ModuleCall, PythonBody, storageType } from "./body.js";
import { type PythonPosition, refuse } from "./diagnostics.js";
import { lowerStatements } from "./lower-statement.js";
import { type ModuleStorage, type PythonFunction, PythonModule } from "./module.js";
import { parsePython } from "./parser.js";
import { PRELUDE } from "./prelude.js";
import type { FunctionDefinition, Statement } from "./syntax.js";
import { irTypeOf, isNumeric, type ResultType, type ValueType } from "./types.js";

export type PythonProgram = Omit<TypedIrProgramInput, "allocations"> & {
  readonly allocations: AllocSiteRegistry;
};

const START: PythonPosition = { line: 1, column: 1 };
const MODULE_INIT = "<module-init>";

export function pythonProgram(source: string, fileName: string): PythonProgram {
  return new ProgramBuilder(fileName).program(parsePython(source));
}

interface PendingFunction {
  readonly module: PythonModule;
  readonly name: string;
  readonly unit: IrTerminalUnitRecord;
  readonly ref: IrFuncRef;
  /** The host calls it: a public function of numbers. */
  readonly exported: boolean;
}

class ProgramBuilder implements ModuleStorage {
  private readonly sourceId;
  private readonly allocations = new AllocSiteRegistry();
  private readonly functions: PendingFunction[] = [];
  private readonly globals: TypedIrProgramGlobal[] = [];
  private readonly prelude: PythonModule;
  private readonly initUnit: IrTerminalUnitRecord;

  constructor(private readonly fileName: string) {
    this.sourceId = createIrSourceId({
      kind: "entry",
      order: 0,
      sourceKey: fileName,
    });
    this.initUnit = this.unit("module-init", 0, MODULE_INIT, START);
    this.prelude = new PythonModule(parsePython(PRELUDE), this, true);
  }

  program(statements: readonly Statement[]): PythonProgram {
    const module = new PythonModule(statements, this, false);
    // The module's own code comes first: it gives the variables their types.
    const init = this.moduleInit(module, statements);
    for (const name of module.functionNames) module.function(name);
    const functions: IrFunction[] = [];
    // Translating one asks for the functions it calls.
    for (const pending of this.functions) functions.push(this.lowerFunction(pending));
    checkModuleCalls(module, init.calls);
    const units = [...this.functions.map(({ unit }) => unit), this.initUnit];
    return {
      inventory: {
        sources: [
          {
            id: this.sourceId,
            kind: "entry",
            order: 0,
            sourceKey: this.fileName,
            displayName: this.fileName,
            originalFileName: this.fileName,
          },
        ],
        classes: [],
        allUnits: units,
        terminalUnits: units,
      },
      ir: { functions: [...functions, init.function] },
      derivedUnits: [],
      startup: [this.startup()],
      callables: this.callables(),
      globals: this.globals,
      allocations: this.allocations,
    };
  }

  functionRef(
    module: PythonModule,
    { name, position }: FunctionDefinition,
    parameters: readonly ValueType[],
    returns: ResultType,
  ): IrFuncRef {
    // A name of the prelude cannot be one of the program's.
    const display = module.isPrelude ? `python.${name}` : name;
    const unit = this.unit("top-level-function", this.functions.length, display, position);
    const ref = irUnitFuncRef({ unitId: unit.id, name: display });
    const isPublic = !module.isPrelude && !name.startsWith("_");
    const exported = isPublic && [...parameters, returns].every((type) => type === "None" || isNumeric(type));
    this.functions.push({ module, name, unit, ref, exported });
    return ref;
  }

  variableRef(module: PythonModule, name: string, type: ValueType): IrGlobalRef {
    const globalRef = irModuleGlobalRef(this.sourceId, this.globals.length, module.isPrelude ? `python.${name}` : name);
    this.globals.push({
      binding: { globalRef, tdzGlobalRef: null, type: storageType(type) },
      identity: {
        sourceId: this.sourceId,
        storageOwnerUnitId: this.initUnit.id,
      },
    });
    return globalRef;
  }

  private moduleInit(
    module: PythonModule,
    statements: readonly Statement[],
  ): { function: IrFunction; calls: readonly ModuleCall[] } {
    const builder = new IrFunctionBuilder({ unitId: this.initUnit.id, name: MODULE_INIT }, [], false, this.allocations);
    builder.openBlock();
    const body = new PythonBody(builder, module, this.prelude);
    lowerStatements(body, statements, false);
    builder.terminate({ kind: "return", values: [] });
    return { function: builder.finish(), calls: body.moduleCalls };
  }

  private lowerFunction({ module, name, unit, exported }: PendingFunction): IrFunction {
    const owner = module.function(name)!;
    const { definition, parameters, returns } = owner;
    const results = returns === "None" ? [] : [irTypeOf(returns)];
    const identity = { unitId: unit.id, name: unit.displayName };
    const builder = new IrFunctionBuilder(identity, results, exported, this.allocations);
    const ids = definition.parameters.map((parameter, index) =>
      builder.addParam(parameter.name, irTypeOf(parameters[index]!)),
    );
    builder.openBlock();
    const body = new PythonBody(builder, module, this.prelude, owner);
    definition.parameters.forEach((parameter, index) =>
      body.assign(parameter.name, { type: parameters[index]!, id: ids[index]! }, parameter, true),
    );
    lowerStatements(body, definition.body, false);
    if (body.bound && returns !== "None")
      refuse(`${name}() can end without returning a value of type ${returns}`, definition);
    builder.terminate(body.bound ? { kind: "return", values: [] } : { kind: "unreachable" });
    return builder.finish();
  }

  /** The preparation wants an extent of each unit in the source; the order of the units stands for it. */
  private unit(
    kind: "top-level-function" | "module-init",
    ordinal: number,
    name: string,
    { line, column }: PythonPosition,
  ): IrTerminalUnitRecord {
    const { sourceId, fileName } = this;
    const id: IrUnitId = createIrUnitId({
      sourceId,
      lexicalOwnerId: null,
      kind,
      ordinal,
    });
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

  private startup(): IrModuleInitPlan {
    const { sourceId } = this;
    const extent = { start: 0, end: 1 };
    const bindings = this.globals.map(({ binding }, declarationOrdinal) => ({
      declarationOrdinal,
      names: [binding.globalRef.name],
      declarationKind: "var" as const,
      mutable: true,
      initialization: "undefined-at-instantiation" as const,
      globalBindingId: irModuleGlobalBindingId(sourceId, declarationOrdinal),
      tdzBindingId: null,
      ...extent,
    }));
    return {
      sourceId,
      unitId: this.initUnit.id,
      executable: true,
      bindings,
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
      exports: this.exported.map(({ name, unit }) => ({
        externalName: name,
        localName: name,
        targetBindingId: irUnitCallableBindingId(unit.id),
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

  private get exported(): readonly PendingFunction[] {
    return this.functions.filter(({ exported }) => exported);
  }

  private callables(): IrProgramCallableBindingRecord[] {
    const { sourceId } = this;
    const row = ({ unit }: PendingFunction, bindingOrdinal: number) => {
      const bindingId = irUnitCallableBindingId(unit.id);
      return {
        bindingId,
        sourceId,
        declarationOrdinal: unit.ordinal,
        bindingOrdinal,
        localName: unit.displayName,
        targetBindingId: bindingId,
        canonicalBindingId: bindingId,
        targetUnitId: unit.id,
      };
    };
    return [
      ...this.functions.map((entry, ordinal) => ({
        ...row(entry, ordinal),
        kind: "source" as const,
      })),
      ...this.exported.map((entry, ordinal) => ({
        ...row(entry, ordinal),
        kind: "export-alias" as const,
        bindingId: createIrBindingId({
          ownerId: sourceId,
          domain: "callable",
          role: "module-export-callable",
          ordinal,
        }),
      })),
    ];
  }
}

function checkModuleCalls(module: PythonModule, calls: readonly ModuleCall[]): void {
  for (const call of calls) {
    const unbound = module.unboundFor(call.name, call.bound);
    if (unbound !== undefined) refuse(`${call.name}() may run before '${unbound}' has a value`, call);
  }
}
