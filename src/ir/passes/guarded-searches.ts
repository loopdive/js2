// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A string test in the same list on the same SSA value always takes the same arm. Keep a search
 * position from that arm for later searches. The other arms may call user code and stay separate. */
import { isPlainCarrier, suspendsFunction } from "../core/node-questions.js";
import type { IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import { readSlot, writeSlot } from "../core/statements.js";
import type { Definitions } from "../analysis/speculation.js";
import { definitionsIn } from "../packed/definitions.js";
import { changeFunction, replaceInstruction, rewriteInstructions } from "../packed/edits.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import type { Places } from "../packed/places.js";
import { I32 } from "./new-values.js";

function textOf(defs: Definitions, id: IrValueId): IrValueId {
  const box = defs.get(id);
  return box?.kind === "coerce.to_externref" && !box.frameView ? box.value : id;
}

/** A projection of a carrier through a plain copy still reads the original string. */
export function projectedText(value: IrValueId, defs: Definitions): IrValueId | undefined {
  const text = defs.get(value);
  if (text?.kind !== "intrinsic" || text.id !== "js.value.as_string" || text.provider) return;
  const carrier = text.args[0]!;
  const source = textOf(defs, carrier);
  return isPlainCarrier(defs.get(source)?.resultType) ? source : carrier;
}

function plainSearch(call: IrInstr): call is IrInstrCall {
  return (
    call.kind === "call" &&
    call.alloc === undefined &&
    call.result !== null &&
    call.sharedMethodArity === undefined &&
    call.args.length === 3
  );
}

export interface UnitSearch {
  readonly text: IrValueId;
  readonly unit: number;
}

/** StringIndexOf clamps any nonpositive start to zero. Keep conversions and method guards before the scan. */
export function unitSearch(call: IrInstr, defs: Definitions): UnitSearch | undefined {
  if (!plainSearch(call)) return;
  const [subject, needle, from] = call.args;
  const start = defs.get(from!);
  if (start?.kind !== "const" || start.value.kind !== "i32" || start.value.value > 0) return;
  const literal = defs.get(textOf(defs, needle!));
  if (literal?.kind !== "string.const" || literal.message || literal.value.length !== 1) return;
  const text = textOf(defs, subject!);
  if (defs.get(text)?.resultType?.kind !== "string") return;
  return { text, unit: literal.value.charCodeAt(0) };
}

function searchKey(call: IrInstr, branch: IrInstr, defs: Definitions): string | undefined {
  if (branch.kind !== "if" || !plainSearch(call)) return;
  const guard = defs.get(branch.cond);
  if (guard?.kind !== "intrinsic" || guard.id !== "js.value.is_string" || guard.provider) return;
  const [subject, needle, from] = call.args;
  const receiver = guard.args[0]!;
  if (projectedText(textOf(defs, subject!), defs) !== receiver) return;
  const start = defs.get(from!);
  const position = start?.kind === "const" && start.value.kind === "i32" ? start.value.value : "%" + from;
  return [receiver, textOf(defs, needle!), position].join("/");
}

/** Only sibling branches qualify. A write in a preceding iteration or in another arm cannot serve a read. */
export function guardedSearches(packed: PackedFunction, places: Places, searches: readonly number[]) {
  if (searches.length < 2 || suspendsFunction(packed.fn)) return;
  const defs = definitionsIn(packed.fn);
  const first = new Map<string, number>();
  const writes = new Map<number, number>();
  const reads = new Map<number, number>();
  const slots = [...(packed.fn.slots ?? [])];
  for (const row of searches) {
    const branch = places.around[row]!;
    if (branch === NONE || packed.bufferOf(branch, 0) !== places.buffer[row]) continue;
    const search = searchKey(packed.sources[row]!, packed.sources[branch]!, defs);
    if (!search) continue;
    const key = places.buffer[branch] + "/" + search;
    const before = first.get(key);
    if (before === undefined) {
      first.set(key, row);
      continue;
    }
    const index = writes.get(before) ?? slots.length;
    if (index === slots.length) slots.push({ index, type: { kind: "i32" }, name: "search position" });
    writes.set(before, index);
    reads.set(row, index);
  }
  if (!reads.size) return;
  return { slots, reads, writes };
}

export function reuseGuardedSearches(packed: PackedFunction, plan: NonNullable<ReturnType<typeof guardedSearches>>) {
  const { slots, reads, writes } = plan;
  changeFunction(packed, { slots });
  rewriteInstructions(packed, (row, out) => {
    const { result, site } = packed.sources[row]!;
    const read = reads.get(row);
    if (read !== undefined) replaceInstruction(packed, row, { ...readSlot(read, result!, I32), site });
    out.add(row);
    const write = writes.get(row);
    if (write !== undefined) out.push({ ...writeSlot(write, result!), site });
  });
}
