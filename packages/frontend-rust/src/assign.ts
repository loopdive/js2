// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The assignments of the MIR. */
import { holdsSameBits } from "./frame.js";
import { type FunctionBody, integerOf, typeOfOperand } from "./function-body.js";
import { type Operand, type Place, placeBehind, type Rvalue, type RustType } from "./mir.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { isFloat } from "@loopdive/js2-core/frontend/machine-code.js";
import { carrierOf, type Integer, type Numbers } from "./numbers.js";
import { binaryValue, unaryValue } from "./operators.js";
import type { Location, Value } from "./places.js";
import { calculatedWide, comparedWide, type Wide, wideOf } from "./wide.js";

export function lowerAssignment(fn: FunctionBody, to: Place, value: Rvalue): void {
  const { places } = fn;
  if ("parts" in value) {
    // All numbers are read before one is written, because the old value can be among them. What lies in memory does
    // not overlap with the target: the MIR has it in a local of its own.
    const parts = value.parts.map(([offset, part]) => {
      const place = placeBehind(to, offset, typeOfOperand(fn.body, part));
      return [place, fn.value(part)] as const;
    });
    for (const [place, part] of parts) places.write(places.find(place), part);
    return;
  }
  const target = places.find(to);
  if ("repeat" in value) lowerRepeat(fn, target, value.repeat, value.count);
  else if ("transmute" in value) lowerTransmute(fn, target, value.transmute);
  else places.write(target, calculated(fn, target.type, value));
}

type Calculated = Exclude<Rvalue, { parts: unknown } | { repeat: unknown } | { transmute: unknown }>;

function calculated(fn: FunctionBody, type: RustType, value: Calculated): Value {
  if ("use" in value) return fn.value(value.use);
  if ("addressOf" in value) return fn.places.pointerTo(fn.places.find(value.addressOf));
  if ("binary" in value) return binaryValue(fn, value);
  if ("unary" in value) return unaryValue(fn, value);
  if ("cast" in value) return castValue(fn, fn.value(value.cast), fn.type(value.from), type);
  return variantOf(fn, value, type);
}

export function castValue({ numbers }: FunctionBody, value: Value, from: RustType, to: RustType): Value {
  const [source, target] = [from.pieces![0]![1], to.pieces![0]![1]];
  const integer: Integer = { kind: source, signed: from.signed === true };
  if (isFloat(source)) {
    if (isFloat(target)) return [numbers.changedKind(value[0]!, source, target, false)];
    return [numbers.floatAsInteger(value[0]!, source, integerOf(to)!)];
  }
  if (isFloat(target)) return [numbers.integerAsFloat(value[0]!, integer, target)];
  const low = numbers.integerAs(value[0]!, integer, target);
  if (to.pieces!.length === 1) return [low];
  if (from.pieces!.length === 2) return value;
  const high = integer.signed
    ? numbers.binary("shr_s", "i64", low, numbers.constant("i64", 63))
    : numbers.constant("i64", 0);
  return [low, high];
}

/** The number of the variant that a value of an `enum` has. */
function variantOf(fn: FunctionBody, { tag, niche }: Extract<Rvalue, { tag: Place }>, result: RustType): Value {
  const { numbers, places } = fn;
  const type = fn.type(tag.type);
  const value = places.read(places.find(tag));
  if (!niche) return castValue(fn, value, type, result);
  const [found] = value;
  const integer = integerOf(type)!;
  const to = result.pieces![0]![1];
  const { start, first, last, otherwise } = niche;
  const carrier = carrierOf(integer.kind);
  const word: Integer = { kind: "i32", signed: false };
  const answer = (isOther: IrValueId, own: IrValueId): Value => [
    numbers.integerAs(numbers.select(isOther, own, numbers.word(otherwise), "i32"), word, to),
  ];
  if (value.length === 2) {
    const wide = (bits: bigint): Wide => [numbers.constant("i64", bits), numbers.constant("i64", bits >> 64n)];
    const relative = calculatedWide(numbers, "Sub", false, wideOf(value), wide(BigInt(start)))!;
    const isOther = comparedWide(numbers, "Le", false, relative, wide(BigInt(last - first)));
    return answer(isOther, numbers.moved(numbers.integerAs(relative[0], { kind: "i64", signed: false }, "i32"), first));
  }
  if (first === last)
    return answer(numbers.binary("eq", carrier, found!, numbers.constant(integer.kind, start)), numbers.word(first));
  const unsigned = unsignedKind(integer);
  const relative = distance(numbers, unsigned, numbers.sameBits(found!, integer.kind, unsigned.kind), start);
  const isOther = numbers.binary("le_u", carrier, relative, numbers.constant(unsigned.kind, last - first));
  return answer(isOther, numbers.moved(numbers.integerAs(relative, unsigned, "i32"), first));
}

const unsignedKind = ({ kind }: Integer): Integer => ({
  kind: kind === "i8" ? "u8" : kind === "i16" ? "u16" : kind,
  signed: false,
});

const distance = (numbers: Numbers, { kind }: Integer, value: IrValueId, start: string): IrValueId =>
  numbers.narrowed(kind, numbers.binary("sub", carrierOf(kind), value, numbers.constant(kind, start)));

/** The bits of a value as one of another type. */
function lowerTransmute(fn: FunctionBody, to: Location, operand: Operand): void {
  const { numbers, places } = fn;
  const [from, value] = [fn.typeOf(operand), fn.value(operand)];
  if (!from.pieces) {
    places.write(to, places.read({ type: to.type, address: value[0]!, offset: 0 }));
    return;
  }
  if (!to.type.pieces) {
    places.write({ ...to, type: from }, value);
    return;
  }
  const { pieces } = from;
  const sources = to.type.pieces.map((piece) => pieces.findIndex((own) => holdsSameBits(own, piece)));
  if (!sources.includes(-1)) {
    const same = sources.map((source, index) =>
      numbers.sameBits(value[source]!, pieces[source]![1], to.type.pieces![index]![1]),
    );
    places.write(to, same);
    return;
  }
  const { scratch } = fn.frame;
  places.write(places.inFrame(scratch, from), value);
  places.write(to, places.read(places.inFrame(scratch, to.type)));
}

/** So many elements are written one after the other. */
const MOST_WITHOUT_LOOP = 8;

function lowerRepeat(fn: FunctionBody, to: Location, element: Operand, count: number): void {
  const { numbers, places } = fn;
  const type = fn.typeOf(element);
  const start = places.addressOf(to);
  const { size } = type;
  const isZero =
    typeof element === "object" && "constant" in element && Array.isArray(element.constant)
      ? element.constant.every((number) => number === "0")
      : false;
  if (isZero && size * count > MOST_WITHOUT_LOOP) {
    numbers.builder.emitMemoryBulk("fill", start, numbers.word(0), numbers.word(size * count));
    return;
  }
  const value = fn.value(element);
  if (size === 1 && type.pieces && count > MOST_WITHOUT_LOOP) {
    numbers.builder.emitMemoryBulk("fill", start, value[0]!, numbers.word(count));
    return;
  }
  if (count <= MOST_WITHOUT_LOOP) {
    for (let index = 0; index < count; index++) places.write({ type, address: start, offset: index * size }, value);
    return;
  }
  fn.repeat(numbers.word(count), (index) =>
    places.write({ type, address: numbers.add(start, numbers.scaled(index, size)), offset: 0 }, value),
  );
}
