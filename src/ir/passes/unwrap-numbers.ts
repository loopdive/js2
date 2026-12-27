// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Keeps a number that was known to be one as a number (#9569). Where both arms of an `if` hand on numbers in general
 * values, or every write to a local variable does, the `if` and the variable get the numbers themselves:
 *
 *     c ? box(a) : box(b)   →   box(c ? a : b)
 *
 * `split-numbers.ts` does the same for a value that may be a number, and has to keep both forms.
 */
import { leastFixpoint } from "../analysis/least-fixpoint.js";
import { isNumberBox, isOpenJoin, slotAccesses, slotOf } from "../analysis/number-homes.js";
import { isPlainCarrier, suspendsFunction } from "../core/node-questions.js";
import type { IrInstr, IrValueId } from "../nodes.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { mapArmValues, mapOperands, recastInstruction, rewriteInstructions } from "../packed/edits.js";
import { operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import type { PreparedValues } from "../program/prepared-value-flow.js";
import { F64, intrinsicOf, PackedNewValues } from "./new-values.js";

const IF = operation("if");
const SLOT_READ = operation("slot.read");
const SLOT_WRITE = operation("slot.write");

/** The `if`s, by their values, and the slots that get numbers. */
interface Homes {
  readonly joins: ReadonlySet<number>;
  readonly slots: ReadonlySet<number>;
}

/**
 * Selects the joins and the slots by the carriers that `values` knows, and answers what changes them. Folding tests in
 * between changes only predicates, and the new values come after the ones that it adds.
 */
export function unwrapNumbers(values: PreparedValues): ((packed: PackedFunction) => boolean) | undefined {
  if (suspendsFunction(values.fn)) return undefined;
  const homes = knownNumbers(values);
  return homes.joins.size === 0 && homes.slots.size === 0 ? undefined : (packed) => new Unwrapping(packed, homes).run();
}

class Unwrapping {
  readonly #fresh: PackedNewValues;

  constructor(
    private readonly packed: PackedFunction,
    private readonly homes: Homes,
  ) {
    this.#fresh = new PackedNewValues(packed);
  }

  run(): true {
    const { packed, homes } = this;
    rewriteInstructions(packed, (instr, out) => this.#rewrite(instr, out));
    const slots = packed.fn.slots?.map((slot) =>
      homes.slots.has(slot.index) ? { ...slot, type: { kind: "f64" } as const } : slot,
    );
    if (slots) packed.fn = { ...packed.fn, slots };
    return true;
  }

  #rewrite(instr: number, out: BufferWriter): void {
    const { packed, homes } = this;
    const does = packed.operationOf(instr);
    if (does === IF && homes.joins.has(packed.result[instr]!)) {
      mapArmValues(packed, instr, (value, arm) => this.#unbox(value, instr, arm));
      this.#emitBoxed(instr, out);
    } else if (does === SLOT_READ && homes.slots.has(slotOf(packed, instr))) this.#emitBoxed(instr, out);
    else {
      if (does === SLOT_WRITE && homes.slots.has(slotOf(packed, instr)))
        mapOperands(packed, instr, (value) => this.#unbox(value, instr, out));
      out.add(instr);
    }
  }

  /** The number in `value`, which `user` takes, is taken out at the end of `out`. */
  #unbox(value: IrValueId, user: number, out: BufferWriter): IrValueId {
    return this.#fresh.intrinsic("js.number.unbox", value, this.packed.sources[user]!, out);
  }

  /** Emits `instr`, whose answer is a number now, and what it answered before. */
  #emitBoxed(instr: number, out: BufferWriter): void {
    const { packed } = this;
    const source = packed.sources[instr]!;
    const [number, carrier] = [this.#fresh.next(), packed.result[instr]! as IrValueId];
    recastInstruction(packed, instr, { ...source, resultType: F64 } as IrInstr);
    packed.result[instr] = number;
    out.add(instr);
    out.push(intrinsicOf("js.number.box", number, carrier, source));
  }
}

/** The `if`s and the slots that hold nothing but numbers, of which at least one was in a box. */
function knownNumbers({ fn, types, kindsOf, definitions }: PreparedValues): Homes {
  const packed = readingOf(fn);
  const isNumber = (value: number) => {
    const kinds = isPlainCarrier(types.get(value as IrValueId)) ? kindsOf(value as IrValueId) : [];
    return kinds.length === 1 && kinds[0] === "number";
  };
  /** The values of the arms of each join. */
  const joins = new Map<number, readonly [number, number]>();
  for (const instr of packed.inOrder()) {
    if (packed.operationOf(instr) !== IF || packed.alloc[instr] !== NONE) continue;
    const [result, then, otherwise] = [packed.result[instr]!, packed.operandOf(instr, 1), packed.operandOf(instr, 2)];
    if (isNumber(result) && isNumber(then) && isNumber(otherwise) && isOpenJoin(packed, instr))
      joins.set(result, [then, otherwise]);
  }
  const { slots, reads, writes } = slotAccesses(packed);
  for (const { slot, value } of writes) if (!isNumber(value)) slots.delete(slot);
  for (const [value, slot] of reads) if (!isNumber(value)) slots.delete(slot);
  // One question for both, as they hand values to each other: a join goes by its value, a slot by a negative number.
  const slotKey = (slot: number): number => -1 - slot;
  const takesBox = leastFixpoint((home: number): boolean => {
    const values = joins.get(home) ?? writes.filter(({ slot }) => slotKey(slot) === home).map(({ value }) => value);
    return values.some((value) => {
      const from = definitions.get(value as IrValueId);
      if (from === undefined) return false;
      if (isNumberBox(from)) return true;
      return from.kind === "slot.read" ? takesBox(slotKey(from.slotIndex)) : joins.has(value) && takesBox(value);
    });
  });
  for (const value of joins.keys()) if (!takesBox(value)) joins.delete(value);
  for (const slot of slots) if (!takesBox(slotKey(slot))) slots.delete(slot);
  return { joins: new Set(joins.keys()), slots };
}
