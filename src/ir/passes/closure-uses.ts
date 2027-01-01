// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10433) Which bindings of local declarations live only to carry the environment of a direct call? */
import { instructionsUsing } from "../analysis/function-uses.js";
import { namedBy } from "../analysis/known-callers.js";
import { calledUnit } from "../analysis/parameter-guesses.js";
import {
  forEachBodyInstruction,
  initializesFunction,
  isPlainCarrier,
  isView,
  matchesLiftedSignature,
  suspendsFunction,
} from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrCall, IrInstrClosureNew, IrInstrRefCellSet, IrValueId } from "../nodes.js";
import type { IrUnitId } from "../identity.js";
import { usersIn } from "../packed/reading.js";
import { preparedIrDataMismatch } from "../program/data.js";

export interface Capture {
  readonly make: IrInstrClosureNew;
  readonly body: IrFunction;
}

/** One edge per captured cell. A nested edge can carry a value only when
 * the first closure already received that value. */
export interface CellEdge extends Capture {
  readonly owner: IrFunction;
  readonly first: IrInstrClosureNew;
  readonly cell: IrValueId;
}

interface Declaration {
  readonly make: IrInstrClosureNew;
  readonly store: IrInstrRefCellSet;
  readonly cell: IrValueId;
}

/** Passing the same function again as an argument can expose its identity inside the call. */
function onlyAsSelf(user: IrInstr, id: IrValueId): user is IrInstrCall {
  return user.kind === "call" && user.args[0] === id && user.args.lastIndexOf(id) === 0;
}

/** Whether `instr` only prepares what declarations at the start of a function store. */
export const preparesDeclarations = (instr: IrInstr): boolean =>
  instr.kind === "const" ||
  instr.kind === "string.const" ||
  instr.kind === "closure.cap" ||
  (instr.kind === "intrinsic" && instr.id === "js.value.undefined") ||
  initializesFunction(instr);

/** Stop before any code can observe a cell, including through a callback. Only fresh local cells participate. */
export function declarationsAtEntry(fn: IrFunction): Declaration[] {
  const declarations: Declaration[] = [];
  if (suspendsFunction(fn) || fn.asyncRuntime) return declarations;
  const entry = fn.blocks[0]!.instrs;
  const first = entry.findIndex((i) => i.kind === "refcell.new");
  if (first === -1) return declarations;
  const cells = new Set<IrValueId>();
  const made = new Map<IrValueId, IrInstrClosureNew>();
  for (let index = first; index < entry.length; index++) {
    const i = entry[index]!;
    if (i.kind === "closure.new") made.set(i.result!, i);
    else if (i.kind === "refcell.new") {
      if (i.resultType?.kind === "boxed" && isPlainCarrier(i.resultType.inner)) cells.add(i.result!);
    } else if (i.kind === "coerce.to_externref") {
      const make = made.get(i.value);
      if (make) made.set(i.result!, make);
    } else if (i.kind === "refcell.set") {
      const make = made.get(i.value);
      if (make && cells.has(i.cell)) declarations.push({ make, store: i, cell: i.cell });
    } else if (!preparesDeclarations(i)) break;
  }
  return declarations;
}

function bodyUses(fn: IrFunction, creation: IrInstrClosureNew | undefined | null) {
  const readers = instructionsUsing(fn);
  const { isPassedOn } = usersIn(fn);
  const self = fn.params[0]?.value;
  const captures = new Map<IrValueId, IrValueId[]>();
  // A new layout must never hide an invalid allocation from the later projection checks.
  const layout = fn.closureSubtype;
  if (
    !creation ||
    creation.alloc === undefined ||
    !layout ||
    self === undefined ||
    isPassedOn[self] ||
    creation.captures.length !== creation.captureFieldTypes.length ||
    preparedIrDataMismatch(layout.signature, creation.signature) !== undefined ||
    preparedIrDataMismatch(layout.captureFieldTypes, creation.captureFieldTypes) !== undefined
  )
    return { readers, isPassedOn, captures, closed: false };
  let closed = true;
  for (const i of readers(self)) {
    if (i.kind !== "closure.cap" || i.index >= creation.captures.length) {
      closed = false;
      break;
    }
    const parent = creation.captures[i.index]!;
    const values = captures.get(parent) ?? [];
    values.push(i.result!);
    captures.set(parent, values);
  }
  return { readers, isPassedOn, captures, closed };
}

/** A read of an immutable cell may publish the function. Such a cell pins an environment but cannot be folded. */
export interface LocalFunction extends Declaration {
  readonly body: IrFunction;
  readonly privateCalls: boolean;
  readonly edges: readonly CellEdge[];
  /** The values that reads of the cell answer, by the functions with the reads. */
  readonly reads: ReadonlyMap<IrFunction, readonly IrValueId[]>;
  readonly retainedBy: ReadonlySet<IrUnitId>;
  readonly metadata: ReadonlySet<IrInstr>;
}

/** The unit that one is a version of. */
export type OriginOf = (unit: IrUnitId) => IrUnitId | undefined;

export class ClosureUses {
  readonly #bodies = new Map<IrUnitId, IrFunction>();
  readonly #calls = new Map<IrUnitId, number>();
  readonly #creations = new Map<IrUnitId, IrInstrClosureNew | null>();
  /** (#10748) The bodies with versions that read the same environment. */
  readonly #versioned = new Set<IrUnitId>();
  /** The environments of called bodies that no closure names, and that are no versions. Any of that layout can be one. */
  readonly #unnamed: NonNullable<IrFunction["closureSubtype"]>[] = [];
  readonly #uses = new Map<IrFunction, ReturnType<typeof bodyUses>>();

