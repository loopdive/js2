// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The body of a function or of the module while it is translated: its variables, and which of them are bound. */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { IrLabelId, IrValueId } from "../../ir/core/nodes.js";
import type { IrType } from "../../ir/core/types.js";
import { type PythonPosition, refuse } from "./diagnostics.js";
import type { ModuleVariable, PythonFunction, PythonModule } from "./module.js";
import type { Statement } from "./syntax.js";
import { EXTERNREF, irTypeOf, isList, type ResultType, type ValueType } from "./types.js";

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

/** The names that surely have a value here; none where control does not get to. */
export type Bound = ReadonlySet<string> | undefined;

export interface Loop {
  readonly label: IrLabelId;
  /** What was bound at each `break`. */
  readonly breaks: Bound[];
}

interface At {
  readonly position: PythonPosition;
}

/** A call from the module's own code, which runs while the module's names are being bound. */
export interface ModuleCall extends At {
  readonly name: string;
  readonly bound: ReadonlySet<string>;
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
    this.bound = new Set();
  }

  get returns(): ResultType {
    return this.owner?.returns ?? "None";
  }

  /** Whether a name is a variable here, whatever else it could mean. */
  isVariable(name: string): boolean {
    return this.assignments.has(name) || this.module.variable(name) !== undefined;
  }

  read(name: string, at: At): PythonValue {
    const place = this.placeOf(name);
    if (!place) return refuse(`the name '${name}' is not defined`, at);
    if (place.kind === "global") this.useOfModule(name, at);
    else this.checkBound(name, at);
    if (place.kind === "value") return place.value;
    const { type } = place;
    const stored = storageType(type);
    const id =
      place.kind === "slot" ? this.builder.emitSlotRead(place.slot) : this.builder.emitGlobalGet(place.ref, stored);
    return {
      type,
      id: isReference(type) ? this.builder.emitFrameHeld(id, irTypeOf(type)) : id,
    };
  }

  /** Note the use of a name of the module, which has to be bound by the time this code runs. */
  useOfModule(name: string, at: At): void {
    if (this.owner) this.owner.needs.add(name);
    else this.checkBound(name, at);
  }

  private checkBound(name: string, at: At): void {
    if (!this.bound?.has(name)) refuse(`'${name}' may have no value here`, at);
  }

  /** The statement here gives `name` its meaning, if control gets to it. */
  bind(name: string): void {
    if (this.bound) this.bound = new Set(this.bound).add(name);
  }

  /** `once`: this assignment reaches every use of the name if it is the only one. */
  assign(name: string, value: PythonValue, at: At, once: boolean): void {
    const place = this.placeOf(name) ?? this.define(name, value, at, once);
    if (place.type !== value.type)
      refuse(`'${name}' is of type ${place.type} and cannot hold a value of type ${value.type}`, at);
    this.bind(name);
    if (place.kind === "value") return;
    const id = isReference(value.type) ? this.builder.emitCoerceToExternref(value.id) : value.id;
    if (place.kind === "slot") this.builder.emitSlotWrite(place.slot, id);
    else this.builder.emitGlobalSet(place.ref, id);
  }

  /** The type the variable already has. */
  typeOf(name: string): ValueType | undefined {
    return this.placeOf(name)?.type;
  }

  call(callee: PythonFunction, args: readonly PythonValue[], at: At): PythonValue | undefined {
    const { name } = callee.definition;
    if (this.module.function(name) === callee) {
      if (this.owner) this.useOfModule(name, at);
      else if (this.bound)
        this.moduleCalls.push({
          name,
          bound: this.bound,
          position: at.position,
        });
    }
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

  /** Call the function `name` of the prelude, which returns a value. */
  callPrelude(name: string, ...args: PythonValue[]): PythonValue {
    return this.call(this.prelude.function(name)!, args, NOWHERE)!;
  }

  /** Raise what the prelude's function `failure` raises if `condition` holds. */
  failIf(condition: IrValueId, failure: string): void {
    const then = this.builder.collectBodyInstrs(() => this.call(this.prelude.function(failure)!, [], NOWHERE));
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

  private define(name: string, value: PythonValue, at: At, once: boolean): Place {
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
            slot: this.builder.declareSlot(name, slotType(type)),
          };
    this.places.set(name, place);
    return place;
  }
}

/** For calls into the prelude, which no message names. */
const NOWHERE: At = { position: { line: 0, column: 0 } };

const isReference = (type: ValueType): boolean => type === "str" || isList(type);

/** The type of a variable's storage: that of its values, or for references the one form that both backends can store. */
export const storageType = (type: ValueType): IrType => (isReference(type) ? EXTERNREF : irTypeOf(type));

function slotType(type: ValueType): Parameters<IrFunctionBuilder["declareSlot"]>[1] {
  return isReference(type) ? { kind: "externref" } : { kind: type === "bool" ? "i32" : "f64" };
}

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
