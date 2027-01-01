// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The body of a function or of the module while it is translated: its variables, and which of them are bound. */
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import type { IrLabelId, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { asVal, type IrType } from "@loopdive/js2-core/ir/core/types.js";
import { isInstance } from "./classes.js";
import { adapted, armsOf, canHold, inUnion, isUnion, isUnionValue } from "./unions.js";
import { isOptionalValue, isOptional, NONE, unboxed, withoutNothing } from "./optionals.js";
import { numberConstant, textConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import type { Inference } from "./inference.js";
import type { Suspension } from "./generators.js";
import { Initialization } from "./initialization.js";
import type { Argument, Constant, GenericFunction } from "./generic.js";
import type { BodyOwner, PythonFunction, PythonModule } from "./module.js";
import { intConstant } from "./numbers.js";
import { type Bound, type Fact, Known } from "./known.js";
import { match } from "./open-types.js";
import { LocalVariables, type Place } from "./variables.js";
import type { Annotation, Expression, ExpressionOf, Node } from "./syntax.js";
import { boxed } from "./objects/conversions.js";
import { isUntyped } from "./versions.js";
import { TRANSLATE_AGAIN } from "./objects/knowledge.js";
import { Ownership } from "./objects/ownership.js";
import type { ObjectRuntime } from "./objects/runtime.js";
import {
  F64,
  INTEGER,
  irTypeOf,
  isCounted,
  keyOf,
  type ListType,
  OBJECT,
  type ResultType,
  sharedStorage,
  ownStorage,
  type ValueType,
} from "./types.js";

/** Bounds of an integer that are known without running the program. */
export interface IntRange {
  readonly min: number;
  readonly max: number;
}

export interface PythonValue {
  readonly type: ValueType;
  readonly id: IrValueId;
  /** For an `int`. */
  readonly range?: IntRange;
  /** What a `float` or a `str` is, where the text of the program says it. */
  readonly literal?: number | string;
  /** What it is the value of, in a program that can have objects. */
  readonly source?: Expression;
  /** The place of an instance (`places.ts`) that it comes from. */
  readonly place?: Node;
  /** For a value that can be None or of several types: those that it surely is not of. */
  readonly isNot?: readonly string[];
}

export type ListValue = PythonValue & { readonly type: ListType };

export interface Block {
  readonly label: IrLabelId;
  /** What was bound at each `leave`. */
  readonly leaves: Bound[];
}

export interface Loop {
  readonly continueLabel: IrLabelId;
  readonly breakLabel: IrLabelId;
  /** What was bound at each `break`. */
  readonly breaks: Bound[];
}

/** A call from the module's own code, which runs while the module's names are being bound. */
export interface ModuleCall extends Node {
  readonly bound: Known;
  readonly name: string;
}

/** How expressions become values (`lower-expression.ts`), for the code that expressions need themselves. */
export interface Lowering {
  /** `expected`: the type the context asks for, which only an empty list and None need. */
  value(body: PythonBody, expression: Expression, expected?: ValueType): PythonValue;
  /** The value of `expression`, which has to be of the type `type`; `what` names it. */
  valueAs(body: PythonBody, expression: Expression, type: ValueType, what: string): PythonValue;
  /**
   * The value of `expression` for the place `index` in `container` (`partsOf`), which gets room for long integers if it
   * needs that. `isSought`: the container only looks for an equal one.
   */
  partOf(
    body: PythonBody,
    expression: Expression,
    container: ValueType,
    index: number,
    what: string,
    isSought?: boolean,
  ): PythonValue;
  /** Call a function without types with a value for each parameter. */
  call(body: PythonBody, callee: GenericFunction, args: readonly Argument[], at: Node): PythonValue | undefined;
  /** Call the function that `at` names; undefined if it returns None. */
  callFunction(body: PythonBody, at: ExpressionOf<"call">): PythonValue | undefined;
  /** Whether `expression` is true. */
  condition(body: PythonBody, expression: Expression): IrValueId;
}

export class PythonBody {
  bound: Bound = Known.NOTHING;
  readonly loops: Loop[] = [];
  /** The blocks around the code here, by their names. */
  readonly blocks = new Map<string, Block>();
  readonly moduleCalls: ModuleCall[] = [];
  /** The slot with the exception of each `except` around this place; undefined for a `finally`. */
  readonly handled: (number | undefined)[] = [];
  /** In `__init__`. */
  readonly initialization: Initialization | undefined;
  /** The parameters that are always the same here, up to an assignment. */
  readonly constants: Map<string, Constant>;
  /** The type of what the code returns, while it is only being found out. */
  inferred: Inference | undefined;
  /** In a generator. */
  suspension: Suspension | undefined;
  /** How many `try` with handlers are around this place. */
  guards = 0;
  /** The references to CPython's objects that the code has. */
  readonly ownership = new Ownership(this);
  /** The local variables whose type the program declares. */
  private readonly declared = new Set<string>();
  private readonly locals: LocalVariables;

  constructor(
    private readonly lowering: Lowering,
    readonly builder: IrFunctionBuilder,
    readonly module: PythonModule,
    readonly prelude: PythonModule,
    /** Absent: the module's own code. */
    readonly owner?: BodyOwner,
  ) {
    this.locals = new LocalVariables(owner);
    if (owner?.receiver && owner.definition.name === "__init__")
      this.initialization = new Initialization(owner.receiver, owner.definition.parameters[0]!.name);
    this.constants = new Map(owner?.constants);
  }

  get returns(): ResultType {
    return this.owner?.returns ?? "None";
  }

  /** Whether the variable `name`, which has a value, is None; undefined if only the run knows. */
  isNone(name: string): boolean | undefined {
    const constant = this.constants.get(name);
    if (constant) return constant.kind === "none";
    const type = this.typeOf(name);
    return type === undefined || type === OBJECT || isInstance(type) || isOptional(type) ? undefined : false;
  }

  /** CPython, where the code here can have values of unknown types: no library and no generator can. */
  get objects(): ObjectRuntime | undefined {
    return this.suspension ? undefined : this.module.objects;
  }

  /** CPython, wherever the program has it: any code can meet an integer that no number holds. */
  get runtime(): ObjectRuntime | undefined {
    return this.module.runtime;
  }

  /**
   * Whether the code here is that of a function with a parameter or a result without a type, or belongs to a class or a
   * program without any annotation. Its author says nothing about how large integers get, so one that can be too long
   * for a number is an `INTEGER`.
   */
  get hasLongIntegers(): boolean {
    const { module, owner } = this;
    if (module.origin !== "program" || !module.runtime) return false;
    return module.isPlain || (!!owner && (isUntyped(owner.definition) || !!owner.receiver?.isPlain));
  }

  /** The variables of the code here that hold objects, as far as that is known. */
  get objectVariables(): ReadonlyMap<string, ValueType> {
    return this.runtime?.knowledge.variablesOf(this.scope) ?? new Map();
  }

  /** Whether that is new. */
  addObjectVariable(name: string, type: ValueType): boolean {
    return this.runtime!.knowledge.addVariable(this.scope, name, type);
  }

  /**
   * Make the variable one that holds objects, or integers of any length, for the next translation. False: it is one, or
   * its type is declared.
   */
  holdObject(name: string, type: ValueType = OBJECT): boolean {
    if (!this.isInferred(name)) return false;
    return this.isLocal(name)
      ? this.addObjectVariable(this.locals.keyOf(name), type)
      : this.module.holdObject(name, type);
  }

  declareType(name: string): void {
    this.declarations(name).add(name);
  }

  /** The variable has the type of what the program assigned first. */
  isInferred(name: string): boolean {
    return !this.declarations(name).has(name);
  }

  private declarations(name: string): Set<string> {
    return this.isLocal(name) ? this.declared : this.module.declared;
  }

  private get scope(): string {
    const { module, owner } = this;
    if (!owner) return "start";
    const { name, element } = owner;
    return `${module.origin === "program" ? "" : `${module.name} `}${name}(${element ? keyOf(element) : ""})`;
  }

  /** Whether a name is a variable here, whatever else it could mean. */
  isVariable(name: string): boolean {
    return this.locals.has(name) || this.module.assigned.has(name);
  }

  /** Whether the program gives `name` a meaning of its own. */
  isOwnName(name: string): boolean {
    return this.isVariable(name) || this.module.isOwnFunction(name);
  }

  /** The module of the library that `object` names after `import math`. */
  libraryNamed(object: Expression): PythonModule | undefined {
    if (object.kind !== "name" || this.isOwnName(object.name)) return undefined;
    const name = this.module.imports.get(object.name);
    if (name === undefined) return undefined;
    this.useOfModule(object.name, object);
    return this.module.library(name);
  }

  value(expression: Expression, expected?: ValueType): PythonValue {
    return this.lowering.value(this, expression, expected);
  }

  valueAs(expression: Expression, type: ValueType, what: string): PythonValue {
    return this.lowering.valueAs(this, expression, type, what);
  }

  partOf(expression: Expression, container: ValueType, index: number, what: string, isSought?: boolean): PythonValue {
    return this.lowering.partOf(this, expression, container, index, what, isSought);
  }

  callFunction(at: ExpressionOf<"call">): PythonValue | undefined {
    return this.lowering.callFunction(this, at);
  }

  condition(expression: Expression): IrValueId {
    return this.lowering.condition(this, expression);
  }

  /** Whether a `global` statement here says that `name` is a variable of the module. */
  isGlobal(name: string): boolean {
    return this.locals.isGlobal(name);
  }

  read(name: string, at: Node): PythonValue {
    if (name === this.initialization?.self) this.initialization.share(this.bound, at);
    return this.valueOf(name, at);
  }

  private valueOf(name: string, at: Node): PythonValue {
    const type = this.knownType(name);
    let value = this.held(name, at);
    if (value.type !== type && isOptionalValue(value)) value = unboxed(this, value);
    return type && value.type !== type && isUnionValue(value) ? inUnion(this, value, type) : value;
  }

  /** `pi` after `from math import pi`. */
  private numberNamed(name: string, at: Node): PythonValue | undefined {
    const number = this.module.number(name);
    if (number === undefined) return undefined;
    this.useOfModule(name, at);
    return numberConstant(this, number);
  }

  /** The value as the variable `name` holds it. */
  private held(name: string, at: Node): PythonValue {
    const place = this.placeOf(name);
    const constant = this.constants.get(name);
    if (constant?.kind === "number") return intConstant(this, constant.value);
    if (constant) refuse(`'${name}' is None or a function here, which is no value`, at);
    if (!place && this.module.isOwnFunction(name))
      refuse(`the class or function '${name}' is not supported as a value here`, at);
    if (!place) return this.numberNamed(name, at) ?? refuse(`the name '${name}' is not defined`, at);
    if (place.kind === "global") this.useOfModule(name, at);
    else this.checkBound(name, at);
    if (place.kind === "value") return place.value;
    const { type } = place;
    if (place.kind === "slot") return this.readSlot(type, place.slot);
    return this.shared(type, this.builder.emitGlobalGet(place.ref, sharedStorage(type)));
  }

  /** The value `id` from a place that other code can change. */
  shared(type: ValueType, id: IrValueId): PythonValue {
    return isCounted(type) ? this.ownership.retained(id, type) : this.fromStorage(type, id);
  }

  /** Whether a variable of `type` has a reference that it gives back. A generator keeps its long integers for good. */
  private isOwned(type: ValueType): boolean {
    return type === OBJECT || (type === INTEGER && !this.suspension);
  }

  readSlot(type: ValueType, slot: number): PythonValue {
    return this.fromStorage(type, this.builder.emitSlotReadAs(slot, ownStorage(type)));
  }

  writeSlot(slot: number, value: PythonValue): void {
    this.builder.emitSlotWrite(slot, this.intoStorage(value, ownStorage(value.type)));
  }

  /** The local variables that surely have a value here and can change. */
  get slots(): readonly { readonly name: string; readonly type: ValueType; readonly slot: number }[] {
    return this.locals.names.flatMap((name) => {
      const place = this.placeOf(name);
      return place?.kind === "slot" && this.bound?.has(name) ? { name, type: place.type, slot: place.slot } : [];
    });
  }

  /** Lower code at `at` with variables of its own, `names`, which hide those outside. */
  withOwnNames(names: ReadonlySet<string>, at: Node, lower: () => void): void {
    const { bound } = this;
    const show = this.locals.hide(names, at);
    const constants = [...names].flatMap((name) => {
      const constant = this.constants.get(name);
      this.constants.delete(name);
      return constant ? ([[name, constant]] as const) : [];
    });
    this.bound = bound?.without(names);
    lower();
    show();
    for (const [name, constant] of constants) this.constants.set(name, constant);
    this.bound = this.bound && bound;
  }

  /** The value of type `type` that a variable, a field or a list holds as `id`. */
  fromStorage(type: ValueType, id: IrValueId): PythonValue {
    const { builder } = this;
    const stored = asVal(builder.typeOf(id))?.kind;
    if (type === "bool" && stored === "f64") {
      const zero = builder.emitConst({ kind: "f64", value: 0 }, F64);
      return { type, id: builder.emitBinary("f64.ne", id, zero, irTypeOf(type)) };
    }
    const isView = stored === "externref";
    return { type, id: isView ? builder.emitFrameHeld(id, irTypeOf(type)) : id };
  }

  /**
   * `value` as a variable, a field or a list of the type `storage` holds it. Nobody tells when a field or a list dies, so
   * a long integer in them stays until another value takes its place.
   */
  intoStorage(value: PythonValue, storage: IrType): IrValueId {
    const { type, id } = value;
    if (isCounted(type)) return this.ownership.claim(value);
    if (type === "bool" && asVal(storage)?.kind === "f64") return this.builder.emitUnary("f64.convert_i32_s", id, F64);
    return asVal(storage)?.kind === "externref" ? this.builder.emitCoerceToExternref(id) : id;
  }

  /** The instance that `__init__` works on, where `object` names it and `member` is a field. */
  unfinished(
    object: Expression,
    member: string,
  ): { readonly initialization: Initialization; readonly self: PythonValue } | undefined {
    const { initialization } = this;
    if (object.kind !== "name" || object.name !== initialization?.self) return undefined;
    if (initialization.type.isProperty(member)) return undefined;
    return { initialization, self: this.valueOf(object.name, object) };
  }

  typeNamed(annotation: Annotation): ValueType {
    return this.module.typeOf(annotation, this.owner?.element);
  }

  /** Note the use of a name of the module, which has to be bound by the time this code runs. */
  useOfModule(name: string, at: Node): void {
    if (this.owner) this.owner.needs.add(name);
    else this.checkBound(name, at);
  }

  checkBound(name: string, at: Node): void {
    if (!this.bound?.has(name)) refuse(`'${name}' may have no value here`, at);
  }

  /** The statement here gives `name` its meaning, if control gets to it. */
  bind(name: string, type?: ValueType): void {
    this.bound = this.bound?.with(name, type);
  }

  /** `once`: this assignment reaches every use of the name if it is the only one. */
  assign(name: string, given: PythonValue, at: Node, once: boolean): void {
    if (name === this.initialization?.self && this.locals.placesOf(name).length)
      refuse(`'${name}' cannot change here`, at);
    if (this.constants.has(name) && !once) refuse(`'${name}' may have a value of another type behind this`, at);
    this.constants.delete(name);
    const place = this.placeFor(name, given, at, once);
    const value = place.type === OBJECT ? boxed(this, given, at) : adapted(this, given, place.type);
    if (place.type !== value.type) {
      const isLonger = place.type === "int" && value.type === INTEGER;
      if ((isLonger || this.objects) && this.holdObject(name, isLonger ? INTEGER : OBJECT)) throw TRANSLATE_AGAIN;
      refuse(`'${name}' is of type ${place.type} and cannot hold a value of type ${value.type}`, at);
    }
    this.bind(name, this.hasVersions ? place.type : undefined);
    if (value.isNot && this.changesOnlyHere(name)) this.learn(value.isNot.map((isNot) => ({ name, isNot })));
    if (place.kind === "value") return;
    if (this.isOwned(place.type)) this.assignObject(place, value);
    else if (place.kind === "slot") this.writeSlot(place.slot, value);
    else this.builder.emitGlobalSet(place.ref, this.intoStorage(value, sharedStorage(value.type)));
  }

  private assignObject(place: Exclude<Place, { readonly kind: "value" }>, value: PythonValue): void {
    if (place.kind === "slot") {
      this.ownership.write(place.slot, value);
      return;
    }
    const claimed = this.ownership.claim(value);
    const before = this.builder.emitGlobalGet(place.ref, irTypeOf(place.type));
    this.builder.emitGlobalSet(place.ref, claimed);
    this.ownership.release(before);
  }

  /** From here on, `facts` about variables hold (`narrowing.ts`). Control does not get to where no type is left. */
  learn(facts: readonly Fact[]): void {
    this.bound = this.bound?.learning(facts);
    if (facts.some(({ name }) => this.isExhausted(name) && !this.canBeNone(name))) this.bound = undefined;
  }

  /** Whether the variable `name` can have no value here but None: none of its types, or no member of its enum. */
  private isExhausted(name: string): boolean {
    const type = this.typeOf(name);
    if (!type) return false;
    return armsOf(type).every((arm) => {
      const { members = [] } = (isInstance(arm) && arm.definition.enumeration) || {};
      const isNoMember = members.length > 0 && members.every((each) => this.bound?.excludes(name, each));
      return isNoMember || this.bound?.excludes(name, keyOf(arm));
    });
  }

  /** Whether control only gets here if a variable with the type of a class is None. */
  get isOnlyForNone(): boolean {
    return this.bound?.names().some((name) => isInstance(this.typeOf(name)!) && this.isExhausted(name)) ?? false;
  }

  /** Forget what the code has found out about variables that it can change before it comes back here. */
  forget(names: readonly string[]): void {
    this.bound = this.bound?.forgetting(new Set(names));
  }

  /** What `lower` answers where `facts` hold. */
  where<T>(facts: readonly Fact[], lower: () => T): T {
    const { bound } = this;
    this.bound = bound?.learning(facts);
    const answer = lower();
    this.bound = bound;
    return answer;
  }

  /** Whether no other code changes the variable `name`. */
  changesOnlyHere(name: string): boolean {
    return this.isLocal(name) || (!this.owner && !this.module.changedByFunctions.has(name));
  }

  /** Whether the local variable `name` gets a value more than once. */
  canChange(name: string): boolean {
    return this.locals.canChange(name);
  }

  isLocal(name: string): boolean {
    return this.locals.has(name);
  }

  /** `name` always stands for `constant` here, which is no value. */
  define(name: string, constant: Constant): void {
    this.constants.set(name, constant);
    this.bind(name);
  }

  /** Whether the variable `name` can get a value of another type than it has. */
  canChangeType(name: string): boolean {
    if (!this.hasVersions || !this.isLocal(name) || this.suspension) return false;
    // Code that is translated already, or a handler, can still ask for the value that is there.
    return !this.bound?.has(name) || !(this.loops.length || this.guards);
  }

  /** The type the variable already has. */
  typeOf(name: string): ValueType | undefined {
    return this.heldType(name) ?? this.placeOf(name)?.type;
  }

  /** `OBJECT` or `INTEGER` for a variable that has to hold these. */
  private heldType(name: string): ValueType | undefined {
    if (!this.isLocal(name)) return this.module.heldType(name);
    return this.objectVariables.get(this.locals.keyOf(name));
  }

  /** The type of the value that the variable has here, which can be less than the variable can hold. */
  knownType(name: string): ValueType | undefined {
    const type = this.typeOf(name);
    const [only, ...others] = this.possibleTypes(name);
    if (this.canBeNone(name)) return type;
    return only && !others.length ? only : type && withoutNothing(type);
  }

  private canBeNone(name: string): boolean {
    const type = this.typeOf(name);
    return type !== undefined && (isOptional(type) || isInstance(type)) && !this.bound?.excludes(name, NONE);
  }

  /** The types that the value of the variable `name` can have here if it is not None. */
  possibleTypes(name: string): readonly ValueType[] {
    const type = this.typeOf(name);
    if (!type) return [];
    const inside = withoutNothing(type);
    return isUnion(inside) ? inside.arms.filter((arm) => !this.bound?.excludes(name, keyOf(arm))) : [inside];
  }

  call(callee: PythonFunction, args: readonly PythonValue[], at: Node): PythonValue | undefined {
    this.useOfCallee(callee, at);
    const { returns } = callee;
    const ids = args.map(({ id }) => id);
    if (returns === "None") {
      this.builder.emitCall(callee.ref, ids, null);
      return undefined;
    }
    if (returns === OBJECT) this.requireObjects(at);
    return this.made(returns, this.builder.emitCall(callee.ref, ids, irTypeOf(returns)));
  }

  /** The value `id`, with a reference that the code here has if it is an object. */
  private made(type: ValueType, id: IrValueId): PythonValue {
    return isCounted(type) ? this.ownership.own(id, type) : { type, id };
  }

  private requireObjects(at: Node): void {
    if (!this.objects) refuse("an object in a generator is not supported yet", at);
  }

  /** Leave the function with `value`: `leave` gets it once nothing else is left to release. */
  returnValue(value: PythonValue, leave: (id: IrValueId) => void): void {
    const id = isCounted(value.type) ? this.ownership.claim(value) : value.id;
    this.ownership.releaseAll();
    leave(id);
  }

  /** Note that the code here runs a function or makes an instance of a class. */
  useOfCallee({ module, name, callbacks }: Pick<PythonFunction, "module" | "name" | "callbacks">, at: Node): void {
    if (module !== this.module) this.owner?.callbacks?.set(name, module);
    else if (this.owner) this.useOfModule(name, at);
    else if (this.bound) this.moduleCalls.push({ name, bound: this.bound, position: at.position });
    for (const [name, module] of callbacks ?? [])
      if (module.origin === "program") this.useOfCallee({ module, name }, at);
  }

  isInMethod(name: string): boolean {
    return this.owner?.receiver !== undefined && this.owner.definition.name === name;
  }

  /** Call the function `name` of the prelude, which returns a value. */
  callPrelude(name: string, ...args: PythonValue[]): PythonValue {
    return this.call(this.prelude.function(name)!, args, NOWHERE)!;
  }

  /** Call the function `name` of the prelude, which returns nothing. */
  runPrelude(name: string, ...args: PythonValue[]): void {
    this.call(this.prelude.function(name)!, args, NOWHERE);
  }

  /** Call the function `name` of the prelude for a list, whose elements are its `T`. */
  callListPrelude(name: string, list: ListValue, ...args: PythonValue[]): PythonValue {
    return this.call(this.prelude.function(name, list.type.element)!, [list, ...args], NOWHERE)!;
  }

  /** Call the function `name` of the library's module `module`, whose code has no types; undefined if it returns None. */
  callLibrary(module: string, name: string, args: readonly Argument[], at: Node): PythonValue | undefined {
    return this.lowering.call(this, this.module.library(module)!.generic(name)!, args, at);
  }

  /** Raise what the prelude's function `failure` raises for the texts `about` if `condition` holds. */
  failIf(condition: IrValueId, failure: string, ...about: string[]): void {
    this.rarely(condition, () => {
      const texts = about.map((text) => textConstant(this, text));
      this.runPrelude(failure, ...texts);
    });
  }

  /** Run the code that `emit` emits if `condition` holds, which it does at most once. */
  rarely(condition: IrValueId, emit: () => void): void {
    const then = this.builder.collectBodyInstrs(() => this.ownership.within(emit));
    this.builder.emitIfStmt({ cond: condition, then, else: [], rare: "then" });
  }

  choose(type: ValueType, condition: IrValueId, whenTrue: () => IrValueId, whenFalse: () => IrValueId): PythonValue {
    const [then, otherwise] = [whenTrue, whenFalse].map(
      (lower) => (): IrValueId => this.ownership.within((): PythonValue => ({ type, id: lower() })).id,
    );
    return this.made(type, this.builder.emitIfElseValue(condition, then!, otherwise!, irTypeOf(type)));
  }

  private placeOf(name: string): Place | undefined {
    if (this.locals.has(name)) {
      const places = this.locals.placesOf(name);
      const known = this.bound?.typeOf(name);
      return places.find(({ type }) => type === known) ?? places.at(-1);
    }
    const variable = this.module.variable(name);
    return variable && { kind: "global", ...variable };
  }

  private get hasVersions(): boolean {
    return this.owner?.constants !== undefined;
  }

  /** The place for a new value of the variable `name`. */
  private placeFor(name: string, value: PythonValue, at: Node, once: boolean): Place {
    const place = this.placeOf(name);
    if (!place) return this.declare(name, this.heldValue(name, value, at), at, once);
    if (place.type === value.type || !this.canChangeType(name)) return place;
    // A variable that starts with None keeps one type for that and what follows.
    match(this.runtime?.knowledge, place.type, value.type);
    if (isOptional(place.type) && canHold(place.type, value.type)) return place;
    return this.locals.placesOf(name).find(({ type }) => type === value.type) ?? this.declare(name, value, at, once);
  }

  /** `value` as the variable `name` has to hold it, which gets its first value. */
  private heldValue(name: string, value: PythonValue, at: Node): PythonValue {
    const type = this.heldType(name);
    if (!type) return value;
    if (type === OBJECT) return boxed(this, value, at);
    const integer = adapted(this, value, type);
    if (integer.type !== type && this.holdObject(name)) throw TRANSLATE_AGAIN;
    return integer;
  }

  private isParameter(name: string): boolean {
    const { parameters } = this.owner?.definition ?? { parameters: [] };
    return this.locals.keyOf(name) === name && parameters.some((parameter) => parameter.name === name);
  }

  private declareSlot(name: string, storage: IrType): number {
    const { val, typeRef } = storage as Extract<IrType, { kind: "val" }>;
    return this.builder.declareSlot(
      name,
      { kind: val.kind, ...(typeRef && val) } as typeof val,
      typeRef && { typeRef },
    );
  }

  private declare(name: string, value: PythonValue, at: Node, once: boolean): Place {
    const { type } = value;
    if (!this.locals.has(name)) {
      if (this.owner) refuse(`the module does not assign the global variable '${name}'`, at);
      return { kind: "global", ...this.module.defineVariable(name, type, at) };
    }
    if (type === OBJECT) this.requireObjects(at);
    const isOnly = once && this.locals.isAssignedOnce(name);
    let place: Place;
    // The caller keeps the object of a parameter.
    if (isOnly && (!this.isOwned(type) || this.isParameter(name))) place = { kind: "value", type, value };
    else if (this.isOwned(type))
      place = { kind: "slot", type, slot: this.ownership.slotOf(this.locals.keyOf(name), type) };
    else place = { kind: "slot", type, slot: this.declareSlot(name, ownStorage(type)) };
    this.locals.add(name, place);
    return place;
  }
}

/** For calls into the prelude, which no message names. */
const NOWHERE: Node = { position: { line: 0, column: 0 } };