  constructor(functions: readonly IrFunction[], originOf: OriginOf) {
    for (const fn of functions) {
      this.#bodies.set(fn.unitId, fn);
      forEachBodyInstruction(fn, (i) => {
        if (i.kind === "closure.cap" && i.self !== fn.params[0]?.value) this.#creations.set(fn.unitId, null);
        const binding = namedBy(i)?.binding;
        if (binding?.kind !== "unit") return;
        const id = binding.unitId;
        if (i.kind === "closure.new") this.#creations.set(id, this.#creations.has(id) ? null : i);
        else this.#calls.set(id, i.kind === "call" ? (this.#calls.get(id) ?? 0) + 1 : Infinity);
      });
    }
    for (const { closureSubtype, unitId } of functions) {
      if (!closureSubtype || this.#creations.has(unitId) || !this.#calls.has(unitId)) continue;
      let origin = originOf(unitId);
      if (origin === undefined) this.#unnamed.push(closureSubtype);
      for (; origin !== undefined; origin = originOf(origin)) this.#versioned.add(origin);
    }
  }

  #of(fn: IrFunction) {
    const uses = this.#uses.get(fn) ?? bodyUses(fn, this.#creations.get(fn.unitId));
    this.#uses.set(fn, uses);
    return uses;
  }

  /** When two sites make the same body, the same capture index can denote two different cells. */
  #body(make: IrInstrClosureNew): IrFunction | undefined {
    const ref = make.liftedFunc.binding;
    if (ref.kind !== "unit" || this.#creations.get(ref.unitId) !== make) return undefined;
    // A new layout would have to reach the versions as well.
    if (this.#versioned.has(ref.unitId)) return undefined;
    const body = this.#bodies.get(ref.unitId);
    if (!body?.closureSubtype || body.exported || suspendsFunction(body) || body.asyncRuntime) return undefined;
    if (
      body.realmOfParameter !== undefined ||
      make.prototypeMethod !== undefined ||
      make.hostOneShot ||
      make.domCallbackAuthority
    )
      return undefined;
    const { closureSubtype } = body;
    if (this.#unnamed.some((layout) => preparedIrDataMismatch(layout, closureSubtype) === undefined)) return undefined;
    return matchesLiftedSignature(body, make.signature) ? body : undefined;
  }

  inspect(owner: IrFunction, decl: Declaration): LocalFunction | undefined {
    const body = this.#body(decl.make);
    if (!body) return undefined;
    const uses = this.#of(body);
    const metadata = new Set<IrInstr>();
    const calls = new Set<IrInstr>();
    const edges: CellEdge[] = [];
    const reads = new Map<IrFunction, IrValueId[]>();

    const direct = (user: IrInstr, id: IrValueId) => {
      if (
        !onlyAsSelf(user, id) ||
        user.sharedMethodArity !== undefined ||
        user.prototypeMethod !== undefined ||
        calledUnit(user) !== body.unitId
      )
        return false;
      calls.add(user);
      return true;
    };
    let privateCalls =
      uses.closed &&
      this.#views(owner, decl.make.result!, (user, value) => {
        if (user === decl.store) return true;
        if (!onlyAsSelf(user, value) || user.result !== null || !initializesFunction(user)) return false;
        metadata.add(user);
        return true;
      });
    if (
      !this.#reads(owner, decl, edges, (fn, value) => {
        reads.set(fn, [...(reads.get(fn) ?? []), value]);
        privateCalls &&= this.#views(fn, value, direct);
      })
    )
      return undefined;
    privateCalls &&= calls.size > 0 && calls.size === this.#calls.get(body.unitId);
    return {
      ...decl,
      body,
      privateCalls,
      metadata,
      edges,
      reads,
      retainedBy: new Set(edges.map((e) => e.body.unitId)),
    };
  }

  #views(fn: IrFunction, value: IrValueId, accept: (i: IrInstr, value: IrValueId) => boolean): boolean {
    const { readers, isPassedOn } = this.#of(fn);
    const pending = [value];
    for (const id of pending) {
      if (isPassedOn[id]) return false;
      for (const user of readers(id)) {
        if (isView(user)) pending.push(user.result!);
        else if (!accept(user, id)) return false;
      }
    }
    return true;
  }

  /** Follow the cell itself through all levels of captures, even when a sibling escapes to a later call. */
  #reads(
    owner: IrFunction,
    decl: Declaration,
    edges: CellEdge[],
    read: (fn: IrFunction, id: IrValueId) => void,
  ): boolean {
    const pending: [IrFunction, IrValueId, IrInstrClosureNew?][] = [[owner, decl.cell]];
    for (const [fn, cell, root] of pending) {
      const { readers, isPassedOn } = this.#of(fn);
      if (isPassedOn[cell]) return false;
      for (const user of new Set(readers(cell))) {
        if (user === decl.store) continue;
        if (user.kind === "refcell.get") read(fn, user.result!);
        else if (user.kind === "closure.new") {
          const child = this.#body(user);
          if (
            !child ||
            user.captures.some((id, i) => {
              if (id !== cell) return false;
              const field = user.captureFieldTypes[i];
              return field?.kind !== "boxed" || !isPlainCarrier(field.inner);
            })
          )
            return false;
          const first = root ?? user;
          edges.push({ owner: fn, make: user, body: child, cell, first });
          const { captures, closed } = this.#of(child);
          if (!closed) return false;
          for (const id of captures.get(cell) ?? []) pending.push([child, id, first]);
        } else return false;
      }
    }
    return true;
  }
}
