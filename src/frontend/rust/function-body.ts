// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the statements of a function are translated with, and the values of their operands. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { irTypeOf } from "../addressed-module.js";
import { refuse } from "./diagnostics.js";
import type { Frame } from "./frame.js";
import { type Body, type Operand, placeOf, type RustFunction, type RustType, type TypeIndex } from "./mir.js";
import type { RustModule } from "./module.js";
import { type Integer, type Numbers } from "./numbers.js";
import type { Location, Places, Value } from "./places.js";

/** Undefined for a tuple or a float. */
export const integerOf = ({ pieces, signed }: RustType): Integer | undefined => {
  const kind = pieces?.[0]?.[1];
  return kind === undefined || kind === "f32" || kind === "f64" ? undefined : { kind, signed: signed === true };
};

export function typeOfOperand(body: Body, operand: Operand): TypeIndex {
  if (operand === "callerLocation") return body.callerLocation!;
  if ("copy" in operand) return operand.copy.type;
  return "load" in operand ? typeOfOperand(body, operand.load) : operand.type;
}

export class FunctionBody {
  constructor(
    readonly module: RustModule,
    readonly definition: RustFunction,
    readonly body: Body,
    readonly numbers: Numbers,
    readonly places: Places,
    readonly frame: Frame,
    private readonly callerLocation: IrValueId | undefined,
  ) {}

  refuse(what: string): never {
    return refuse(what, this.definition.name);
  }

  type(index: TypeIndex): RustType {
    return this.module.types[index]!;
  }

  typeOf(operand: Operand): RustType {
    return this.type(typeOfOperand(this.body, operand));
  }

  value(operand: Operand): Value {
    if (operand === "callerLocation") return [this.callerLocation!];
    const place = placeOf(operand);
    if (place) return this.places.read(this.places.find(place));
    const { builder } = this.numbers;
    if ("load" in operand) return [builder.emitMemoryLoad("int32", this.value(operand.load)[0]!, operand.offset)];
    if ("addressOf" in operand) return this.places.pointerTo(this.places.find(operand.addressOf));
    if ("part" in operand) return this.part(this.value(operand.part), this.typeOf(operand.part), operand);
    return this.constant(operand as Extract<Operand, { constant: unknown }>);
  }

  /** The operand's value as one number, which it has to be. */
  number(operand: Operand): IrValueId {
    return this.value(operand)[0]!;
  }

  private constant({ constant, type: index }: Extract<Operand, { constant: unknown }>): Value {
    const type = this.type(index);
    if ("stored" in constant) {
      const address = this.numbers.word(this.module.address(constant.stored));
      return this.places.read({ type, address, offset: 0 });
    }
    if (constant.length && !type.pieces) this.refuse(`a constant of type ${type.name}`);
    return constant.map((number, piece) =>
      typeof number === "string"
        ? this.numbers.constant(type.pieces![piece]![1], number)
        : this.numbers.word(this.module.address(number)),
    );
  }

  /** What lies `offset` bytes behind the start of a value. */
  private part(whole: Value, of: RustType, { offset, type: index }: Extract<Operand, { part: Operand }>): Value {
    const type = this.type(index);
    if (!of.pieces) return this.places.read({ type, address: whole[0]!, offset });
    return type.pieces!.map(([at, kind]) => {
      const piece = of.pieces!.findIndex(([start]) => start === offset + at);
      return this.numbers.sameBits(whole[piece]!, of.pieces![piece]![1], kind);
    });
  }

  write(to: Location, value: Value): void {
    this.places.write(to, value);
  }

  /** Whoever comes here has done what the program must not do. */
  trap(): void {
    this.numbers.builder.emitRawWasm([{ op: "unreachable" }], 0);
  }

  isTrue(condition: IrValueId, then: () => void): void {
    const { builder, inside } = this.numbers;
    builder.emitIfStmt({ cond: condition, then: inside(then), else: [], rare: "then" });
  }

  /** For as many times as `count` says; `write` gets how often it ran before. */
  repeat(count: IrValueId, write: (index: IrValueId) => void): void {
    const { numbers } = this;
    const { builder, inside } = numbers;
    const slot = builder.declareSlot("index", { kind: "i32" });
    builder.emitSlotWrite(slot, numbers.word(0));
    let condValue!: IrValueId;
    const cond = inside(() => {
      condValue = numbers.binary("lt_u", "i32", builder.emitSlotRead(slot), count);
    });
    const body = inside(() => {
      const index = builder.emitSlotRead(slot);
      write(index);
      builder.emitSlotWrite(slot, numbers.moved(index, 1));
    });
    builder.emitWhileLoop({ cond, condValue, body, loopLabel: builder.freshLoopLabel() });
  }
}

export const I32 = irTypeOf("i32");
