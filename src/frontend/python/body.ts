// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The body of a function or of the module while it is translated: its variables, and which of them are bound. */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { IrLabelId, IrValueId } from "../../ir/core/nodes.js";
import { asVal, type IrType } from "../../ir/core/types.js";
import { refuse } from "./diagnostics.js";
import { Initialization } from "./initialization.js";
import type { ModuleVariable, PythonFunction, PythonModule } from "./module.js";
import { assignedNames } from "./names.js";
import type { Annotation, Expression, Node } from "./syntax.js";
import { boxed } from "./objects/conversions.js";
import { TRANSLATE_AGAIN } from "./objects/knowledge.js";
import { Ownership } from "./objects/ownership.js";
import type { ObjectRuntime } from "./objects/runtime.js";
import {
  I32,
  irTypeOf,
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

export class PythonBody {
  bound: Bound;
  readonly loops: Loop[] = [];
  readonly moduleCalls: ModuleCall[] = [];
  /** In `__init__`. */
  readonly initialization: Initialization | undefined;
  /** The references to CPython's objects that the code has. */
  readonly ownership = new Ownership(this);
  private readonly places = new Map<string, Place>();
  /** The local variables whose type the program declares. */
  private readonly declared = new Set<string>();
  /** How often the text assigns each local variable; the module's own code has none. */
  private readonly assignments: ReadonlyMap<string, number>;
  private readonly globals: ReadonlySet<string>;

  constructor(
    readonly builder: IrFunctionBuilder,
    readonly module: PythonModule,
    readonly prelude: PythonModule,
    /** Absent: the module's own code. */
    readonly owner?: PythonFunction,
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
    this.bound = new Set();
  }

  get returns(): ResultType {
    return this.owner?.returns ?? "None";
  }

  /** What the program needs of CPython; undefined where the program has to do without. */
  get objects(): ObjectRuntime | undefined {
    return this.module.objects;
  }

  /**
   * Whether the code here is that of a function with a parameter without a type. Its author says nothing about how large
   * integers get, so one that can be too long for a number is an object.
   */
  get isUntyped(): boolean {
    return this.owner?.definition.parameters.some(({ annotation }) => !annotation) ?? false;
  }

  /** The variables of the code here that hold objects, as far as that is known. */
  get objectVariables(): ReadonlySet<string> {
    return this.objects?.knowledge.variablesOf(this.scope) ?? new Set();
  }

  /** Whether that is new. */
  addObjectVariable(name: string): boolean {
    return this.objects!.knowledge.addVariable(this.scope, name);
  }

  /** Make the variable one that holds objects, for the next translation. False: it is one, or its type is declared. */
  holdObject(name: string): boolean {
    if (!this.isInferred(name)) return false;
    return this.assignments.has(name) ? this.addObjectVariable(name) : this.module.holdObject(name);
  }

  declare(name: string): void {
    this.declarations(name).add(name);
  }

  /** The variable has the type of what the program assigned first. */
  isInferred(name: string): boolean {
    return !this.declarations(name).has(name);
  }

  private declarations(name: string): Set<string> {
    return this.assignments.has(name) ? this.declared : this.module.declared;
  }

  private get scope(): string {
    const { module, owner } = this;
    return owner ? `${module.isPrelude ? "prelude " : ""}${owner.name}()` : "start";
  }

  /** Whether a name is a variable here, whatever else it could mean. */
  isVariable(name: string): boolean {
    return this.assignments.has(name) || this.module.assigned.has(name);
  }

  read(name: string, at: Node): PythonValue {
    if (name === this.initialization?.self) this.initialization.share(this.bound, at);
    return this.valueOf(name, at);
  }

  private valueOf(name: string, at: Node): PythonValue {
    const place = this.placeOf(name);
    if (!place) return refuse(`the name '${name}' is not defined`, at);
    if (place.kind === "global") this.useOfModule(name, at);
    else this.checkBound(name, at);
    if (place.kind === "value") return place.value;
    const { type } = place;
    const id =
      place.kind === "slot"
        ? this.builder.emitSlotReadAs(place.slot, ownStorage(type))
        : this.builder.emitGlobalGet(place.ref, sharedStorage(type));
    if (type === OBJECT && place.kind === "global") return this.ownership.retained(id);
    return this.fromStorage(type, id);
  }

  /** The value of type `type` that a variable, a field or a list holds as `id`. */
  fromStorage(type: ValueType, id: IrValueId): PythonValue {
    const { builder } = this;
    const isView = asVal(builder.typeOf(id))?.kind === "externref";
    return { type, id: isView ? builder.emitFrameHeld(id, irTypeOf(type)) : id };
  }

  /** `value` as a variable, a field or a list of the type `storage` holds it. */
  intoStorage({ id }: PythonValue, storage: IrType): IrValueId {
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
  assign(name: string, given: PythonValue, at: Node, once: boolean): void {
    const value = this.typeOf(name) === OBJECT ? boxed(this, given, at) : given;
    if (name === this.initialization?.self && this.places.has(name)) refuse(`'${name}' cannot change here`, at);
    const place = this.placeOf(name) ?? this.define(name, value, at, once);
    if (place.type !== value.type) {
      if (this.objects && this.holdObject(name)) throw TRANSLATE_AGAIN;
      refuse(`'${name}' is of type ${place.type} and cannot hold a value of type ${value.type}`, at);
    }
    this.bind(name);
    if (place.kind === "value") return;
    if (place.type === OBJECT) this.assignObject(place, value);
    else if (place.kind === "slot")
      this.builder.emitSlotWrite(place.slot, this.intoStorage(value, ownStorage(value.type)));
    else this.builder.emitGlobalSet(place.ref, this.intoStorage(value, sharedStorage(value.type)));
  }

  private assignObject(place: Exclude<Place, { readonly kind: "value" }>, value: PythonValue): void {
    if (place.kind === "slot") {
      this.ownership.write(place.slot, value);
      return;
    }
    const claimed = this.ownership.claim(value);
    const before = this.builder.emitGlobalGet(place.ref, I32);
    this.builder.emitGlobalSet(place.ref, claimed);
    this.ownership.release(before);
  }

  /** The type the variable already has. */
  typeOf(name: string): ValueType | undefined {
    const holdsObject = this.assignments.has(name) ? this.objectVariables.has(name) : this.module.holdsObject(name);
    return holdsObject ? OBJECT : this.placeOf(name)?.type;
  }

  call(callee: PythonFunction, args: readonly PythonValue[], at: Node): PythonValue | undefined {
    this.useOfCallee(callee, at);
    const { returns } = callee;
    const ids = args.map(({ id }) => id);
    if (returns === "None") {
      this.builder.emitCall(callee.ref, ids, null);
      return undefined;
    }
    const id = this.builder.emitCall(callee.ref, ids, irTypeOf(returns));
    return returns === OBJECT ? this.ownership.own(id) : { type: returns, id };
  }

  /** Leave the function with `value`: `leave` gets it once nothing else is left to release. */
  returnValue(value: PythonValue, leave: (id: IrValueId) => void): void {
    const id = value.type === OBJECT ? this.ownership.claim(value) : value.id;
    this.ownership.releaseAll();
    leave(id);
  }

  /** Note that the code here runs a function or makes an instance of a class. */
  useOfCallee({ module, name }: Pick<PythonFunction, "module" | "name">, at: Node): void {
    if (module !== this.module) return;
    if (this.owner) this.useOfModule(name, at);
    else if (this.bound) this.moduleCalls.push({ name, bound: this.bound, position: at.position });
  }

  /** Call the function `name` of the prelude, which returns a value. */
  callPrelude(name: string, ...args: PythonValue[]): PythonValue {
    return this.call(this.prelude.function(name)!, args, NOWHERE)!;
  }

  /** Call the function `name` of the prelude for a list, whose elements are its `T`. */
  callListPrelude(name: string, list: ListValue, ...args: PythonValue[]): PythonValue {
    return this.call(this.prelude.function(name, list.type.element)!, [list, ...args], NOWHERE)!;
  }

  /** Raise what the prelude's function `failure` raises for the texts `about` if `condition` holds. */
  failIf(condition: IrValueId, failure: string, ...about: string[]): void {
    const then = this.builder.collectBodyInstrs(() => {
      const texts = about.map((text) => ({ type: "str", id: this.builder.emitStringConst(text) }) as const);
      this.call(this.prelude.function(failure)!, texts, NOWHERE);
    });
    this.builder.emitIfStmt({ cond: condition, then, else: [], rare: "then" });
  }

  choose(type: ValueType, condition: IrValueId, whenTrue: () => IrValueId, whenFalse: () => IrValueId): PythonValue {
    return {
      type,
      id: this.builder.emitIfElseValue(condition, whenTrue, whenFalse, irTypeOf(type)),
    };
  }

  private placeOf(name: string): Place | undefined {
    if (this.assignments.has(name)) return this.places.get(name);
    const variable = this.module.variable(name);
    return variable && { kind: "global", ...variable };
  }

  private isParameter(name: string): boolean {
    return this.owner!.definition.parameters.some((parameter) => parameter.name === name);
  }

  private declareSlot(name: string, storage: IrType): number {
    const { val, typeRef } = storage as Extract<IrType, { kind: "val" }>;
    return this.builder.declareSlot(
      name,
      { kind: val.kind, ...(typeRef && val) } as typeof val,
      typeRef && { typeRef },
    );
  }

  private define(name: string, value: PythonValue, at: Node, once: boolean): Place {
    const { type } = value;
    if (!this.assignments.has(name)) {
      if (this.owner) refuse(`the module does not assign the global variable '${name}'`, at);
      return { kind: "global", ...this.module.defineVariable(name, type, at) };
    }
    const isOnly = once && this.assignments.get(name) === 1;
    let place: Place;
    // The caller keeps the object of a parameter.
    if (isOnly && (type !== OBJECT || this.isParameter(name))) place = { kind: "value", type, value };
    else if (type === OBJECT) place = { kind: "slot", type, slot: this.ownership.slotOf(name) };
    else place = { kind: "slot", type, slot: this.declareSlot(name, ownStorage(type)) };
    this.places.set(name, place);
    return place;
  }
}

/** For calls into the prelude, which no message names. */
const NOWHERE: Node = { position: { line: 0, column: 0 } };

/** What is bound where two ways meet. */
export function meet(left: Bound, right: Bound): Bound {
  return left && right ? new Set([...left].filter((name) => right.has(name))) : (left ?? right);
}
