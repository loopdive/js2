// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The body of a function or of the module while it is translated: its variables, and which of them are bound. */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { IrLabelId, IrValueId } from "../../ir/core/nodes.js";
import { asVal, type IrType } from "../../ir/core/types.js";
import { isInstance } from "./classes.js";
import { inUnion, isUnion, isUnionValue } from "./unions.js";
import { isOptionalValue, isOptional, NONE, unboxed } from "./optionals.js";
import { textConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import type { Inference } from "./inference.js";
import type { Suspension } from "./generators.js";
import { Initialization } from "./initialization.js";
import type { Constant, GenericFunction } from "./generic.js";
import type { BodyOwner, ModuleVariable, PythonFunction, PythonModule } from "./module.js";
import { assignedNames } from "./names.js";
import type { Annotation, Expression, Node } from "./syntax.js";
import {
  F64,
  irTypeOf,
  keyOf,
  type ListType,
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
  /** For a value that can be None or of several types: those that it surely is not of. */
  readonly isNot?: readonly string[];
}

export type ListValue = PythonValue & { readonly type: ListType };

/** The names that surely have a value here; none where control does not get to. */
export type Bound = ReadonlySet<string> | undefined;

export interface Loop {
  readonly label: IrLabelId;
  /** What was bound at each `break`. */
  readonly breaks: Bound[];
}

/** A call from the module's own code, which runs while the module's names are being bound. */
export interface ModuleCall extends Node {
  readonly bound: ReadonlySet<string>;
  readonly name: string;
}

type Place = { readonly type: ValueType } & (
  | { readonly kind: "slot"; readonly slot: number }
  | { readonly kind: "global"; readonly ref: ModuleVariable["ref"] }
  | { readonly kind: "value"; readonly value: PythonValue }
);

/** How expressions become values (`lower-expression.ts`), for the code that expressions need themselves. */
export interface Lowering {
  /** `expected`: the type the context asks for, which only an empty list and None need. */
  value(body: PythonBody, expression: Expression, expected?: ValueType): PythonValue;
  /** The value of `expression`, which has to be of the type `type`; `what` names it. */
  valueAs(body: PythonBody, expression: Expression, type: ValueType, what: string): PythonValue;
  /** Call a function without types with a value for each parameter. */
  call(body: PythonBody, callee: GenericFunction, args: readonly PythonValue[], at: Node): PythonValue | undefined;
  /** Whether `expression` is true. */
  condition(body: PythonBody, expression: Expression): IrValueId;
}

/** Stands among the bound names for: the value of the variable `name` is not of the type `kind`. */
export const factOf = (name: string, kind: string): string => `${name} is not ${kind}`;
/** Stands among the bound names for: the variable `name` has a value of the type of `place`. */
const versionOf = (name: string, { type }: Place): string => `${name}: ${type}`;

export class PythonBody {
  bound: Bound;
  readonly loops: Loop[] = [];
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
  /** A variable of a function without types has a place for each type of its values. */
  private readonly places = new Map<string, readonly Place[]>();
  /** How often the text assigns each local variable; the module's own code has none. */
  private readonly assignments: Map<string, number>;
  private readonly globals: ReadonlySet<string>;

  constructor(
    private readonly lowering: Lowering,
    readonly builder: IrFunctionBuilder,
    readonly module: PythonModule,
    readonly prelude: PythonModule,
    /** Absent: the module's own code. */
    readonly owner?: BodyOwner,
  ) {
    const names = assignedNames(owner?.definition.body ?? []);
    this.globals = new Set(names.globals);
    const counts = new Map<string, number>();
    const parameters = owner?.definition.parameters ?? [];
    for (const name of [...parameters.map((parameter) => parameter.name), ...names.locals])
      if (!this.globals.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
    this.assignments = counts;
    if (owner?.receiver && owner.definition.name === "__init__")
      this.initialization = new Initialization(owner.receiver, parameters[0]!.name);
    this.constants = new Map(owner?.constants);
    this.bound = new Set();
  }

  get returns(): ResultType {
    return this.owner?.returns ?? "None";
  }

  /** Whether the variable `name`, which has a value, is None; undefined if only the run knows. */
  isNone(name: string): boolean | undefined {
    const constant = this.constants.get(name);
    if (constant) return constant.kind === "none";
    const type = this.typeOf(name);
    return type === undefined || isInstance(type) || isOptional(type) ? undefined : false;
  }

  /** Whether a name is a variable here, whatever else it could mean. */
  isVariable(name: string): boolean {
    return this.assignments.has(name) || this.module.assigned.has(name);
  }

  /** Whether the program gives `name` a meaning of its own. */
  isOwnName(name: string): boolean {
    return this.isVariable(name) || this.module.isOwnFunction(name);
  }

  value(expression: Expression, expected?: ValueType): PythonValue {
    return this.lowering.value(this, expression, expected);
  }

  valueAs(expression: Expression, type: ValueType, what: string): PythonValue {
    return this.lowering.valueAs(this, expression, type, what);
  }

  condition(expression: Expression): IrValueId {
    return this.lowering.condition(this, expression);
  }

  /** Whether a `global` statement here says that `name` is a variable of the module. */
  isGlobal(name: string): boolean {
    return this.globals.has(name);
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

  /** The value as the variable `name` holds it. */
  private held(name: string, at: Node): PythonValue {
    const place = this.placeOf(name);
    if (this.constants.has(name)) refuse(`'${name}' is None or a function here, which is no value`, at);
    if (!place) return refuse(`the name '${name}' is not defined`, at);
    if (place.kind === "global") this.useOfModule(name, at);
    else this.checkBound(name, at);
    if (place.kind === "value") return place.value;
    const { type } = place;
    if (place.kind === "slot") return this.readSlot(type, place.slot);
    return this.fromStorage(type, this.builder.emitGlobalGet(place.ref, sharedStorage(type)));
  }

  readSlot(type: ValueType, slot: number): PythonValue {
    return this.fromStorage(type, this.builder.emitSlotReadAs(slot, ownStorage(type)));
  }

  writeSlot(slot: number, value: PythonValue): void {
    this.builder.emitSlotWrite(slot, this.intoStorage(value, ownStorage(value.type)));
  }

  /** The local variables that surely have a value here and can change. */
  get slots(): readonly { readonly name: string; readonly type: ValueType; readonly slot: number }[] {
    return [...this.places.keys()].flatMap((name) => {
      const place = this.placeOf(name);
      return place?.kind === "slot" && this.bound?.has(name) ? { name, type: place.type, slot: place.slot } : [];
    });
  }

  /** Lower code with variables of its own, `names`, which hide those outside. */
  withOwnNames(names: ReadonlySet<string>, lower: () => void): void {
    const outside = [...names].map((name) => ({
      name,
      count: this.assignments.get(name),
      place: this.places.get(name),
      constant: this.constants.get(name),
    }));
    const { bound } = this;
    for (const name of names) {
      this.assignments.set(name, 1);
      this.places.delete(name);
      this.constants.delete(name);
    }
    this.bound = bound && new Set([...bound].filter((name) => !names.has(name)));
    lower();
    for (const { name, count, place, constant } of outside) {
      if (count === undefined) this.assignments.delete(name);
      else this.assignments.set(name, count);
      if (place) this.places.set(name, place);
      else this.places.delete(name);
      if (constant) this.constants.set(name, constant);
    }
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

  /** `value` as a variable, a field or a list of the type `storage` holds it. */
  intoStorage({ type, id }: PythonValue, storage: IrType): IrValueId {
    if (type === "bool" && asVal(storage)?.kind === "f64") return this.builder.emitUnary("f64.convert_i32_s", id, F64);
    return asVal(storage)?.kind === "externref" ? this.builder.emitCoerceToExternref(id) : id;
  }

  /** The instance that `__init__` works on, where `object` names it. */
  unfinished(object: Expression): { readonly initialization: Initialization; readonly self: PythonValue } | undefined {
    const { initialization } = this;
    if (object.kind !== "name" || object.name !== initialization?.self) return undefined;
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
  bind(name: string): void {
    if (this.bound) this.bound = new Set(this.bound).add(name);
  }

  /** `once`: this assignment reaches every use of the name if it is the only one. */
  assign(name: string, value: PythonValue, at: Node, once: boolean): void {
    if (name === this.initialization?.self && this.places.has(name)) refuse(`'${name}' cannot change here`, at);
    if (this.constants.has(name) && !once) refuse(`'${name}' may have a value of another type behind this`, at);
    this.constants.delete(name);
    const place = this.placeFor(name, value, at, once);
    if (place.type !== value.type)
      refuse(`'${name}' is of type ${place.type} and cannot hold a value of type ${value.type}`, at);
    this.forget([name]);
    this.bind(name);
    if (this.hasVersions) this.bind(versionOf(name, place));
    if (value.isNot && this.changesOnlyHere(name)) this.learn(value.isNot.map((kind) => factOf(name, kind)));
    if (place.kind === "value") return;
    if (place.kind === "slot") this.writeSlot(place.slot, value);
    else this.builder.emitGlobalSet(place.ref, this.intoStorage(value, sharedStorage(value.type)));
  }

  /** From here on, `facts` about variables hold (`narrowing.ts`). */
  learn(facts: readonly string[]): void {
    if (this.bound && facts.length) this.bound = new Set([...this.bound, ...facts]);
  }

  /** Forget what the code has found out about variables that it can change before it comes back here. */
  forget(names: readonly string[]): void {
    const isAbout = (each: string): boolean => names.some((name) => each.startsWith(factOf(name, "")));
    if (this.bound) this.bound = new Set([...this.bound].filter((each) => !isAbout(each)));
  }

  /** What `lower` answers where `facts` hold. */
  where<T>(facts: readonly string[], lower: () => T): T {
    const { bound } = this;
    this.learn(facts);
    const answer = lower();
    this.bound = bound;
    return answer;
  }

  /** Whether no other code changes the variable `name`. */
  changesOnlyHere(name: string): boolean {
    return this.isLocal(name) || (!this.owner && !this.module.changedByFunctions.has(name));
  }

  isLocal(name: string): boolean {
    return this.assignments.has(name);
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
    return this.placeOf(name)?.type;
  }

  /** The type of the value that the variable has here, which can be less than the variable can hold. */
  knownType(name: string): ValueType | undefined {
    const type = this.typeOf(name);
    const present = type && isOptional(type) && this.bound?.has(factOf(name, NONE)) ? type.element : type;
    if (!present) return undefined;
    const [arm, ...others] = this.possibleTypes(name, present);
    return arm && !others.length ? arm : present;
  }

  /** The types that the value of the variable `name`, which is of the type `type`, can have here. */
  possibleTypes(name: string, type: ValueType): readonly ValueType[] {
    return isUnion(type) ? type.arms.filter((arm) => !this.bound?.has(factOf(name, keyOf(arm)))) : [type];
  }

  call(callee: PythonFunction, args: readonly PythonValue[], at: Node): PythonValue | undefined {
    this.useOfCallee(callee, at);
    const { returns } = callee;
    const ids = args.map(({ id }) => id);
    if (returns !== "None")
      return {
        type: returns,
        id: this.builder.emitCall(callee.ref, ids, irTypeOf(returns)),
      };
    this.builder.emitCall(callee.ref, ids, null);
    return undefined;
  }

  /** Note that the code here runs a function or makes an instance of a class. */
  useOfCallee({ module, name, callbacks }: Pick<PythonFunction, "module" | "name" | "callbacks">, at: Node): void {
    if (module !== this.module) this.owner?.callbacks?.set(name, module);
    else if (this.owner) this.useOfModule(name, at);
    else if (this.bound) this.moduleCalls.push({ name, bound: this.bound, position: at.position });
    for (const [name, module] of callbacks ?? [])
      if (module.origin === "program") this.useOfCallee({ module, name }, at);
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
  callLibrary(module: string, name: string, args: readonly PythonValue[], at: Node): PythonValue | undefined {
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
    const then = this.builder.collectBodyInstrs(emit);
    this.builder.emitIfStmt({ cond: condition, then, else: [], rare: "then" });
  }

  choose(type: ValueType, condition: IrValueId, whenTrue: () => IrValueId, whenFalse: () => IrValueId): PythonValue {
    return {
      type,
      id: this.builder.emitIfElseValue(condition, whenTrue, whenFalse, irTypeOf(type)),
    };
  }

  private placeOf(name: string): Place | undefined {
    if (this.assignments.has(name)) {
      const places = this.places.get(name);
      return places?.find((place) => this.bound?.has(versionOf(name, place))) ?? places?.at(-1);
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
    if (!place) return this.declare(name, value, at, once);
    if (place.type === value.type || !this.canChangeType(name)) return place;
    if (this.bound) this.bound = new Set([...this.bound].filter((each) => each !== versionOf(name, place)));
    return this.places.get(name)!.find(({ type }) => type === value.type) ?? this.declare(name, value, at, once);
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
    if (!this.assignments.has(name)) {
      if (this.owner) refuse(`the module does not assign the global variable '${name}'`, at);
      return { kind: "global", ...this.module.defineVariable(name, type, at) };
    }
    const place: Place =
      once && this.assignments.get(name) === 1
        ? { kind: "value", type, value }
        : {
            kind: "slot",
            type,
            slot: this.declareSlot(name, ownStorage(type)),
          };
    this.places.set(name, [...(this.places.get(name) ?? []), place]);
    return place;
  }
}

/** For calls into the prelude, which no message names. */
const NOWHERE: Node = { position: { line: 0, column: 0 } };

/** What is bound where two ways meet. */
export function meet(left: Bound, right: Bound): Bound {
  return left && right ? new Set([...left].filter((name) => right.has(name))) : (left ?? right);
}
