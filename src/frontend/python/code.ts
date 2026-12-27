// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The code of a Python module: places its functions and classes in a program and translates them. */
import { irModuleGlobalBindingId, irModuleGlobalRef } from "../../ir/abi-bindings.js";
import type { AllocSiteRegistry } from "../../ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../../ir/builder.js";
import { irUnitFuncRef } from "../../ir/core/callable-bindings.js";
import type { IrFunction, IrValueId } from "../../ir/core/nodes.js";
import { type IrType, irTypeIsBoolean } from "../../ir/core/types.js";
import type { IrFuncRef, IrGlobalRef } from "../../ir/core/value-references.js";
import type { IrModuleInitPlan } from "../../ir/program/startup.js";
import type { TypedIrProgramGlobal } from "../../ir/program/input-contracts.js";
import type { IrClassId, IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import { createIrClassId } from "../../shared/contracts/identity-values.js";
import { type Bound, PythonBody } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { type PythonPosition, refuse } from "./diagnostics.js";
import { none, present } from "./instances.js";
import { lowerAs } from "./lower-expression.js";
import { lowerStatements } from "./lower-statement.js";
import { type FunctionSignature, type ModuleStorage, type PythonFunction, PythonModule } from "./module.js";
import type { ObjectKnowledge } from "./objects/knowledge.js";
import type { ObjectLibrary } from "./objects/library.js";
import { ObjectRuntime, type ObjectStorage } from "./objects/runtime.js";
import { parsePython } from "./parser.js";
import { PRELUDE } from "./prelude.js";
import type { ImportedNames, Node, Statement } from "./syntax.js";
import { F64, irTypeOf, isNumeric, type ResultType, OBJECT, sharedStorage, type ValueType } from "./types.js";

type UnitName = Pick<IrFunction, "unitId" | "name">;

/** The program that the code becomes a part of. */
export interface CodeHome {
  readonly sourceId: IrSourceId;
  /** The unit that runs the module's own code. */
  readonly start: UnitName;
  /** The unit of the inventory that owns the module's variables. */
  readonly storageOwner: IrUnitId;
  readonly allocations: AllocSiteRegistry;
  /** The first ordinal that is free for a global of the source. */
  readonly firstGlobal: number;
  /** The host can call the functions of numbers. */
  readonly exportsFunctions: boolean;
  /** Absent for the program itself, `__main__`. */
  readonly moduleName?: string;
  readonly raise?: ModuleStorage["raise"];
  /** For values whose types are not known. */
  readonly objects?: { readonly library: ObjectLibrary; readonly knowledge: ObjectKnowledge };
  /** What the code can import from files in other languages. */
  readonly foreign?: ForeignCode;
  /** The unit of the function `ordinal`. */
  unitId(ordinal: number): IrUnitId;
}

export interface ForeignCode {
  /** What the foreign functions need before the first call. */
  begin?(builder: IrFunctionBuilder): void;
  readonly definitionsOf: ModuleStorage["definitionsOf"];
  /** The function `id` for a definition that is `foreign`, called like one in Python. */
  lower(signature: FunctionSignature, id: UnitName): IrFunction;
}

export interface PlacedFunction {
  readonly ordinal: number;
  readonly unitId: IrUnitId;
  readonly name: string;
  readonly position: PythonPosition;
  readonly ref: IrFuncRef;
  /** The host calls it: a public function of numbers. */
  readonly exported: boolean;
  /** Its code needs all fields of a class, which are known once the other functions are translated. */
  readonly needsLayout: boolean;
  /** Undefined once it has begun: a function can need the fields of a class that its own code gives their types. */
  begin: (() => IrFunction) | undefined;
  code?: IrFunction;
}

export class PythonCode implements ModuleStorage {
  readonly functions: PlacedFunction[] = [];
  readonly globals: TypedIrProgramGlobal[] = [];
  readonly objects: ObjectRuntime | undefined;
  readonly prelude: PythonModule;
  readonly module: PythonModule;
  private objectStart: PlacedFunction | undefined;
  private readonly byRef = new Map<IrFuncRef, PlacedFunction>();
  private readonly constructors = new Map<InstanceType, PlacedFunction>();
  private classCount = 0;
  /** Once the module's own code has run. */
  private bound: Bound = new Set();
  /** The code that belongs to no function. */
  private readonly moduleBodies: PythonBody[] = [];

  constructor(
    private readonly statements: readonly Statement[],
    private readonly home: CodeHome,
  ) {
    const { objects } = home;
    this.objects = objects && new ObjectRuntime(objects.library, objects.knowledge, this);
    this.prelude = new PythonModule(objects?.knowledge.prelude ?? parsePython(PRELUDE), this, true);
    this.module = new PythonModule(statements, this, false);
  }

  get raise(): ModuleStorage["raise"] {
    return this.home.raise;
  }

  get moduleName(): string {
    return this.home.moduleName ?? "__main__";
  }

  /** Translate the module, and answer the function that runs its own code. */
  translate(): IrFunction {
    const { module } = this;
    // The module's own code comes first: it gives the variables their types.
    const start = this.start();
    module.requireAll();
    this.finish();
    if (this.objectStart) {
      translate(this.objectStart);
      this.finish();
    }
    return start;
  }

  /** Translate the functions that are placed and not translated yet, with those they call, and check every call. */
  finish(): void {
    // Translating one asks for the functions it calls.
    for (const needsLayout of [false, true])
      for (const placed of this.functions)
        if (placed.needsLayout === needsLayout && placed !== this.objectStart) translate(placed);
    for (const body of this.moduleBodies) checkModuleCalls(body);
  }

  definitionsOf(statement: ImportedNames): ReturnType<ModuleStorage["definitionsOf"]> {
    const { foreign } = this.home;
    return foreign?.definitionsOf(statement) ?? refuse(`the module '${statement.module}' is not supported`, statement);
  }

  functionRef(signature: FunctionSignature): IrFuncRef {
    const { module, name, definition, parameters, returns, element } = signature;
    const { foreign } = this.home;
    if (definition.foreign)
      return this.place(name, definition, { exported: false, needsLayout: false }, (id) =>
        foreign!.lower(signature, id),
      ).ref;
    // A name of the prelude cannot be one of the program's.
    const display = module.isPrelude ? `python.${name}${element ? `[${element}]` : ""}` : name;
    const isPublic = !module.isPrelude && name === definition.name && !name.startsWith("_");
    const exported =
      this.home.exportsFunctions &&
      isPublic &&
      [...parameters, returns].every((type) => type === "None" || isNumeric(type));
    const body = (id: UnitName): IrFunction => this.lowerFunction(signature, id, exported);
    return this.place(display, definition, { exported, needsLayout: false }, body).ref;
  }

  constructorRef(type: InstanceType): IrFuncRef {
    if (type.isForeign) return type.method("__init__")!.ref;
    let placed = this.constructors.get(type);
    if (!placed) {
      const body = (id: UnitName): IrFunction => this.lowerConstructor(type, id);
      placed = this.place(`${type}`, type.definition, { exported: false, needsLayout: true }, body);
      this.constructors.set(type, placed);
    }
    return placed.ref;
  }

  isBoundAfterStart(name: string): boolean {
    return this.bound?.has(name) ?? false;
  }

  /** Let every instance have an object that stands for it in JavaScript. Asked for before the translation. */
  exposeInstances(): void {
    for (const name of this.module.defined) this.module.class(name)?.addHolder();
  }

  /** Code that runs after the module's own and is no Python, to use what the module defines. */
  bodyAfterStart(builder: IrFunctionBuilder): PythonBody {
    const body = this.moduleBody(builder);
    body.bound = this.bound;
    return body;
  }

  private moduleBody(builder: IrFunctionBuilder): PythonBody {
    const body = new PythonBody(builder, this.module, this.prelude);
    this.moduleBodies.push(body);
    return body;
  }

  classId(): IrClassId {
    const { sourceId } = this.home;
    const ordinal = this.classCount++;
    return createIrClassId({ sourceId, lexicalOwnerId: null, declarationKind: "declaration", ordinal });
  }

  lower({ ref }: PythonFunction): void {
    translate(this.byRef.get(ref)!);
  }

  variableRef(module: PythonModule, name: string, type: ValueType): IrGlobalRef {
    const { sourceId, storageOwner, firstGlobal } = this.home;
    const ordinal = firstGlobal + this.globals.length;
    const globalRef = irModuleGlobalRef(sourceId, ordinal, module.isPrelude ? `python.${name}` : name);
    this.globals.push({
      binding: { globalRef, tdzGlobalRef: null, type: sharedStorage(type) },
      identity: { sourceId, storageOwnerUnitId: storageOwner },
    });
    return globalRef;
  }

  objectVariable(name: string): IrGlobalRef {
    return this.variableRef(this.prelude, name, OBJECT);
  }

  libraryFunction: ObjectStorage["libraryFunction"] = (name, parameters, result, write) =>
    this.place(name, NO_PLACE, { exported: false, needsLayout: false }, (id) => {
      // As if it were exported: its callers are not looked at either, so it keeps its parameters and its result.
      const builder = new IrFunctionBuilder(id, result ? [result] : [], true, this.home.allocations);
      parameters.forEach((type, index) => builder.addParam(`arg${index}`, type));
      builder.openBlock();
      builder.terminate({ kind: "return", values: [...write(builder)] });
      return builder.finish();
    }).ref;

  private place(
    name: string,
    { position }: Node,
    traits: Pick<PlacedFunction, "exported" | "needsLayout">,
    body: (id: UnitName) => IrFunction,
  ): PlacedFunction {
    const ordinal = this.functions.length;
    const id = { unitId: this.home.unitId(ordinal), name };
    const ref = irUnitFuncRef(id);
    const placed: PlacedFunction = { ordinal, ...id, position, ref, ...traits, begin: () => body(id) };
    this.functions.push(placed);
    this.byRef.set(ref, placed);
    return placed;
  }

  private start(): IrFunction {
    const { home, statements } = this;
    const builder = new IrFunctionBuilder(home.start, [], false, home.allocations);
    builder.openBlock();
    home.foreign?.begin?.(builder);
    const body = this.moduleBody(builder);
    if (home.objects?.knowledge.isUsed) {
      this.objectStart = this.startOfObjects();
      builder.emitCall(this.objectStart.ref, [], null);
      body.ownership.begin();
    }
    lowerStatements(body, statements, false);
    this.bound = body.bound;
    builder.terminate({ kind: "return", values: [] });
    return builder.finish();
  }

  /** The function that starts CPython's objects. It makes the constants of the program, so its code comes last. */
  private startOfObjects(): PlacedFunction {
    const name = "python.start of objects";
    return this.place(name, NO_PLACE, { exported: false, needsLayout: false }, (id) => {
      const builder = this.functionBuilder(id, "None", false);
      builder.openBlock();
      const body = new PythonBody(builder, this.prelude, this.prelude);
      this.objects!.start(body);
      this.objects!.makeConstants(body);
      builder.terminate({ kind: "return", values: [] });
      return builder.finish();
    });
  }

  private lowerFunction({ module, name, element }: FunctionSignature, id: UnitName, exported: boolean): IrFunction {
    const owner = module.function(name, element)!;
    const { definition, parameters, returns } = owner;
    const builder = this.functionBuilder(id, returns, exported);
    const ids = definition.parameters.map((parameter, index) =>
      builder.addParam(parameter.name, irTypeOf(parameters[index]!)),
    );
    builder.openBlock();
    const body = new PythonBody(builder, module, this.prelude, owner);
    body.ownership.begin();
    definition.parameters.forEach((parameter, index) => {
      const id = ids[index]!;
      // A method is only called on an instance.
      const self = index === 0 && owner.receiver && present(body, { type: owner.receiver, id });
      if (parameter.annotation) body.declare(parameter.name);
      body.assign(parameter.name, self || { type: parameters[index]!, id }, parameter, true);
    });
    checkDefaults(body, owner);
    lowerStatements(body, definition.body, false);
    body.initialization?.share(body.bound, definition);
    body.initialization?.check();
    if (!body.bound) builder.terminate({ kind: "unreachable" });
    else if (returns === "None") {
      body.ownership.releaseAll();
      builder.terminate({ kind: "return", values: [] });
    } else if (returns === OBJECT)
      body.returnValue(this.objects!.none(body), (id) => builder.terminate({ kind: "return", values: [id] }));
    else if (isInstance(returns)) builder.terminate({ kind: "return", values: [none(body, returns).id] });
    else refuse(`${name}() can end without returning a value of type ${returns}`, definition);
    return builder.finish();
  }

  /** The struct with empty fields, each of which `__init__` assigns. */
  private lowerConstructor(type: InstanceType, id: UnitName): IrFunction {
    const builder = this.functionBuilder(id, type, false);
    const initializer = type.method("__init__");
    const parameters = initializer?.parameters.slice(1) ?? [];
    const args = parameters.map((parameter, index) => builder.addParam(`arg${index}`, irTypeOf(parameter)));
    builder.openBlock();
    const { shape } = type.present;
    if (!initializer && [...type.fieldNames].length)
      refuse(`${type} has fields but no __init__ that assigns them`, type.definition);
    const made = builder.emitClassNew(
      shape,
      shape.fields.map((field) => emptyContent(builder, field.type)),
    );
    if (initializer) builder.emitCall(initializer.ref, [made, ...args], null);
    builder.terminate({ kind: "return", values: [made] });
    return builder.finish();
  }

  private functionBuilder(id: UnitName, returns: ResultType, exported: boolean): IrFunctionBuilder {
    const results = returns === "None" ? [] : [irTypeOf(returns)];
    return new IrFunctionBuilder(id, results, exported, this.home.allocations);
  }
}

/** The startup row of each global, the first of which has the ordinal `first`. */
export function globalBindings(
  sourceId: IrSourceId,
  globals: readonly TypedIrProgramGlobal[],
  first = 0,
): IrModuleInitPlan["bindings"] {
  return globals.map(({ binding }, index) => ({
    declarationOrdinal: first + index,
    names: [binding.globalRef.name],
    declarationKind: "var",
    mutable: true,
    initialization: "undefined-at-instantiation",
    globalBindingId: irModuleGlobalBindingId(sourceId, first + index),
    tdzBindingId: null,
    start: 0,
    end: 1,
  }));
}

/** Python takes any default; here it has the type of its parameter, also where no call uses it. */
function checkDefaults(body: PythonBody, { definition, parameters }: FunctionSignature): void {
  body.builder.collectBodyInstrs(() =>
    definition.parameters.forEach(({ name, standard }, index) => {
      if (standard)
        body.ownership.within(() => lowerAs(body, standard, parameters[index]!, `the default of '${name}'`));
    }),
  );
}

function checkModuleCalls({ module, moduleCalls }: PythonBody): void {
  for (const call of moduleCalls) {
    const unbound = module.unboundFor(call.name, call.bound);
    if (unbound !== undefined) refuse(`${call.name}() may run before '${unbound}' has a value`, call);
  }
}

function translate(placed: PlacedFunction): void {
  const { begin } = placed;
  placed.begin = undefined;
  if (begin) placed.code = begin();
}

/** The place of what no message names. */
const NO_PLACE: Node = { position: { line: 1, column: 1 } };

const emptyContent = (builder: IrFunctionBuilder, type: IrType): IrValueId => {
  if (type === F64) return builder.emitConst({ kind: "f64", value: 0 }, type);
  return builder.emitConst(irTypeIsBoolean(type) ? { kind: "bool", value: false } : { kind: "null", ty: type }, type);
};
