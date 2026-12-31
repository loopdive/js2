// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9074, ADR-0023 decision B) The arrays that a loop holds:
 *
 *     for (let i = 0; i < a.length; i++) s += a[i] * b[i];
 *
 * As long as nothing in the loop writes to an object or calls code that might, a dense array stays the same dense array,
 * and a typed array keeps its buffer, its window and its length (#9680). So one test in front of the loop decides about
 * all its reads. And the loop may be left and begun again at any point: no one has seen what it did.
 *
 * (#9680) A loop that writes elements too cannot begin again. So each of its arrays has to be a typed array, which takes
 * any Number at any index, and reads must do with a NaN for an element it lacks (`lacking-elements.ts`).
 */
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import type { IrInstr, IrInstrGlobalGet, IrInstrSlotRead, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { numberInBox } from "./value-types.js";

/** Where a loop reads an array from: a value from in front of it, or a variable it does not write. */
export type SteadySource = IrValueId | IrInstrGlobalGet | IrInstrSlotRead;

export interface ArrayRead {
  /** Of all reads of one variable, the first: what the loop's array is called. */
  readonly array: IrValueId;
  /** The Number `key` as the index, or `undefined` for the length. */
  readonly index: IrValueId | undefined;
}

export interface SteadyArrays {
  readonly sources: ReadonlyMap<IrValueId, SteadySource>;
  /** By the value a read answers. */
  readonly reads: ReadonlyMap<IrValueId, ArrayRead>;
  /** The writes of elements. An array that is written has to be a typed array, whose writes no one can see. */
  readonly writes: ReadonlyMap<IrInstr, ArrayWrite>;
}

export interface ArrayWrite extends ArrayRead {
  readonly index: IrValueId;
  readonly value: IrValueId;
}

/** What a function says about its values. */
export interface Definitions {
  readonly defs: ReadonlyMap<IrValueId, IrInstr>;
  readonly types: ReadonlyMap<IrValueId, IrType>;
}

/** The arrays that the loop with the instructions `instrs` reads and writes, if every member access may be one of an array. */
export function steadyArraysOf(instrs: readonly IrInstr[], { defs, types }: Definitions): SteadyArrays | undefined {
  const inside = new Set(instrs);
  const written = new Set(instrs.flatMap((instr) => (instr.kind === "slot.write" ? instr.slotIndex : [])));
  const sourceOf = (array: IrValueId): { name: IrValueId | string; instr: SteadySource } | undefined => {
    const def = defs.get(array);
    return def && inside.has(def) ? variableRead(def, (slot) => written.has(slot)) : { name: array, instr: array };
  };
  const nameOf = new Map<IrValueId | string, IrValueId>();
  const sources = new Map<IrValueId, SteadySource>();
  const reads = new Map<IrValueId, ArrayRead>();
  const writes = new Map<IrInstr, ArrayWrite>();
  for (const instr of instrs) {
    if (instr.kind !== "dyn.member_get" && instr.kind !== "dyn.member_set") continue;
    const { recv, key } = instr;
    const source = sourceOf(recv);
    const isLength = isLengthKey(key, defs);
    if (!source) return undefined;
    if (isLength ? instr.kind === "dyn.member_set" : numberInBox(key, types, defs) === undefined) return undefined;
    const array = nameOf.get(source.name) ?? recv;
    nameOf.set(source.name, array);
    if (!sources.has(array)) sources.set(array, source.instr);
    if (instr.kind === "dyn.member_set") writes.set(instr, { array, index: key, value: instr.value });
    else reads.set(instr.result!, { array, index: isLength ? undefined : key });
  }
  return sources.size > 0 ? { sources, reads, writes } : undefined;
}

/** What `instr` reads, and by which name to know it again, if it reads a variable that is not `written`. */
export function variableRead(instr: IrInstr, written: (slot: number) => boolean) {
  if (instr.kind === "global.get") return { instr, name: irGlobalBindingKey(instr.target.binding) };
  return instr.kind === "slot.read" && !written(instr.slotIndex)
    ? { instr, name: `slot ${instr.slotIndex}` }
    : undefined;
}

export function isLengthKey(key: IrValueId, defs: Definitions["defs"]): boolean {
  const box = defs.get(key);
  const text = box?.kind === "box" ? defs.get(box.value) : undefined;
  return text?.kind === "string.const" && text.value === "length";
}

/** The kinds that only compute. `effectsOf` also has none for a conversion to a string, which may call the program. */
const UNSEEN: ReadonlySet<IrInstr["kind"]> = new Set([
  "for.loop",
  "while.loop",
  "if",
  "if.stmt",
  "labeled.block",
  "br.label",
  "early.return",
  "const",
  "string.const",
  "intrinsic",
  "unary",
  "binary",
  "select",
  "box",
  "unbox",
  "tag.test",
  "dyn.undefined",
  "dyn.truthy",
  "dyn.typeof",
  "string.concat",
  "string.eq",
  "string.len",
  "global.get",
  "slot.read",
  "slot.write",
]);

/** Whether no one can tell that `instr` ran. The instructions in its buffers answer for themselves. */
export const runsUnseen = (instr: IrInstr): boolean =>
  UNSEEN.has(instr.kind) || (instr.kind === "dyn.eq" && !instr.loose);
