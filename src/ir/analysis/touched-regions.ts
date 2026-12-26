// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8599) Which places of which arrays the accesses of a loop touch, as far as the code says. */
import { MEMORY_ACCESSES } from "../core/memory-access.js";
import { forEachInstrDeep, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { FormArithmetic } from "./affine-index.js";
import { addOffset, keyOf, MAGNITUDES, NUMBER_SUMS, type ProductSum, splitBy, WORD_SUMS } from "./product-sums.js";

export type ArrayAccess = Extract<
  IrInstr,
  { kind: "memory.load" | "memory.store" | "vec.get" | "vec.set" | "buffer.get" | "buffer.set" }
>;

const LOADS: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>(["memory.load", "vec.get", "buffer.get"]);
const STORES: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>(["memory.store", "vec.set", "buffer.set"]);
export const isArrayAccess = (instr: IrInstr): instr is ArrayAccess => LOADS.has(instr.kind) || STORES.has(instr.kind);

export function touchesArrays(instr: IrInstr): boolean {
  let touches = false;
  forEachInstrDeep(instr, (nested) => (touches ||= isArrayAccess(nested)));
  return touches;
}

/** Where an access goes. All of the memory that a program addresses itself is one array of bytes. */
export type ArrayPlace =
  | { readonly kind: "memory" }
  | { readonly kind: "vec"; readonly value: IrValueId; readonly elementType: IrType }
  | { readonly kind: "buffer"; readonly id: string; readonly length: number };

/** `size` places from `slope · counter + start` on. The counters of inner loops are in `start`. */
interface Touched {
  readonly start: ProductSum;
  readonly size: number;
}

/** Accesses that move by the same distance from pass to pass, and are likely to be in one array. */
export interface Region {
  readonly array: ArrayPlace;
  readonly slope: ProductSum;
  readonly touched: readonly Touched[];
  readonly accesses: readonly ArrayAccess[];
  readonly isWritten: boolean;
}

/** What the values of a loop are, seen from its entry. */
export interface LoopForms {
  /** Of an i32, modulo 2^32. */
  word(value: IrValueId): ProductSum | undefined;
  /** The integer that a number or an index is, where every one of `magnitudes` is below 2^31. */
  integer(value: IrValueId): ProductSum | undefined;
  readonly magnitudes: readonly ProductSum[];
}

/** `formsWith` answers the forms of the loop's values in one arithmetic. */
export function loopForms(
  formsWith: (arithmetic: FormArithmetic<ProductSum, IrValueId>) => (value: IrValueId) => ProductSum | undefined,
): LoopForms {
  const integerOf = formsWith(NUMBER_SUMS);
  const magnitudeOf = formsWith(MAGNITUDES);
  const magnitudes = new Map<string, ProductSum>();
  return {
    word: formsWith(WORD_SUMS),
    integer: (value) => {
      const magnitude = magnitudeOf(value);
      if (magnitude) magnitudes.set(keyOf(magnitude), magnitude);
      return magnitude && integerOf(value);
    },
    get magnitudes() {
      return [...magnitudes.values()];
    },
  };
}

/** Each region that is written is compared with all others at run time. */
const MAX_COMPARISONS = 40;

interface LoopView {
  readonly forms: LoopForms;
  readonly types: ReadonlyMap<IrValueId, IrType>;
  /** Of the outer loop, whose passes are asked about. */
  readonly counter: IrValueId;
  /** The counters of all loops. */
  readonly isCounter: (value: IrValueId) => boolean;
  /** Whether the loop computes the value. */
  readonly isInside: (value: IrValueId) => boolean;
}

/** Undefined where an access may go anywhere, or two passes surely write to one place. */
export function regionsOf(accesses: readonly ArrayAccess[], view: LoopView): readonly Region[] | undefined {
  const regions = new Map<string, Region & { readonly touched: Touched[]; readonly accesses: ArrayAccess[] }>();
  const seen = new Set<string>();
  for (const access of accesses) {
    const array = arrayOf(access, view);
    const place = array && placeOf(access, view.forms);
    const split = place && splitBy(place.start, view.counter);
    if (!split || !isSteady(split.slope, view)) return undefined;
    const { slope, rest: start } = split;
    const isWritten = STORES.has(access.kind);
    if (isWritten && slope.size === 0) return undefined;
    const key = `${keyOf(slope)} in ${array.kind} ${keyOfArray(array, start, view)}`;
    const region = regions.get(key) ?? { array, slope, touched: [], accesses: [], isWritten };
    region.accesses.push(access);
    regions.set(key, isWritten ? { ...region, isWritten } : region);
    const spot = `${key} ${place.size} ${keyOf(start)}`;
    if (!seen.has(spot)) region.touched.push({ start, size: place.size });
    seen.add(spot);
  }
  const all = [...regions.values()];
  return all.filter(({ isWritten }) => isWritten).length * all.length > MAX_COMPARISONS ? undefined : all;
}

/** The first place that `access` touches, and how many it touches; undefined where the index is not known. */
function placeOf(access: ArrayAccess, forms: LoopForms): Touched | undefined {
  if ("address" in access) {
    const address = forms.word(access.address);
    return address && { start: addOffset(address, access.offset), size: 1 << MEMORY_ACCESSES[access.access].align };
  }
  const start = forms.integer(access.index);
  return start && { start, size: 1 };
}

/** A vector has to be the same one all the time, and be accessed only where it has an element. */
function arrayOf(access: ArrayAccess, { types, isInside }: LoopView): ArrayPlace | undefined {
  if ("address" in access) return { kind: "memory" };
  if ("buffer" in access) return { kind: "buffer", id: access.buffer.id, length: access.buffer.length };
  const { vec: value, inBounds } = access;
  const type = types.get(value);
  return inBounds && !isInside(value) && type?.kind === "vec"
    ? { kind: "vec", value, elementType: type.elementType }
    : undefined;
}

/** The same in every pass of every loop, and never negative where the values are not. */
const isSteady = (sum: ProductSum, { isCounter }: LoopView): boolean =>
  [...sum.values()].every(({ factor, values }) => factor > 0 && !values.some(isCounter));

function keyOfArray(array: ArrayPlace, start: ProductSum, { isCounter }: LoopView): string {
  if (array.kind !== "memory") return `${array.kind === "vec" ? array.value : array.id}`;
  // The values that are added as they are, as a pointer is.
  const single = [...start.values()].filter(({ factor, values }) => factor === 1 && values.length === 1);
  return single.flatMap(({ values }) => values.filter((value) => !isCounter(value))).join();
}
