// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9936) An instance that never leaves its function is not created: its fields become values and slots. This is for the
 * structs of `class.new` what `scalar-records.ts` is for objects with a property table.
 *
 * An instance qualifies if every use of it is one that {@link isFieldUse} lists. Any other use keeps the instance, so
 * that list is the whole proof: what can hand the instance on, compare it or run code with it is not in the list.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { instructionsUsing } from "../analysis/function-uses.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import { isA, isKindQuestion, suspendsFunction } from "../core/node-questions.js";
import {
  directUses,
  mapArray,
  type IrFunction,
  type IrInstr,
  type IrInstrClassNew,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { readSlot, writeSlot } from "../core/statements.js";
import { irTypeEquals, type IrClassShape } from "../core/types.js";
import { usersIn } from "../packed/reading.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { foldInstanceTests } from "./fold-instance-tests.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";
import { rewriteBlocks } from "./rewriting.js";

/** Where a field of an instance that is gone has its value: in a slot if the program stores to it. */
interface Field {
  readonly value: IrValueId;
  readonly slotIndex?: number;
}

type Fields = ReadonlyMap<string, Field>;

/** `fn` without its local instances and the tests they answer; the same reference if there is nothing to do. */
export function scalarizeInstances(fn: IrFunction, registry?: AllocSiteRegistry): IrFunction {
  if (suspendsFunction(fn)) return fn;
  const folded = foldInstanceTests(fn);
  const slots = [...(fn.slots ?? [])];
  /** The fields of the instances that go, by each value that holds one. */
  const gone = new Map<IrValueId, Fields>();
  for (const creation of definitionsOf(folded).values()) {
    const holders = creation.kind === "class.new" ? localHolders(creation, folded) : undefined;
    if (!holders) continue;
    const fields = fieldsOf(creation as IrInstrClassNew, holders, folded, slots);
    for (const holder of holders) gone.set(holder, fields);
    retireAllocsIn(creation, registry);
  }
  return gone.size > 0 ? withoutInstances(folded, gone, slots) : folded;
}

/** The values that hold the instance, or undefined where a use of one needs it. */
function localHolders(creation: IrInstrClassNew, fn: IrFunction): ReadonlySet<IrValueId> | undefined {
  const { shape, target, args } = creation;
  const prototype = definitionsOf(fn).get(args[0]!);
  // With a target it runs a constructor. Without a prototype it stands for undefined (`sealed-values.ts`).
  if (target || (prototype?.kind === "const" && prototype.value.kind === "null")) return undefined;
  const usersOf = instructionsUsing(fn);
  const { isPassedOn } = usersIn(fn);
  const holders = new Set([creation.result!]);
  const uses: IrInstr[] = [];
  // The set grows while it is walked.
  for (const holder of holders) {
    if (isPassedOn[holder]) return undefined;
    for (const user of usersOf(holder)) {
      if (user.kind === "coerce.to_externref" || isCastWithin(shape, user)) holders.add(user.result!);
      else uses.push(user);
    }
  }
  return uses.every((use) => isFieldUse(use, creation, holders, fn)) ? holders : undefined;
}

/** Whether the cast gives a reference to an instance of `shape`, and not a trap. */
function isCastWithin(shape: IrClassShape, { kind, resultType: type }: IrInstr): boolean {
  if (kind !== "coerce.from_externref") return false;
  if (type?.kind === "class") return isA(shape, type.shape.classId);
  const named = type?.kind === "val" ? type.typeRef?.binding : undefined;
  return named?.kind === "class" && isA(shape, named.classId);
}

function isFieldUse(
  use: IrInstr,
  { shape, args }: IrInstrClassNew,
  holders: ReadonlySet<IrValueId>,
  fn: IrFunction,
): boolean {
  if (use.kind !== "class.get" && use.kind !== "class.set") return isKindQuestion(use);
  // Then another object keeps it.
  if (use.kind === "class.set" && holders.has(use.newValue)) return false;
  const index = shape.fields.findIndex(({ name }) => name === use.fieldName);
  // A slot has a `val` type, so a store to a string or an array keeps the instance.
  if (use.kind === "class.set") return shape.fields[index]!.type.kind === "val";
  const given = irValueTypes(fn).get(args[index]!);
  return given !== undefined && irTypeEquals(given, use.resultType!);
}

/** Adds to `slots` one for each field that is written. */
function fieldsOf(
  { shape, args }: IrInstrClassNew,
  holders: ReadonlySet<IrValueId>,
  fn: IrFunction,
  slots: IrSlotDef[],
): Fields {
  const usersOf = instructionsUsing(fn);
  const written = new Set<string>();
  for (const holder of holders)
    for (const use of usersOf(holder)) if (use.kind === "class.set") written.add(use.fieldName);
  return new Map(
    shape.fields.map(({ name, type }, index) => {
      const value = args[index]!;
      if (type.kind !== "val" || !written.has(name)) return [name, { value }];
      const slotIndex = slots.length;
      slots.push({ index: slotIndex, name, type: type.val, typeRef: type.typeRef });
      return [name, { value, slotIndex }];
    }),
  );
}

function withoutInstances(
  fn: IrFunction,
  gone: ReadonlyMap<IrValueId, Fields>,
  slots: readonly IrSlotDef[],
): IrFunction {
  /** What stands for a read. A field's own value was renamed before: its definition precedes the instance. */
  const renamed = new Map<IrValueId, IrValueId>();
  const rewritten = rewriteBlocks(fn, (original, out) => {
    const instr = renameDirectOperands(original, renamed);
    const { result, resultType } = instr;
    if (result !== null && gone.has(result)) {
      if (instr.kind !== "class.new") return;
      const fields = [...gone.get(result)!.values()];
      fields.forEach(
        ({ slotIndex }, index) => slotIndex !== undefined && out.push(writeSlot(slotIndex, instr.args[index]!)),
      );
    } else if (instr.kind === "class.get" && gone.has(instr.value)) {
      const { slotIndex, value } = gone.get(instr.value)!.get(instr.fieldName)!;
      if (slotIndex === undefined) renamed.set(result!, renamed.get(value) ?? value);
      else out.push(readSlot(slotIndex, result!, resultType!));
    } else if (instr.kind === "class.set" && gone.has(instr.value))
      out.push(writeSlot(gone.get(instr.value)!.get(instr.fieldName)!.slotIndex!, instr.newValue));
    else if (isKindQuestion(instr) && directUses(instr).some((value) => gone.has(value)))
      out.push({ kind: "const", value: { kind: "i32", value: 0 }, result, resultType });
    else out.push(instr);
  });
  const blocks = mapArray(rewritten, (block) => {
    const terminator = renameTerminatorOperands(block.terminator, renamed);
    return terminator === block.terminator ? block : { ...block, terminator };
  });
  return { ...fn, blocks, ...(slots.length > 0 && { slots }) };
}
