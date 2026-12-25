// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The body of a function or of the module while it is translated: its variables, and which of them are bound. */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { IrLabelId, IrValueId } from "../../ir/core/nodes.js";
import { asVal, type IrType } from "../../ir/core/types.js";
import { refuse } from "./diagnostics.js";
import { type InstanceType, isInstance } from "./classes.js";
import type { ModuleVariable, PythonFunction, PythonModule } from "./module.js";
import type { Annotation, Expression, Node, Statement } from "./syntax.js";
import { irTypeOf, type ListType, type ResultType, sharedStorage, storageType, type ValueType } from "./types.js";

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
}

export type ListValue = PythonValue & { readonly type: ListType };

/** The names that surely have a value here; none where control does not get to. */
export type Bound = ReadonlySet<string> | undefined;

export interface Loop {
  readonly label: IrLabelId;
  /** What was bound at each `break`. */
  readonly breaks: Bound[];
}

/** A place in the code, and what is bound there. */
interface BoundAt extends Node {
  readonly bound: ReadonlySet<string>;
}

/** A call from the module's own code, which runs while the module's names are being bound. */
export interface ModuleCall extends BoundAt {
  readonly name: string;
}

/** The body of `__init__`: what it assigns to `self` are the fields, and nobody else may see it before it has them all. */
interface Initialization {
  readonly type: InstanceType;
  readonly self: string;
  /** Where other code gets the instance. */
  readonly shared: BoundAt[];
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
  private readonly initialization: Initialization | undefined;
  private readonly places = new Map<string, Place>();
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
    const names = owner ? assignedNames(owner.definition.body) : { globals: [], locals: [] };
    this.globals = new Set(names.globals);
    const counts = new Map<string, number>();
    const parameters = owner?.definition.parameters ?? [];
    for (const name of [...parameters.map((parameter) => parameter.name), ...names.locals])
      if (!this.globals.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
    this.assignments = counts;
    const type = owner?.parameters[0];
    if (owner?.definition.name === "__init__" && type && isInstance(type))
      this.initialization = { type, self: parameters[0]!.name, shared: [] };
    this.bound = new Set();
  }

  get returns(): ResultType {
    return this.owner?.returns ?? "None";
  }

  /** Whether a name is a variable here, whatever else it could mean. */
  isVariable(name: string): boolean {
    return this.assignments.has(name) || this.module.variable(name) !== undefined;
  }

  read(name: string, at: Node): PythonValue {
    if (name === this.initialization?.self) this.shareInstance(at);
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
        ? this.builder.emitSlotReadAs(place.slot, storageType(type))
        : this.builder.emitGlobalGet(place.ref, sharedStorage(type));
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

  /**
   * The instance that `__init__` works on where `object` names it, with the name under which `bound` keeps the field
   * `field`.
   */
  unfinished(object: Expression, field: string): { readonly self: PythonValue; readonly key: string } | undefined {
    const self = this.initialization?.self;
    if (object.kind !== "name" || object.name !== self) return undefined;
    return { self: this.valueOf(self, object), key: `${self}.${field}` };
  }

  /** Other code sees the instance from here on: the caller, or a function that gets it. */
  shareInstance({ position }: Node): void {
    if (this.initialization && this.bound) this.initialization.shared.push({ position, bound: this.bound });
  }

  /** Once the body is translated: refuse it if other code could see an instance without all its fields. */
  checkInitialization(): void {
    if (!this.initialization) return;
    const { type, self, shared } = this.initialization;
    for (const { bound, position } of shared)
      for (const field of type.fieldNames)
        if (!bound.has(`${self}.${field}`)) refuse(`'${self}.${field}' may have no value here`, { position });
  }

  /** Python evaluates `annotation` here, so what it names has to be bound. */
  evaluate(annotation: Annotation): void {
    if (this.module.defersAnnotations) return;
    if (annotation.kind === "list") this.evaluate(annotation.element);
    else if (annotation.kind === "optional") {
      if (annotation.type.kind === "quoted") refuse("write the quotes around the whole type: 'X | None'", annotation);
      this.evaluate(annotation.type);
    } else if (annotation.kind === "name" && this.module.class(annotation.name))
      this.useOfModule(annotation.name, annotation);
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
    const place = this.placeOf(name) ?? this.define(name, value, at, once);
    if (place.type !== value.type)
      refuse(`'${name}' is of type ${place.type} and cannot hold a value of type ${value.type}`, at);
    this.bind(name);
    if (place.kind === "value") return;
    if (place.kind === "slot") this.builder.emitSlotWrite(place.slot, this.intoStorage(value, storageType(value.type)));
    else this.builder.emitGlobalSet(place.ref, this.intoStorage(value, sharedStorage(value.type)));
  }

  /** The type the variable already has. */
  typeOf(name: string): ValueType | undefined {
    return this.placeOf(name)?.type;
  }

  call(callee: PythonFunction, args: readonly PythonValue[], at: Node): PythonValue | undefined {
    if (callee.module === this.module) this.useOfCallee(callee.name, at);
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

  /** Note that the code here runs the function or makes an instance of the class `name`. */
  useOfCallee(name: string, at: Node): void {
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
    const place: Place =
      once && this.assignments.get(name) === 1
        ? { kind: "value", type, value }
        : {
            kind: "slot",
            type,
            slot: this.declareSlot(name, storageType(type)),
          };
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

function assignedNames(statements: readonly Statement[]): {
  globals: string[];
  locals: string[];
} {
  const globals: string[] = [];
  const locals: string[] = [];
  const visit = (statement: Statement): void => {
    switch (statement.kind) {
      case "global":
        globals.push(...statement.names);
        return;
      case "assign":
      case "augmented":
        if (statement.target.kind === "name") locals.push(statement.target.name);
        return;
      case "if":
        statement.then.forEach(visit);
        statement.otherwise.forEach(visit);
        return;
      case "for":
        locals.push(statement.target);
        statement.body.forEach(visit);
        return;
      case "while":
        statement.body.forEach(visit);
    }
  };
  statements.forEach(visit);
  return { globals, locals };
}
