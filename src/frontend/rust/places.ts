// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where the values of a function lie: in slots of the IR function, one for each number, or at an address. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { copyBytes } from "./bytes.js";
import type { Frame } from "./frame.js";
import { holdsSameBits } from "./frame.js";
import type { Body, LocalIndex, NumberKind, Piece, Place, RustType, Step } from "./mir.js";
import { accessOf, carrierOf, type Numbers } from "./numbers.js";

/**
 * The numbers of a value, one for each piece. One that is always in memory is its address, and with no fixed size its
 * metadata.
 */
export type Value = readonly IrValueId[];

/** The second piece of a pointer to a value of no fixed size, and where in a `dyn` table the alignment stands. */
const METADATA = 4;
const ALIGNMENT_IN_TABLE = 8;

interface SlotPiece {
  readonly piece: Piece;
  readonly slot: number;
}

export type Location = { readonly type: RustType; readonly offset: number } & (
  | { readonly slots: readonly SlotPiece[] }
  | { readonly address: IrValueId; readonly metadata?: () => IrValueId }
);
type InMemory = Extract<Location, { address: IrValueId }>;

export class Places {
  private readonly slots = new Map<LocalIndex, readonly SlotPiece[]>();

  /** `given`: the addresses of the locals that the caller has the memory for. */
  constructor(
    private readonly numbers: Numbers,
    private readonly types: readonly RustType[],
    private readonly locals: Body["locals"],
    private readonly frame: Frame,
    private readonly base: IrValueId,
    private readonly given: ReadonlyMap<LocalIndex, IrValueId>,
  ) {}

  /** In the frame of the function. */
  inFrame(offset: number, type: RustType): InMemory {
    return { type, address: this.base, offset };
  }

  local(local: LocalIndex): Location {
    const type = this.types[this.locals[local]!]!;
    const address = this.given.get(local);
    if (address !== undefined) return { type, address, offset: 0 };
    const offset = this.frame.offsets.get(local);
    if (offset !== undefined) return this.inFrame(offset, type);
    let slots = this.slots.get(local);
    if (!slots) {
      slots = type.pieces!.map((piece) => ({
        piece,
        slot: this.numbers.builder.declareSlot(`_${local}`, { kind: carrierOf(piece[1]) }),
      }));
      this.slots.set(local, slots);
    }
    return { type, slots, offset: 0 };
  }

  find({ local, path, type }: Place): Location {
    const end = path.reduce((at, step) => this.stepped(at, step), this.local(local));
    return { ...end, type: this.types[type]! };
  }

  private stepped(from: Location, step: Step): Location {
    if (typeof step === "number") return { ...from, offset: from.offset + step };
    const { numbers } = this;
    if (step === "*") {
      return {
        type: from.type,
        address: this.number(from, [0, "i32"]),
        offset: 0,
        metadata: () => this.number(from, [METADATA, "i32"]),
      };
    }
    if ("slots" in from) throw new Error("rust: a local whose elements are chosen at run time is not in memory");
    const moved = (by: IrValueId): Location => ({ ...from, address: numbers.add(from.address, by) });
    if ("index" in step) return moved(numbers.scaled(this.number(this.local(step.index), [0, "i32"]), step.stride));
    if ("fromEnd" in step) {
      const index = numbers.binary("sub", "i32", from.metadata!(), numbers.word(step.fromEnd));
      return moved(numbers.scaled(index, step.stride));
    }
    if ("shorter" in step) {
      const length = from.metadata!;
      return { ...from, metadata: () => numbers.binary("sub", "i32", length(), numbers.word(step.shorter)) };
    }
    const alignment = numbers.builder.emitMemoryLoad("int32", from.metadata!(), ALIGNMENT_IN_TABLE);
    return moved(numbers.roundedUp(numbers.word(step.dynField), alignment));
  }

  /** The number that lies `at` bytes behind the start. */
  private number(from: Location, [at, kind]: Piece): IrValueId {
    const { builder } = this.numbers;
    if ("address" in from) return builder.emitMemoryLoad(accessOf(kind), from.address, from.offset + at);
    const { slot, piece } = slotAt(from.slots, from.offset + at, kind);
    return this.numbers.sameBits(builder.emitSlotRead(slot), piece[1], kind);
  }

  read(from: Location): Value {
    const { pieces, tail } = from.type;
    if (pieces) return pieces.map((piece) => this.number(from, piece));
    const at = from as InMemory;
    return tail ? [this.addressOf(from), at.metadata!()] : [this.addressOf(from)];
  }

  write(to: Location, value: Value): void {
    const { builder } = this.numbers;
    const { pieces, size } = to.type;
    if (!pieces) {
      copyBytes(this.numbers, this.addressOf(to), value[0]!, size);
      return;
    }
    pieces.forEach(([at, kind], index) => {
      if ("address" in to) return builder.emitMemoryStore(accessOf(kind), to.address, value[index]!, to.offset + at);
      const { slot, piece } = slotAt(to.slots, to.offset + at, kind);
      builder.emitSlotWrite(slot, this.numbers.sameBits(value[index]!, kind, piece[1]));
    });
  }

  addressOf(place: Location): IrValueId {
    if ("slots" in place) throw new Error("rust: a local whose address is taken is not in memory");
    return this.numbers.moved(place.address, place.offset);
  }

  /** The value of a pointer to the place. */
  pointerTo(place: Location): Value {
    const address = this.addressOf(place);
    return place.type.tail ? [address, (place as InMemory).metadata!()] : [address];
  }
}

function slotAt(slots: readonly SlotPiece[], offset: number, kind: NumberKind): SlotPiece {
  const found = slots.find(({ piece }) => holdsSameBits(piece, [offset, kind]));
  if (!found) throw new Error(`rust: no ${kind} at ${offset} of a local that is not in memory`);
  return found;
}
