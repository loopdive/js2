// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which local variables of a function lie in memory, and where in its frame; the others are slots of the IR function. */
import { STACK_ALIGNMENT } from "@loopdive/js2-core/frontend/addressed-module.js";
import { alignedTo } from "@loopdive/js2-core/frontend/machine-code.js";
import {
  type Body,
  type LocalIndex,
  type Operand,
  type Piece,
  type Place,
  type RustType,
  type TypeIndex,
  WORD,
} from "./mir.js";
import { bitsOf, carrierOf } from "./numbers.js";
import { isInMemory, returnsInMemory } from "./signature.js";
import { visitUses } from "./uses.js";

export interface Frame {
  readonly size: number;
  /** At least that of the stack pointer. */
  readonly alignment: number;
  /** The locals that are not slots. One that is passed as an address has no offset. */
  readonly inMemory: ReadonlySet<LocalIndex>;
  readonly offsets: ReadonlyMap<LocalIndex, number>;
  /** Where the callee finds an argument that it may change and the caller still needs. */
  readonly copies: ReadonlyMap<Operand, number>;
  /** For one result of a call, and for a value whose bits are read as another type. */
  readonly scratch: number;
}

/** Whether both are the same number outside of memory, but for the sign rule of a narrow one. */
export const holdsSameBits = (a: Piece, b: Piece): boolean => a[0] === b[0] && bitsOf(a[1]) === bitsOf(b[1]);
const isSameNumber = (a: Piece, b: Piece): boolean => holdsSameBits(a, b) && carrierOf(a[1]) === carrierOf(b[1]);

export function frameOf(
  body: Body,
  types: readonly RustType[],
  typeOf: (operand: Operand) => TypeIndex,
  passedAsAddress: (local: LocalIndex) => boolean,
): Frame {
  const { locals } = body;
  const typeOfLocal = (local: LocalIndex): RustType => types[locals[local]!]!;
  const inMemory = new Set(locals.flatMap((type, local) => (isInMemory(types[type]!) ? [local] : [])));
  const areas = new Areas();
  const copies = new Map<Operand, number>();
  let scratch = 0;
  const useScratch = ({ size }: RustType): void => {
    scratch = Math.max(scratch, size);
  };

  /** The local keeps out of memory if `wanted` are some of its numbers. */
  const readPieces = (local: LocalIndex, wanted: readonly Piece[] | undefined): void => {
    const has = typeOfLocal(local).pieces;
    if (!wanted || !wanted.every((piece) => has?.some((own) => isSameNumber(own, piece)))) inMemory.add(local);
  };
  const path = ({ local, path: steps, type }: Place, isAddress: boolean): void => {
    for (const step of steps) if (typeof step === "object" && "index" in step) readPieces(step.index, [[0, "i32"]]);
    const offset = typeof steps[0] === "number" ? steps[0] : 0;
    const next = steps[typeof steps[0] === "number" ? 1 : 0];
    if (next === "*") {
      const isWide = types[type]!.tail || steps.some((step) => typeof step === "object" && !("index" in step));
      const metadata = typeOfLocal(local).pieces?.filter(([at]) => isWide && at === offset + WORD) ?? [];
      readPieces(local, [[offset, "i32"], ...metadata]);
    } else if (next !== undefined || isAddress) inMemory.add(local);
    else
      readPieces(
        local,
        types[type]!.pieces?.map(([at, kind]) => [offset + at, kind]),
      );
  };

  visitUses(body, typeOf, {
    value: (place) => path(place, false),
    address: (place) => path(place, true),
    argument: (operand) => {
      const type = types[typeOf(operand)]!;
      const isMoved = typeof operand === "object" && "copy" in operand && operand.moved;
      if (isInMemory(type) && !type.tail && !isMoved) copies.set(operand, areas.add(type));
    },
    result: (to) => {
      const type = to && types[to.type]!;
      if (type?.pieces && returnsInMemory(type)) useScratch(type);
    },
    transmute: (from, to) => {
      const [source, target] = [types[typeOf(from)]!, types[to]!];
      const fits = target.pieces?.every((piece) => source.pieces?.some((own) => holdsSameBits(own, piece)));
      if (source.pieces && !fits) useScratch(source);
    },
  });

  const offsets = new Map<LocalIndex, number>();
  for (const local of inMemory) if (!passedAsAddress(local)) offsets.set(local, areas.add(typeOfLocal(local)));
  const scratchOffset = areas.add({ size: scratch, align: 8 });
  const { alignment } = areas;
  return { size: alignedTo(alignment, areas.size), alignment, inMemory, offsets, copies, scratch: scratchOffset };
}

class Areas {
  size = 0;
  alignment = STACK_ALIGNMENT;

  add({ size, align }: Pick<RustType, "size" | "align">): number {
    const offset = alignedTo(align, this.size);
    this.size = offset + size;
    this.alignment = Math.max(this.alignment, align);
    return offset;
  }
}
