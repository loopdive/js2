// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10696) `color = add(color, more)`: a variable that only ever holds new objects of one class, each handed to it alone,
 * holds their fields instead. No code changes an object once it is in the variable, so that every read can make an equal
 * one. `scalar-instances.ts` then removes those too, except where the function returns one.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { isLoop, isView } from "../core/node-questions.js";
import {
  asValueId,
  forEachInstrDeep,
  nestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrClassNew,
  type IrInstrSlotWrite,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { readSlot, writeSlot } from "../core/statements.js";
import type { IrClassShape } from "../core/types.js";
import { equalObject, viewsAgain } from "./equal-objects.js";
import { rewriteBlocks } from "./rewriting.js";
import { isAnswered, isPlainCreation, usesOfInstance } from "./instance-uses.js";

export interface ObjectVariable {
  readonly slotIndex: number;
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
  const places = placesOf(fn);
  const topLevel = new Set<IrInstr>(block!.instrs);
  return accesses.flatMap((access, slotIndex) => {
    if (!holdsObjects(access)) return [];
    const [first] = access.writes;
    const isSetFirst =
      topLevel.has(first!) && access.reads.every((read) => places.get(read)!.order > places.get(first!)!.order);
    const variable = isSetFirst && variableOf(fn, access, shapeOf, places);
    return variable ? [{ slotIndex, ...variable }] : [];
  });
}

function variableOf(
  fn: IrFunction,
  { writes, reads }: Accesses,
  shapeOf: ShapeOf,
  places: ReadonlyMap<IrInstr, CodePlace>,
): Omit<ObjectVariable, "slotIndex"> | undefined {
  const objects = writes.map(({ value }) => objectBehind(fn, value));
  const shape = shapeOf(objects[0]!)!;
  if (!objects.every((object) => shapeOf(object)!.classId === shape.classId)) return undefined;
  const holders = new Set<IrValueId>();
  const others: IrInstr[] = [];
  for (const [index, object] of objects.entries()) {
    const made = places.get(definitionsOf(fn).get(object)!) ?? AT_THE_START;
    const write = places.get(writes[index]!)!;
    const uses = usesOfInstance(object, shape, fn);
    // An object from outside of the loop is still in the variable when the next pass changes it.
    if (made.loop !== write.loop || isAnswered(uses.holders, fn)) return undefined;
    const isBetween = (use: IrInstr) => {
      const { order } = places.get(use)!;
      return made.order < order && order < write.order;
    };
    const rest = uses.others.filter((use) => use !== writes[index]);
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

interface CodePlace {
  /** The place in the order in which the instructions of one pass run. */
  readonly order: number;
  /** The innermost loop around it. */
  readonly loop: IrInstr | undefined;
}

/** Where an object is that a parameter holds. */
const AT_THE_START: CodePlace = { order: -1, loop: undefined };

function placesOf(fn: IrFunction): ReadonlyMap<IrInstr, CodePlace> {
  const places = new Map<IrInstr, CodePlace>();
  const visit = (buffer: readonly IrInstr[], loop: IrInstr | undefined): void => {
    for (const instr of buffer) {
      for (const nested of nestedBuffers(instr)) visit(nested, isLoop(instr) ? instr : loop);
      places.set(instr, { order: places.size, loop });
    }
  };
  for (const { instrs } of fn.blocks) visit(instrs, undefined);
  return places;
}

/** The views from the object on that lead to `value`. */
function viewsTo(fn: IrFunction, value: IrValueId): readonly IrInstr[] {
  const view = definitionsOf(fn).get(value);
  return isView(view) ? [...viewsTo(fn, view.value), view] : [];
}

function objectBehind(fn: IrFunction, value: IrValueId): IrValueId {
  const view = definitionsOf(fn).get(value);
  return isView(view) ? objectBehind(fn, view.value) : value;
}

/** `fn` with slots for the fields in the place of one such variable; the same reference if there is none. */
export function withoutObjectVariable(fn: IrFunction, registry?: AllocSiteRegistry): IrFunction {
  const definitions = definitionsOf(fn);
  const shapeOf: ShapeOf = (value) => {
    const made = definitions.get(value);
    return made?.kind === "class.new" && isPlainCreation(made, fn) ? made.shape : undefined;
  };
  const variable = objectVariables(fn, shapeOf).find(
    ({ others, shape }) => others.length === 0 && shape.fields.every(({ type }) => type.kind === "val"),
  );
  if (!variable) return fn;
  const { shape, slotIndex } = variable;
  let next = fn.valueCount;
  const fresh = () => asValueId(next++);
  const slots: IrSlotDef[] = [...fn.slots!];
  const slotOfField = new Map<string, number>();
  for (const { name, type } of shape.fields) {
    if (type.kind !== "val") continue;
    slotOfField.set(name, slots.length);
    slots.push({ index: slots.length, name, type: type.val, typeRef: type.typeRef });
  }
  let written: IrInstrSlotWrite | undefined;
  const blocks = rewriteBlocks(fn, (instr, out) => {
    if (instr.kind === "slot.write" && instr.slotIndex === slotIndex) {
      written ??= instr;
      const value = objectBehind(fn, instr.value);
      for (const { name, type } of shape.fields) {
        const result = fresh();
        out.push({ kind: "class.get", value, fieldName: name, result, resultType: type });
        out.push(writeSlot(slotOfField.get(name)!, result));
      }
    } else if (instr.kind === "slot.read" && instr.slotIndex === slotIndex) {
      const model = objectBehind(fn, written!.value);
      const { instrs, object } = equalObject(
        definitions.get(model) as IrInstrClassNew,
        ({ name, type }) => readSlot(slotOfField.get(name)!, fresh(), type),
        fresh(),
        registry,
      );
      instrs.push(...viewsAgain(viewsTo(fn, written!.value), new Map([[model, object]]), fresh));
      out.push(...instrs.slice(0, -1), { ...instrs.at(-1)!, result: instr.result } as IrInstr);
    } else out.push(instr);
  });
  return { ...fn, blocks, slots, valueCount: next };
}
