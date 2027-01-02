// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The code of a Python module: places its functions and classes in a program and translates them. */
import { irModuleGlobalBindingId, irModuleGlobalRef } from "@loopdive/js2-core/ir/abi-bindings.js";
import type { AllocSiteRegistry } from "@loopdive/js2-core/ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import { irUnitFuncRef } from "@loopdive/js2-core/ir/core/callable-bindings.js";
import type { IrFunction, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { type IrClassFieldDescriptor, type IrType, irTypeIsBoolean } from "@loopdive/js2-core/ir/core/types.js";
import type { IrFuncRef, IrGlobalRef } from "@loopdive/js2-core/ir/core/value-references.js";
import type { IrModuleInitPlan } from "@loopdive/js2-core/ir/program/startup.js";
import type { TypedIrProgramGlobal } from "@loopdive/js2-core/ir/program/input-contracts.js";
import type { IrClassId, IrSourceId, IrUnitId } from "@loopdive/js2-core/shared/contracts/ir-identity.js";
import { createIrClassId } from "@loopdive/js2-core/shared/contracts/identity-values.js";
import { PythonBody } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { PythonCompileError, type PythonPosition, refuse } from "./diagnostics.js";
import { Suspension } from "./generators.js";
import { Inference } from "./inference.js";
import { none, present } from "./instances.js";
import { fieldsOf, IteratorType } from "./iterators.js";
import { Known } from "./known.js";
import { withCaches } from "./cached-functions.js";
import { withEnums } from "./enums.js";
import { withoutMatches } from "./matches.js";
import { withMemberKinds } from "./member-kinds.js";
import { derived } from "./derived.js";
import { libraryCode } from "./library.js";
import { LOWERING, lowerAs } from "./lower-expression.js";
import { lowerStatements } from "./lower-statement.js";
import { Exceptions } from "./exceptions.js";
import { hasTry, raisesStop } from "./names.js";
import {
  type BodyOwner,
  type FunctionSignature,
  type ModuleStorage,
  type PythonFunction,
  PythonModule,
} from "./module.js";
import { isOptional, nothing, type OptionalType, OptionalTypes } from "./optionals.js";
import { UnionTypes } from "./unions.js";
import { DequeTypes } from "./deques.js";
import { DictTypes } from "./dictionaries.js";
import { SetTypes } from "./sets.js";
import { type ObjectKnowledge, TRANSLATE_AGAIN } from "./objects/knowledge.js";
import type { ObjectLibrary } from "./objects/library.js";
import { ObjectRuntime, type ObjectStorage } from "./objects/runtime.js";
import { parsePython } from "./parser.js";
import { PRELUDE } from "./prelude.js";
import { reporting } from "./exception-values.js";
import type { ImportedNames, Node, Statement } from "./syntax.js";
import { structOf, type StructTypes } from "./structs.js";
import { TupleTypes } from "./tuples.js";
import {
  F64,
  I32,
  irTypeOf,
  isNumeric,
  listOf,
  OBJECT,
  ownStorage,
  type ResultType,
  sharedStorage,
  type ValueType,
} from "./types.js";
import { UNFINISHED } from "./versions.js";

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
  /** Whether the host can call the function `name` if it takes and returns numbers only. */
  exports?(name: string): boolean;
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
  /** The function for a definition that is `foreign`, called like one in Python. `begin` gives the builder for one with this result. */
  lower(signature: FunctionSignature, begin: (returns: ResultType) => IrFunctionBuilder): IrFunction;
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
  readonly canHandle: boolean;
  private objectStart: PlacedFunction | undefined;
  private readonly byRef = new Map<IrFuncRef, PlacedFunction>();
  private readonly constructors = new Map<InstanceType, PlacedFunction>();
  private readonly libraries = new Map<string, PythonModule>();
  readonly tuples = new TupleTypes(() => this.classId());
  readonly dicts = new DictTypes((elements) => this.tuples.of(elements));
  readonly sets = new SetTypes((elements) => this.tuples.of(elements));
  readonly deques = new DequeTypes((elements) => this.tuples.of(elements));
  readonly exceptions: Exceptions;
  readonly unions = new UnionTypes(() => this.classId());
  readonly optionals = new OptionalTypes((element) => this.tuples.of([element]));
  private anyType: OptionalType | undefined;
  private classCount = 0;
  private readonly statements: readonly Statement[];
  /** The names that surely have a value once the module's own code has run. */
  private bound = Known.NOTHING;
  /** The code that belongs to no function. */
  private readonly moduleBodies: PythonBody[] = [];

  constructor(
    written: readonly Statement[],
    private readonly home: CodeHome,
  ) {
    const statements = derived(written, (each) => withCaches(withEnums(withoutMatches(withMemberKinds(each)))));
    this.statements = statements;
    // What another language throws is no object of ours.
    const callsOut = home.raise && home.foreign;
    this.canHandle = !callsOut && (hasTry(statements) || raisesStop(statements));
    const { objects } = home;
    // CPython can raise each of them.
    this.exceptions = new Exceptions(objects?.knowledge.isUsed ?? false);
    this.objects = objects && new ObjectRuntime(objects.library, objects.knowledge, this);
    this.prelude = new PythonModule(objects?.knowledge.prelude ?? parsePython(PRELUDE), this, "prelude", "python");
    this.module = new PythonModule(this.statements, this, "program", "__main__");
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
      if (!this.objects!.isUsed && this.home.objects!.knowledge.drop()) throw TRANSLATE_AGAIN;
      this.begin(this.objectStart);
      this.finish();
    }
    return start;
  }

  /** Translate the functions that are placed and not translated yet, with those they call, and check every call. */
  finish(): void {
    // Translating one asks for the functions it calls.
    for (const needsLayout of [false, true])
      for (const placed of this.functions)
        if (placed.needsLayout === needsLayout && placed !== this.objectStart) this.begin(placed);
    for (const body of this.moduleBodies) checkModuleCalls(body);
  }

  definitionsOf(statement: ImportedNames): ReturnType<ModuleStorage["definitionsOf"]> {
    const { foreign } = this.home;
    return foreign?.definitionsOf(statement) ?? refuse(`the module '${statement.module}' is not supported`, statement);
  }

  library(name: string): PythonModule | undefined {
    const known = this.libraries.get(name);
    if (known) return known;
    const statements = libraryCode(name);
    if (!statements) return undefined;
    const module = new PythonModule(statements, this, "library", name);
    this.libraries.set(name, module);
    return module;
  }

  iteratorType(module: PythonModule, name: string, element?: ValueType): IteratorType {
    return new IteratorType(`${module.name}.${name}`, this.classId(), element);
  }

  resultOf(owner: BodyOwner): ResultType {
    // Only the types of what this code returns matter, so it is no part of the program.
    const builder = new IrFunctionBuilder(this.home.start, []);
    if (owner.definition.isGenerator) {
      const type = this.iteratorType(owner.module, owner.name);
      this.lowerGenerator(builder, owner, type);
      if (!type.element) refuse("no code of it gets to a 'yield'", owner.definition);
      return type;
    }
    const body = this.openBody(builder, owner);
    if (!owner.definition.returns)
      body.inferred = new Inference(this.optionals, owner.module, owner.versionOf !== undefined);
    try {
      lowerStatements(body, owner.definition.body, false);
    } catch (thrown) {
      if (thrown !== UNFINISHED || !body.inferred) throw thrown;
      body.inferred.isPartial = true;
      return body.inferred.type;
    }
    if (body.bound) body.inferred?.addNothing("None", owner.definition);
    return body.inferred?.type ?? owner.returns;
  }

  functionRef(owner: BodyOwner): IrFuncRef {
    const { module, name, definition, parameters, returns, element } = owner;
    const { foreign } = this.home;
    if (definition.isGenerator) return this.generatorRef(owner, returns as IteratorType);
    if (definition.foreign)
      return this.place(name, definition, { exported: false, needsLayout: false }, (id) =>
        foreign!.lower(owner, (result) => this.functionBuilder(id, result, false)),
      ).ref;
    // A name of the prelude cannot be one of the program's.
    const isProgram = module.origin === "program";
    const display = isProgram ? name : `${module.name}.${name}${element ? `[${element}]` : ""}`;
    const isExported =
      isProgram &&
      name === definition.name &&
      this.home.exports?.(name) === true &&
      [...parameters, returns].every((type) => type === "None" || isNumeric(type));
    return isExported && this.canHandle ? this.reportingRef(owner) : this.placeFunction(display, owner, isExported);
  }

  private placeFunction(display: string, owner: BodyOwner, exported: boolean): IrFuncRef {
    const traits = { exported, needsLayout: false };
    return this.place(display, owner.definition, traits, (id) =>
      owner.versionOf ? this.lowerVersion(owner, id) : this.lowerFunction(owner, id, exported),
    ).ref;
  }

  /** The function that makes the iterator, beside the one with the code. */
  private generatorRef(owner: BodyOwner, type: IteratorType): IrFuncRef {
    const { definition } = owner;
    type.advance = this.place(`${type.key}.next`, definition, { exported: false, needsLayout: false }, (id) => {
      const builder = this.functionBuilder(id, "bool", false);
      this.lowerGenerator(builder, owner, type);
      builder.terminate({ kind: "unreachable" });
      return builder.finish();
    }).ref;
    return this.place(type.key, definition, { exported: false, needsLayout: true }, (id) => {
      const builder = this.functionBuilder(id, type, false);
      const names = definition.parameters.map(({ name }) => name);
      const args = names.map((name, index) => builder.addParam(name, irTypeOf(owner.parameters[index]!)));
      builder.openBlock();
      const body = this.newBody(builder, owner.module, owner);
      const made = newStruct(builder, type, ({ name }) => {
        const index = names.indexOf(name);
        const value = owner.parameters[index];
        return value && body.intoStorage({ type: value, id: args[index]! }, ownStorage(value));
      });
      builder.terminate({ kind: "return", values: [made] });
      return builder.finish();
    }).ref;
  }

  /** The code of a generator, up to its next `yield`. */
  private lowerGenerator(builder: IrFunctionBuilder, owner: BodyOwner, type: IteratorType): void {
    const iterator = builder.addParam("iterator", type.irType);
    builder.openBlock();
    const value = { type, id: structOf(builder, iterator, type) };
    const { definition, parameters } = owner;
    parameters.forEach((parameter, index) => type.hold(definition.parameters[index]!.name, parameter));
    const probe = this.newBody(builder, owner.module, owner);
    const fields = fieldsOf(probe, value);
    const body = this.bodyWith(builder, owner, (index) => {
      return fields.read(definition.parameters[index]!.name, parameters[index]!).id;
    });
    body.suspension = new Suspension(body, value, definition.body);
    body.suspension.run(() => lowerStatements(body, definition.body, true));
  }

  /** The function `owner` for Python, beside the one that the host calls and that reports what leaves it. */
  private reportingRef(owner: BodyOwner): IrFuncRef {
    const { name, definition } = owner;
    const ref = this.placeFunction(`python.${name}`, owner, false);
    this.place(name, definition, { exported: true, needsLayout: false }, (id) => this.lowerExport(owner, ref, id));
    return ref;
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

  /** Run the code that `lower` emits for a caller outside of Python, who gets an exception in his own terms. */
  atBorder(body: PythonBody, lower: () => void): void {
    if (this.canHandle) reporting(body, { position: { line: 1, column: 1 } }, lower);
    else lower();
  }

  private newBody(builder: IrFunctionBuilder, module: PythonModule, owner?: BodyOwner): PythonBody {
    return new PythonBody(LOWERING, builder, module, this.prelude, owner);
  }

  private moduleBody(builder: IrFunctionBuilder): PythonBody {
    const body = this.newBody(builder, this.module);
    this.moduleBodies.push(body);
    return body;
  }

  get any(): OptionalType {
    this.anyType ??= this.optionals.of(
      this.unions.recursive("Any", (union) => {
        const any = this.optionals.of(union);
        const nowhere = { position: { line: 0, column: 0 } };
        return ["bool", "int", "float", "str", listOf(any), this.dicts.of("dict", "str", any, nowhere)];
      }),
    );
    return this.anyType;
  }

  classId(): IrClassId {
    const { sourceId } = this.home;
    const ordinal = this.classCount++;
    return createIrClassId({ sourceId, lexicalOwnerId: null, declarationKind: "declaration", ordinal });
  }

  lower({ ref }: PythonFunction): void {
    this.begin(this.byRef.get(ref)!);
  }

  /** Translate `placed`, if that has not begun yet. */
  private begin(placed: PlacedFunction): void {
    const { begin } = placed;
    placed.begin = undefined;
    if (begin) placed.code = this.objects ? this.objects.knowledge.settleFunction(begin) : begin();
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

  objectVariable(name: string, type: ValueType): IrGlobalRef {
    return this.variableRef(this.prelude, name, type);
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
    const run = (): void => lowerStatements(body, statements, false);
    // Else the entry that calls this function does.
    if (this.raise) run();
    else this.atBorder(body, run);
    this.bound = body.bound ?? this.bound;
    builder.terminate({ kind: "return", values: [] });
    return builder.finish();
  }

  /** The function that starts CPython's objects. It makes the constants of the program, so its code comes last. */
  private startOfObjects(): PlacedFunction {
    const name = "python.start of objects";
    return this.place(name, NO_PLACE, { exported: false, needsLayout: false }, (id) => {
      const builder = this.functionBuilder(id, "None", false);
      builder.openBlock();
      const body = this.newBody(builder, this.prelude);
      this.objects!.start(body);
      this.objects!.makeConstants(body);
      builder.terminate({ kind: "return", values: [] });
      return builder.finish();
    });
  }

  /** The body of `owner` with its parameters. */
  private openBody(builder: IrFunctionBuilder, owner: BodyOwner): PythonBody {
    const ids = owner.definition.parameters.map((parameter, index) =>
      builder.addParam(parameter.name, irTypeOf(owner.parameters[index]!)),
    );
    builder.openBlock();
    return this.bodyWith(builder, owner, (index) => ids[index]!);
  }

  /** The body of `owner`, whose parameters have the values that `read` emits. */
  private bodyWith(builder: IrFunctionBuilder, owner: BodyOwner, read: (index: number) => IrValueId): PythonBody {
    const { module, definition, parameters } = owner;
    const body = this.newBody(builder, module, owner);
    if (body.runtime) body.ownership.begin();
    definition.parameters.forEach((parameter, index) => {
      if (parameter.annotation) body.declareType(parameter.name);
      const id = read(index);
      // A method is only called on an instance.
      const self = index === 0 && owner.receiver && present(body, { type: owner.receiver, id });
      const place = body.initialization && !parameter.annotation ? parameter : undefined;
      body.assign(parameter.name, self || { type: parameters[index]!, id, place }, parameter, true);
    });
    return body;
  }

  private lowerVersion(owner: BodyOwner, id: UnitName): IrFunction {
    try {
      return this.lowerFunction(owner, id, false);
    } catch (thrown) {
      if (!(thrown instanceof PythonCompileError)) throw thrown;
      return this.objects!.knowledge.refuseVersion(owner.name);
    }
  }

  private lowerFunction(owner: BodyOwner, id: UnitName, exported: boolean): IrFunction {
    const { name, definition, returns } = owner;
    const builder = this.functionBuilder(id, returns, exported);
    const body = this.openBody(builder, owner);
    if (!owner.versionOf) checkDefaults(body, owner);
    lowerStatements(body, definition.body, false);
    body.initialization?.share(body.bound, definition);
    body.initialization?.check();
    if (!body.bound) builder.terminate({ kind: "unreachable" });
    else if (returns === "None") {
      if (body.runtime) body.ownership.releaseAll();
      builder.terminate({ kind: "return", values: [] });
    } else if (returns === OBJECT)
      body.returnValue(this.objects!.none(body), (id) => builder.terminate({ kind: "return", values: [id] }));
    else if (isInstance(returns)) builder.terminate({ kind: "return", values: [none(body, returns).id] });
    else if (isOptional(returns) && returns.nothing === "None" && !definition.canPass)
      builder.terminate({ kind: "return", values: [nothing(body, returns).id] });
    // The annotation of a class does not tell whether None is meant as well.
    else if (body.isOnlyForNone) builder.terminate({ kind: "unreachable" });
    else refuse(`${name}() can end without returning a value of type ${returns}`, definition);
    return builder.finish();
  }

  /** What the host calls in place of the function `callee` where an exception is no report yet. */
  private lowerExport(signature: FunctionSignature, callee: IrFuncRef, id: UnitName): IrFunction {
    const { definition, parameters, returns } = signature;
    const builder = this.functionBuilder(id, returns, true);
    const args = parameters.map((type, index) => builder.addParam(definition.parameters[index]!.name, irTypeOf(type)));
    builder.openBlock();
    const type = returns === "None" ? null : irTypeOf(returns);
    reporting(this.newBody(builder, this.module), definition, () =>
      builder.emitEarlyReturn(builder.emitCall(callee, args, type)),
    );
    builder.terminate({ kind: "unreachable" });
    return builder.finish();
  }

  /** The struct with empty fields, each of which `__init__` assigns. */
  private lowerConstructor(type: InstanceType, id: UnitName): IrFunction {
    const builder = this.functionBuilder(id, type, false);
    const initializer = type.method("__init__");
    const parameters = initializer?.parameters.slice(1) ?? [];
    const args = parameters.map((parameter, index) => builder.addParam(`arg${index}`, irTypeOf(parameter)));
    builder.openBlock();
    if (!initializer && [...type.fieldNames].length)
      refuse(`${type} has fields but no __init__ that assigns them`, type.definition);
    const made = newStruct(builder, type);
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
    definition.parameters.forEach(({ name, standard, annotation }, index) => {
      if (standard && annotation)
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

/** The place of what no message names. */
const NO_PLACE: Node = { position: { line: 1, column: 1 } };

/** A new struct whose fields have the values of `content`, or are empty. */
export const newStruct = (
  builder: IrFunctionBuilder,
  { present: { shape } }: StructTypes,
  content: (field: IrClassFieldDescriptor) => IrValueId | undefined = () => undefined,
): IrValueId =>
  builder.emitClassNew(
    shape,
    shape.fields.map((field) => content(field) ?? emptyContent(builder, field.type)),
  );

const emptyContent = (builder: IrFunctionBuilder, type: IrType): IrValueId => {
  if (type === F64) return builder.emitConst({ kind: "f64", value: 0 }, type);
  if (type === I32) return builder.emitConst({ kind: "i32", value: 0 }, type);
  return builder.emitConst(irTypeIsBoolean(type) ? { kind: "bool", value: false } : { kind: "null", ty: type }, type);
};
