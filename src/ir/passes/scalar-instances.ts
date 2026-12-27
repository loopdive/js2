// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9936) An instance that never leaves its function is not created: its fields become values and slots. This is for the
 * structs of `class.new` what `scalar-records.ts` is for objects with a property table.
 *
 * An instance qualifies if every use of it is one that {@link isFieldUse} lists. Any other use keeps the instance, so
 * that list is the whole proof: what can hand the instance on, compare it or run code with it is not in the list.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { usesOf } from "../analysis/function-uses.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import { isKindQuestion, suspendsFunction } from "../core/node-questions.js";
import {
  directUses,
  mapArray,
  type IrFunction,
  type IrInstr,
  type IrInstrClassNew,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { irTypeEquals, type IrClassShape } from "../core/types.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { foldInstanceTests, isOrExtends } from "./fold-instance-tests.js";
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
  const definitions = definitionsOf(fn);
  const prototype = definitions.get(args[0]!);
  // With a target it runs a constructor. Without a prototype it stands for undefined (`sealed-values.ts`).
  if (target || shape.fields.length !== args.length || prototype?.kind === "const") return undefined;
  const { users, passedOn } = usesOf(fn);
  const holders = new Set([creation.result!]);
  const uses: IrInstr[] = [];
  // The set grows while it is walked.
  for (const holder of holders) {
    if (passedOn.has(holder)) return undefined;
    for (const user of users.get(holder) ?? []) {
      if (user.kind === "coerce.to_externref" || isCastWithin(shape, user)) holders.add(user.result!);
      else uses.push(user);
    }
  }
  return uses.every((use) => isFieldUse(use, creation, holders, fn)) ? holders : undefined;
}

/** Whether the cast gives a reference to an instance of `shape`, and not a trap. */
function isCastWithin(shape: IrClassShape, { kind, resultType: type }: IrInstr): boolean {
  if (kind !== "coerce.from_externref") return false;
  if (type?.kind === "class") return isOrExtends(shape, type.shape.classId);
  const named = type?.kind === "val" ? type.typeRef?.binding : undefined;
  return named?.kind === "class" && isOrExtends(shape, named.classId);
}

function isFieldUse(
  use: IrInstr,
  { shape, args }: IrInstrClassNew,
  holders: ReadonlySet<IrValueId>,
  fn: IrFunction,
): boolean {
  if (use.kind !== "class.get" && use.kind !== "class.set") return isKindQuestion(use);
  const index = shape.fields.findIndex(({ name }) => name === use.fieldName);
  const type = shape.fields[index]?.type;
  if (!type) return false;
  if (use.kind === "class.set") return type.kind === "val" && !holders.has(use.newValue);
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
  const { users } = usesOf(fn);
  const written = new Set<string>();
  for (const holder of holders)
    for (const use of users.get(holder) ?? []) if (use.kind === "class.set") written.add(use.fieldName);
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
  const store = (slotIndex: number, value: IrValueId): IrInstr => ({
    kind: "slot.write",
    slotIndex,
    value,
    result: null,
    resultType: null,
  });
  const rewritten = rewriteBlocks(fn, (original, out) => {
    const instr = renameDirectOperands(original, renamed);
    const { result, resultType } = instr;
    if (result !== null && gone.has(result)) {
      if (instr.kind !== "class.new") return;
      const fields = [...gone.get(result)!.values()];
      fields.forEach(
        ({ slotIndex }, index) => slotIndex !== undefined && out.push(store(slotIndex, instr.args[index]!)),
      );
    } else if (instr.kind === "class.get" && gone.has(instr.value)) {
      const { slotIndex, value } = gone.get(instr.value)!.get(instr.fieldName)!;
      if (slotIndex === undefined) renamed.set(result!, renamed.get(value) ?? value);
      else out.push({ kind: "slot.read", slotIndex, result, resultType });
    } else if (instr.kind === "class.set" && gone.has(instr.value))
      out.push(store(gone.get(instr.value)!.get(instr.fieldName)!.slotIndex!, instr.newValue));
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
