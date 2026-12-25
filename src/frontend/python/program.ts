// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Python program as the typed IR program that the shared preparation, optimizer and backends take. */
import { irModuleGlobalBindingId, irModuleGlobalRef } from "../../ir/abi-bindings.js";
import { AllocSiteRegistry } from "../../ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../../ir/builder.js";
import { irUnitCallableBindingId, irUnitFuncRef } from "../../ir/core/callable-bindings.js";
import type { IrFunction, IrValueId } from "../../ir/core/nodes.js";
import { type IrType, irTypeIsBoolean } from "../../ir/core/types.js";
import type { IrFuncRef, IrGlobalRef } from "../../ir/core/value-references.js";
import type { IrProgramCallableBindingRecord } from "../../ir/program/callable-bindings.js";
import type { TypedIrProgramGlobal, TypedIrProgramInput } from "../../ir/program/input-contracts.js";
import type { IrModuleInitPlan } from "../../ir/program/startup.js";
import type { IrClassId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrTerminalUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import {
  createIrBindingId,
  createIrClassId,
  createIrSourceId,
  createIrUnitId,
} from "../../shared/contracts/identity-values.js";
import { type ModuleCall, PythonBody } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { type PythonPosition, refuse } from "./diagnostics.js";
import { isInstanceValue, none, present } from "./instances.js";
import { lowerStatements } from "./lower-statement.js";
import { type FunctionSignature, type ModuleStorage, type PythonFunction, PythonModule } from "./module.js";
import { parsePython } from "./parser.js";
import { PRELUDE } from "./prelude.js";
import type { Node, Statement } from "./syntax.js";
import { F64, irTypeOf, isNumeric, type ResultType, sharedStorage, type ValueType } from "./types.js";

export type PythonProgram = Omit<TypedIrProgramInput, "allocations"> & {
  readonly allocations: AllocSiteRegistry;
};

const START: PythonPosition = { line: 1, column: 1 };
const MODULE_INIT = "<module-init>";

export function pythonProgram(source: string, fileName: string): PythonProgram {
  return new ProgramBuilder(fileName).program(parsePython(source));
}

interface PlacedFunction {
  readonly unit: IrTerminalUnitRecord;
  readonly ref: IrFuncRef;
  /** The host calls it: a public function of numbers. */
  readonly exported: boolean;
  /** Its code needs all fields of a class, which are known once the other functions are translated. */
  readonly needsLayout: boolean;
  /** Undefined once it has begun: a function can need the fields of a class that its own code gives their types. */
  begin: (() => IrFunction) | undefined;
  code?: IrFunction;
}

class ProgramBuilder implements ModuleStorage {
  private readonly sourceId;
  private readonly allocations = new AllocSiteRegistry();
  private readonly functions: PlacedFunction[] = [];
  private readonly byRef = new Map<IrFuncRef, PlacedFunction>();
  private readonly constructors = new Map<InstanceType, PlacedFunction>();
  private classCount = 0;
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
    module.requireAll();
    // Translating one asks for the functions it calls.
    for (const needsLayout of [false, true])
      for (const placed of this.functions) if (placed.needsLayout === needsLayout) translate(placed);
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
      ir: { functions: [...this.functions.map(({ code }) => code!), init.function] },
      derivedUnits: [],
      startup: [this.startup()],
      callables: this.callables(),
      globals: this.globals,
      allocations: this.allocations,
    };
  }

  functionRef(signature: FunctionSignature): IrFuncRef {
    const { module, name, definition, parameters, returns, element } = signature;
    // A name of the prelude cannot be one of the program's.
    const display = module.isPrelude ? `python.${name}${element ? `[${element}]` : ""}` : name;
    const isPublic = !module.isPrelude && name === definition.name && !name.startsWith("_");
    const exported = isPublic && [...parameters, returns].every((type) => type === "None" || isNumeric(type));
    const body = (unit: IrTerminalUnitRecord): IrFunction => this.lowerFunction(signature, unit, exported);
    return this.place(display, definition, { exported, needsLayout: false }, body).ref;
  }

  constructorRef(type: InstanceType): IrFuncRef {
    let placed = this.constructors.get(type);
    if (!placed) {
      const body = (unit: IrTerminalUnitRecord): IrFunction => this.lowerConstructor(type, unit);
      placed = this.place(`${type}`, type.definition, { exported: false, needsLayout: true }, body);
      this.constructors.set(type, placed);
    }
    return placed.ref;
  }

  classId(): IrClassId {
    const { sourceId } = this;
    return createIrClassId({
      sourceId,
      lexicalOwnerId: null,
      declarationKind: "declaration",
      ordinal: this.classCount++,
    });
  }

  lower({ ref }: PythonFunction): void {
    translate(this.byRef.get(ref)!);
  }

  private place(
    name: string,
    { position }: Node,
    traits: Pick<PlacedFunction, "exported" | "needsLayout">,
    body: (unit: IrTerminalUnitRecord) => IrFunction,
  ): PlacedFunction {
    const unit = this.unit("top-level-function", this.functions.length, name, position);
    const ref = irUnitFuncRef({ unitId: unit.id, name });
    const placed: PlacedFunction = { unit, ref, ...traits, begin: () => body(unit) };
    this.functions.push(placed);
    this.byRef.set(ref, placed);
    return placed;
  }

  variableRef(module: PythonModule, name: string, type: ValueType): IrGlobalRef {
    const globalRef = irModuleGlobalRef(this.sourceId, this.globals.length, module.isPrelude ? `python.${name}` : name);
    this.globals.push({
      binding: { globalRef, tdzGlobalRef: null, type: sharedStorage(type) },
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

  private lowerFunction(
    { module, name, element }: FunctionSignature,
    unit: IrTerminalUnitRecord,
    exported: boolean,
  ): IrFunction {
    const owner = module.function(name, element)!;
    const { definition, parameters, returns } = owner;
    const builder = this.functionBuilder(unit, returns, exported);
    const ids = definition.parameters.map((parameter, index) =>
      builder.addParam(parameter.name, irTypeOf(parameters[index]!)),
    );
    builder.openBlock();
    const body = new PythonBody(builder, module, this.prelude, owner);
    definition.parameters.forEach((parameter, index) => {
      const value = { type: parameters[index]!, id: ids[index]! };
      // A method is only called on an instance.
      const isSelf = index === 0 && name !== definition.name && isInstanceValue(value);
      body.assign(parameter.name, isSelf ? present(body, value) : value, parameter, true);
    });
    lowerStatements(body, definition.body, false);
    body.shareInstance(definition);
    body.checkInitialization();
    if (!body.bound) builder.terminate({ kind: "unreachable" });
    else if (returns === "None") builder.terminate({ kind: "return", values: [] });
    else if (isInstance(returns)) builder.terminate({ kind: "return", values: [none(body, returns).id] });
    else refuse(`${name}() can end without returning a value of type ${returns}`, definition);
    return builder.finish();
  }

  /** The struct with empty fields, each of which `__init__` assigns. */
  private lowerConstructor(type: InstanceType, unit: IrTerminalUnitRecord): IrFunction {
    const builder = this.functionBuilder(unit, type, false);
    const initializer = type.method("__init__");
    const parameters = initializer?.parameters.slice(1) ?? [];
    const args = parameters.map((parameter, index) => builder.addParam(`arg${index}`, irTypeOf(parameter)));
    builder.openBlock();
    const { shape } = type.present;
    if (!initializer && shape.fields.length)
      refuse(`${type} has fields but no __init__ that assigns them`, type.definition);
    const made = builder.emitClassNew(
      shape,
      shape.fields.map((field) => emptyContent(builder, field.type)),
    );
    if (initializer) builder.emitCall(initializer.ref, [made, ...args], null);
    builder.terminate({ kind: "return", values: [made] });
    return builder.finish();
  }

  private functionBuilder(unit: IrTerminalUnitRecord, returns: ResultType, exported: boolean): IrFunctionBuilder {
    const results = returns === "None" ? [] : [irTypeOf(returns)];
    return new IrFunctionBuilder({ unitId: unit.id, name: unit.displayName }, results, exported, this.allocations);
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
      exports: this.exported.map(({ unit }) => ({
        externalName: unit.displayName,
        localName: unit.displayName,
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

  private get exported(): readonly PlacedFunction[] {
    return this.functions.filter(({ exported }) => exported);
  }

  private callables(): IrProgramCallableBindingRecord[] {
    const { sourceId } = this;
    const row = ({ unit }: PlacedFunction, bindingOrdinal: number) => {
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

function translate(placed: PlacedFunction): void {
  const { begin } = placed;
  placed.begin = undefined;
  if (begin) placed.code = begin();
}

const emptyContent = (builder: IrFunctionBuilder, type: IrType): IrValueId => {
  if (type === F64) return builder.emitConst({ kind: "f64", value: 0 }, type);
  return builder.emitConst(irTypeIsBoolean(type) ? { kind: "bool", value: false } : { kind: "null", ty: type }, type);
};
