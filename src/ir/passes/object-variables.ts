// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10696) `color = add(color, more)`: a variable that only ever holds new objects of one class, each handed to it alone,
 * holds their fields instead. No code changes an object once it is in the variable, so that every read can make an equal
 * one. `scalar-instances.ts` then removes those too, except where the function returns one.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { isView } from "../core/node-questions.js";
import {
  asValueId,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrClassNew,
  type IrInstrSlotWrite,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { readSlot, writeSlot } from "../core/statements.js";
import type { IrClassShape, IrType } from "../core/types.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE } from "../packed/packed-function.js";
import { placesOf } from "../packed/places.js";
import { readingOf } from "../packed/reading.js";
import { equalObject, type View, viewsAgain } from "./equal-objects.js";
import { rewriteBlocks } from "./rewriting.js";
import { isPlainCreation, usesOfInstance } from "./instance-uses.js";

export interface ObjectVariable {
  readonly slotIndex: number;
  /** The value of the first write. */
  readonly first: IrValueId;
  readonly shape: IrClassShape;
  /** The objects that are written to it. */
  readonly objects: readonly IrValueId[];
  /** What holds one of the objects, before the write or after a read. */
  readonly holders: ReadonlySet<IrValueId>;
  /** The uses that need more than to read a field, but for the return of the function. */
  readonly others: readonly IrInstr[];
}

type ShapeOf = (value: IrValueId) => IrClassShape | undefined;

interface Accesses {
  readonly writes: IrInstrSlotWrite[];
  readonly reads: IrInstr[];
}

/** The variables of `fn` that hold new objects, where `shapeOf` tells the class of a value that is one. */
export function objectVariables(fn: IrFunction, shapeOf: ShapeOf): readonly ObjectVariable[] {
  const [block, more] = fn.blocks;
  if (!fn.slots?.length || more) return [];
  const accesses = fn.slots.map((): Accesses => ({ writes: [], reads: [] }));
  for (const root of block!.instrs)
    forEachInstrDeep(root, (instr) => {
      if (instr.kind === "slot.write") accesses[instr.slotIndex]!.writes.push(instr);
      else if (instr.kind === "slot.read") accesses[instr.slotIndex]!.reads.push(instr);
    });
  const holdsObjects = ({ writes, reads }: Accesses) =>
    reads.length > 0 && writes.length > 0 && writes.every(({ value }) => shapeOf(objectBehind(fn, value)));
  if (!accesses.some(holdsObjects)) return [];
  const places = codePlacesOf(fn);
  const topLevel = new Set<IrInstr>(block!.instrs);
  return accesses.flatMap((access, slotIndex) => {
    if (!holdsObjects(access)) return [];
    const [first] = access.writes;
    const isSetFirst =
      topLevel.has(first!) && access.reads.every((read) => places.orderOf(read) > places.orderOf(first!));
    const variable = isSetFirst && variableOf(fn, access, shapeOf, places);
    return variable ? [{ slotIndex, first: first!.value, ...variable }] : [];
  });
}

function variableOf(
  fn: IrFunction,
  { writes, reads }: Accesses,
  shapeOf: ShapeOf,
  places: CodePlaces,
): Omit<ObjectVariable, "slotIndex" | "first"> | undefined {
  const objects = writes.map(({ value }) => objectBehind(fn, value));
  const shape = shapeOf(objects[0]!)!;
  if (!objects.every((object) => shapeOf(object)!.classId === shape.classId)) return undefined;
  const holders = new Set<IrValueId>();
  const others: IrInstr[] = [];
  for (const [index, object] of objects.entries()) {
    const write = writes[index]!;
    // A parameter holds it from the start.
    const made = definitionsOf(fn).get(object);
    const uses = usesOfInstance(object, shape, fn);
    // An object from outside of the loop is still in the variable when the next pass changes it.
    if ((made ? places.loopOf(made) : NONE) !== places.loopOf(write)) return undefined;
    // The condition of a `do … while` stands in front of the body and runs after it.
    const isBetween = (use: IrInstr) =>
      (!made || places.orderOf(made) < places.orderOf(use)) && places.orderOf(use) < places.orderOf(write);
    const rest = uses.others.filter((use) => use !== write);
    if (![...uses.changes, ...rest].every(isBetween)) return undefined;
    others.push(...rest);
    for (const holder of uses.holders) holders.add(holder);
  }
  for (const read of reads) {
    const uses = usesOfInstance(read.result!, shape, fn);
    others.push(...uses.changes, ...uses.others);
    for (const holder of uses.holders) holders.add(holder);
  }
  return { shape, objects, holders, others };
}

interface CodePlaces {
  /** The place among the instructions of `fn`: in one pass of a loop, what runs later is behind, but for `do … while`. */
  orderOf(instr: IrInstr): number;
  /** The innermost loop around it, by its row. */
  loopOf(instr: IrInstr): number;
}

function codePlacesOf(fn: IrFunction): CodePlaces {
  const packed = readingOf(fn);
  const { rows, order, around } = placesOf(packed);
  const rowOf = new Map<IrInstr, number>();
  for (const row of rows) rowOf.set(packed.sources[row]!, row);
  return {
    orderOf: (instr) => order[rowOf.get(instr)!]!,
    loopOf: (instr) => {
      let loop = around[rowOf.get(instr)!]!;
      while (loop !== NONE && !(packed.flagsOf(loop) & Part.isLoop)) loop = around[loop]!;
      return loop;
    },
  };
}

/** The views from the object on that lead to `value`. */
function viewsTo(fn: IrFunction, value: IrValueId): readonly View[] {
  const view = definitionsOf(fn).get(value);
  return isView(view) ? [...viewsTo(fn, view.value), view] : [];
}

function objectBehind(fn: IrFunction, value: IrValueId): IrValueId {
  const view = definitionsOf(fn).get(value);
  return isView(view) ? objectBehind(fn, view.value) : value;
}

/** `fn` with slots for the fields in the place of such variables; the same reference if there is none. */
export function withoutObjectVariables(fn: IrFunction, registry?: AllocSiteRegistry): IrFunction {
  const definitions = definitionsOf(fn);
  const shapeOf: ShapeOf = (value) => {
    const made = definitions.get(value);
    return made?.kind === "class.new" && isPlainCreation(made, fn) ? made.shape : undefined;
  };
  const slots: IrSlotDef[] = [...(fn.slots ?? [])];
  /** By the slot of the variable: the value of its first write, and the slots of the fields. */
  const split = new Map<number, { readonly first: IrValueId; readonly fields: readonly FieldSlot[] }>();
  for (const { slotIndex, first, shape, others } of objectVariables(fn, shapeOf)) {
    const fields = others.length === 0 ? fieldSlotsOf(shape, slots) : undefined;
    if (fields) split.set(slotIndex, { first, fields });
  }
  if (split.size === 0) return fn;
  let next = fn.valueCount;
  const fresh = () => asValueId(next++);
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const variable = instr.kind === "slot.write" || instr.kind === "slot.read" ? split.get(instr.slotIndex) : undefined;
    if (!variable) return void out.push(instr);
    const { first, fields } = variable;
    if (instr.kind === "slot.write") {
      const value = objectBehind(fn, instr.value);
      for (const { name, type, slotIndex } of fields) {
        const result = fresh();
        out.push({ kind: "class.get", value, fieldName: name, result, resultType: type }, writeSlot(slotIndex, result));
      }
      return;
    }
    const model = objectBehind(fn, first);
    const reads = fields.map(({ type, slotIndex }) => readSlot(slotIndex, fresh(), type));
    const { instrs, object } = equalObject(definitions.get(model) as IrInstrClassNew, reads, fresh(), registry);
    instrs.push(...viewsAgain(viewsTo(fn, first), new Map([[model, object]]), fresh));
    out.push(...instrs.slice(0, -1), { ...instrs.at(-1)!, result: instr.result } as IrInstr);
  });
  return { ...fn, blocks, slots, valueCount: next };
}

interface FieldSlot {
  readonly name: string;
  readonly type: IrType;
  readonly slotIndex: number;
}

/** Adds to `slots` one for each field of `shape`; undefined where a slot cannot hold one. */
function fieldSlotsOf({ fields }: IrClassShape, slots: IrSlotDef[]): readonly FieldSlot[] | undefined {
  if (!fields.every(({ type }) => type.kind === "val")) return undefined;
  return fields.map(({ name, type }) => {
    const { val, typeRef } = type as IrType & { kind: "val" };
    slots.push({ index: slots.length, name, type: val, typeRef });
    return { name, type, slotIndex: slots.length - 1 };
  });
}
