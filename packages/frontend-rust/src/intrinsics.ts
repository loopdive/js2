// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions that rustc leaves to the back end: https://doc.rust-lang.org/std/intrinsics/. */
import type { IrUnop, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { castValue } from "./assign.js";
import { countOfBits, countOfZeros, reversed } from "./bits.js";
import { callAddress, lowerCall } from "./calls.js";
import { type FunctionBody, integerOf } from "./function-body.js";
import { calculated, saturating } from "./integers.js";
import { type Intrinsic, type RustType, TABLE } from "./mir.js";
import { carrierOf, type Integer, type Numbers } from "./numbers.js";
import type { Value } from "./places.js";
import { NOTHING } from "./signature.js";
import { calculatedWide, highProduct, saturatingWide, type Wide, wideOf } from "./wide.js";

interface Operands {
  readonly fn: FunctionBody;
  readonly numbers: Numbers;
  /** The type that the intrinsic is for, and that of its result where it is another one. */
  readonly type: RustType;
  readonly second: RustType | undefined;
  readonly args: readonly Value[];
}
/** Undefined: the function that rustc has for it does it. */
type Write = (operands: Operands) => Value | undefined;

/** What the function is given where a value of the type lies, and what it finds there. */
const at = (type: RustType, address: IrValueId) => ({ type, address, offset: 0 });
const nothing: Write = () => [];
const same: Write = ({ args }) => args[0]!;
const trap: Write = ({ fn }) => {
  fn.trap();
  return [];
};

const read: Write = ({ fn, type, args }) => fn.places.read(at(type, args[0]![0]!));
const write: Write = ({ fn, type, args }) => {
  fn.places.write(at(type, args[0]![0]!), args[1]!);
  return [];
};

/** The program has one thread, so nothing comes between the read and the write. */
const updated =
  (calculate: (numbers: Numbers, type: Integer, old: IrValueId, given: IrValueId) => IrValueId): Write =>
  (operands) => {
    const { fn, numbers, type, args } = operands;
    const place = at(type, args[0]![0]!);
    const old = fn.places.read(place);
    fn.places.write(place, [calculate(numbers, integerOf(type)!, old[0]!, args[1]![0]!)]);
    return old;
  };
const calculates = (operator: string) =>
  updated((numbers, type, old, given) => calculated(numbers, operator, type, old, given));
const keeps = (comparison: string, signed: boolean) =>
  updated((numbers, { kind }, old, given) =>
    numbers.select(calculated(numbers, comparison, { kind, signed }, old, given), old, given, carrierOf(kind)),
  );

const inverseOfBoth = updated((numbers, type, old, given) => {
  const both = calculated(numbers, "BitAnd", type, old, given);
  return calculated(numbers, "BitXor", type, both, numbers.constant(type.kind, -1));
});

const exchanged: Write = ({ fn, numbers, type, args }) => {
  const [address, expected, wanted] = args;
  const place = at(type, address![0]!);
  const [old] = fn.places.read(place);
  const carrier = carrierOf(type.pieces![0]![1]);
  const isExpected = numbers.binary("eq", carrier, old!, expected![0]!);
  fn.places.write(place, [numbers.select(isExpected, wanted![0]!, old!, carrier)]);
  return [old!, isExpected];
};

const saturates =
  (operator: "Add" | "Sub"): Write =>
  ({ numbers, type, args: [left, right] }) =>
    left!.length > 1
      ? saturatingWide(numbers, operator, type.signed === true, wideOf(left!), wideOf(right!))
      : [saturating(numbers, operator, integerOf(type)!, left![0]!, right![0]!)];
const integer =
  (operator: string): Write =>
  ({ numbers, type, args: [left, right] }) =>
    left!.length > 1
      ? calculatedWide(numbers, operator, type.signed === true, wideOf(left!), wideOf(right!))
      : [calculated(numbers, operator, integerOf(type)!, left![0]!, right![0]!)];

const smallerOr =
  (comparison: "Lt" | "Gt"): Write =>
  ({ numbers, type, args: [left, right] }) => {
    if (left!.length > 1) return undefined;
    const isLeft = calculated(numbers, comparison, integerOf(type)!, left![0]!, right![0]!);
    return [numbers.select(isLeft, left![0]!, right![0]!, carrierOf(type.pieces![0]![1]))];
  };

/** To the left; one to the right is one to the left by the rest of the bits. */
const rotated =
  (isRight: boolean): Write =>
  ({ numbers, type: { size, pieces }, args: [value, count] }) => {
    if (size !== 4 && size !== 8) return undefined;
    const carrier = size === 4 ? "i32" : "i64";
    const by = isRight ? numbers.binary("sub", "i32", numbers.word(0), count![0]!) : count![0]!;
    const fitting = numbers.integerAs(by, { kind: "i32", signed: false }, pieces![0]![1]);
    return [numbers.binary("rotl", carrier, value![0]!, fitting)];
  };

const selected: Write = ({ numbers, type: { pieces }, args: [condition, left, right] }) =>
  pieces?.map(([, kind], index) => numbers.select(condition![0]!, left![index]!, right![index]!, carrierOf(kind)));

/** The low and the high half of `a * b + c + d`. */
const productAndSum: Write = ({ numbers, type: { pieces, size, signed }, args }) => {
  if (signed || size < 4 || size > 8) return undefined;
  const [a, b, c, d] = args.map(([number]) => number!) as [IrValueId, IrValueId, IrValueId, IrValueId];
  const [, kind] = pieces![0]!;
  const long = (name: string, left: IrValueId, right: IrValueId) => numbers.binary(name, "i64", left, right);
  if (size === 4) {
    const wide = (value: IrValueId) => numbers.integerAs(value, { kind, signed: false }, "i64");
    const all = long("add", long("add", long("mul", wide(a), wide(b)), wide(c)), wide(d));
    const half = (value: IrValueId) => numbers.unary("i32.wrap_i64", value, "i32");
    return [half(all), half(long("shr_u", all, numbers.constant("i64", 32)))];
  }
  const product: Wide = [long("mul", a, b), highProduct(numbers, a, b, false)];
  const zero = numbers.constant("i64", 0);
  return [c, d].reduce<Wide>((sum, one) => calculatedWide(numbers, "Add", false, sum, [one, zero])!, product);
};

/** Between two pointers to elements of the type. */
const distance =
  (operator: "Div" | "Shr", signed: boolean): Write =>
  ({ numbers, type: { size }, args: [left, right] }) => {
    const bytes = numbers.binary("sub", "i32", left![0]!, right![0]!);
    const shift = Math.log2(size);
    const by = numbers.word(Number.isInteger(shift) ? shift : size);
    const word = { kind: "i32", signed } as const;
    if (size === 1) return [bytes];
    return [calculated(numbers, Number.isInteger(shift) ? "Shr" : operator, word, bytes, by)];
  };
const moved: Write = ({ numbers, type: { size }, args: [address, count] }) => [
  numbers.add(address![0]!, numbers.scaled(count![0]!, size)),
];

const copy: Write = ({ numbers, type: { size }, args: [from, to, count] }) => {
  numbers.builder.emitMemoryBulk("copy", to![0]!, from![0]!, numbers.scaled(count![0]!, size));
  return [];
};
const fill: Write = ({ numbers, type: { size }, args: [to, byte, count] }) => {
  numbers.builder.emitMemoryBulk("fill", to![0]!, byte![0]!, numbers.scaled(count![0]!, size));
  return [];
};

const alignmentOf: Write = ({ numbers, type: { align, tail }, args }) => {
  if (!tail || tail.element !== undefined) return [numbers.word(align)];
  const own = numbers.builder.emitMemoryLoad("int32", args[0]![1]!, TABLE.alignment);
  if (align === 1) return [own];
  const least = numbers.word(align);
  return [numbers.select(numbers.binary("gt_u", "i32", own, least), own, least, "i32")];
};

const sizeOf: Write = (operands) => {
  const { numbers, type, args } = operands;
  const { size, align, tail } = type;
  if (!tail) return [numbers.word(size)];
  const { element, offset } = tail;
  const metadata = args[0]![1]!;
  if (element !== undefined) {
    const end = numbers.moved(numbers.scaled(metadata, element), offset);
    return [element % align === 0 && offset % align === 0 ? end : numbers.roundedUp(end, numbers.word(align))];
  }
  const own = numbers.builder.emitMemoryLoad("int32", metadata, TABLE.size);
  if (offset === 0 && align === 1) return [own];
  const alignment = numbers.builder.emitMemoryLoad("int32", metadata, TABLE.alignment);
  const start = numbers.roundedUp(numbers.word(offset), alignment);
  return [numbers.roundedUp(numbers.add(start, own), alignmentOf(operands)![0]!)];
};

/** A panic ends the program, so there is none to catch. */
const run: Write = ({ fn, numbers, args: [callee, data] }) => {
  callAddress(fn, callee![0]!, { parameters: ["i32"], result: undefined }, [data![0]!], NOTHING, undefined);
  return [numbers.word(0)];
};

const INTRINSICS: ReadonlyMap<string, Write> = new Map<string, Write>([
  ...["assert_inhabited", "assert_zero_valid", "assert_mem_uninitialized_valid", "cold_path", "assume"].map(
    (name) => [name, nothing] as const,
  ),
  ...["atomic_fence", "atomic_singlethreadfence"].map((name) => [name, nothing] as const),
  ...["abort", "unreachable", "breakpoint"].map((name) => [name, trap] as const),
  ...["black_box", "forget"].map((name) => [name, same] as const),
  ...["atomic_load", "volatile_load", "unaligned_volatile_load", "read_via_copy"].map((name) => [name, read] as const),
  ...["atomic_store", "volatile_store", "unaligned_volatile_store", "write_via_move"].map(
    (name) => [name, write] as const,
  ),
  ["atomic_xchg", updated((_numbers, _type, _old, given) => given)],
  ["atomic_cxchg", exchanged],
  ["atomic_cxchgweak", exchanged],
  ["atomic_xadd", calculates("Add")],
  ["atomic_xsub", calculates("Sub")],
  ["atomic_and", calculates("BitAnd")],
  ["atomic_or", calculates("BitOr")],
  ["atomic_xor", calculates("BitXor")],
  ["atomic_nand", inverseOfBoth],
  ["atomic_max", keeps("Gt", true)],
  ["atomic_min", keeps("Lt", true)],
  ["atomic_umax", keeps("Gt", false)],
  ["atomic_umin", keeps("Lt", false)],
  ["saturating_add", saturates("Add")],
  ["saturating_sub", saturates("Sub")],
  ["exact_div", integer("Div")],
  ["unchecked_div", integer("Div")],
  ["unchecked_rem", integer("Rem")],
  ["disjoint_bitor", integer("BitOr")],
  ["integer_min", smallerOr("Lt")],
  ["integer_max", smallerOr("Gt")],
  ["rotate_left", rotated(false)],
  ["rotate_right", rotated(true)],
  ["select_unpredictable", selected],
  ["is_val_statically_known", ({ numbers }) => [numbers.word(0)]],
  ["carrying_mul_add", productAndSum],
  ["float_to_int_unchecked", ({ fn, type, second, args }) => castValue(fn, args[0]!, type, second!)],
  ["ptr_offset_from", distance("Div", true)],
  ["ptr_offset_from_unsigned", distance("Div", false)],
  ["arith_offset", moved],
  ["ptr_mask", ({ numbers, args: [address, mask] }) => [numbers.binary("and", "i32", address![0]!, mask![0]!)]],
  ["copy", copy],
  ["copy_nonoverlapping", copy],
  ["volatile_copy_memory", copy],
  ["write_bytes", fill],
  ["volatile_set_memory", fill],
  ["size_of_val", sizeOf],
  ["align_of_val", alignmentOf],
  ["vtable_size", ({ numbers, args }) => [numbers.builder.emitMemoryLoad("int32", args[0]![0]!, TABLE.size)]],
  ["vtable_align", ({ numbers, args }) => [numbers.builder.emitMemoryLoad("int32", args[0]![0]!, TABLE.alignment)]],
  ["catch_unwind", run],
  ["ctpop", ({ numbers, type, args }) => [countOfBits(numbers, type, args[0]!)]],
  ...["ctlz", "ctlz_nonzero"].map((name): [string, Write] => [
    name,
    ({ numbers, type, args }) => [countOfZeros(numbers, type, args[0]!, "clz")],
  ]),
  ...["cttz", "cttz_nonzero"].map((name): [string, Write] => [
    name,
    ({ numbers, type, args }) => [countOfZeros(numbers, type, args[0]!, "ctz")],
  ]),
  ["bswap", ({ numbers, type, args }) => reversed(numbers, type, args[0]!, 8)],
  ["bitreverse", ({ numbers, type, args }) => reversed(numbers, type, args[0]!, 1)],
  ["llvm.wasm.memory.grow.i32", ({ numbers, args }) => [numbers.builder.emitMemoryGrow(args[1]![0]!)]],
  ["llvm.wasm.memory.size.i32", ({ numbers }) => [numbers.builder.emitMemoryGrow(numbers.word(0))]],
]);

/** By the name without the kind of the float, which stands behind it. */
const FLOAT_OPERATORS: ReadonlyMap<string, string> = new Map([
  ["sqrt", "sqrt"],
  ["floor", "floor"],
  ["ceil", "ceil"],
  ["trunc", "trunc"],
  ["round_ties_even_", "nearest"],
  ["fabs", "abs"],
]);
const FLOAT_INTRINSIC = /^(.+?)(f32|f64)$/;

export function lowerIntrinsic(fn: FunctionBody, intrinsic: Intrinsic): void {
  const { numbers, places } = fn;
  const { intrinsic: name, body, types, to } = intrinsic;
  const result = to && places.find(to);
  const set = (value: Value): void => {
    if (result && value.length) places.write(result, value);
  };
  const [, operation, kind] = FLOAT_INTRINSIC.exec(name) ?? [];
  const args = () => intrinsic.arguments.map((operand) => fn.value(operand));
  const unary = operation && FLOAT_OPERATORS.get(operation);
  if (unary) {
    set([numbers.unary(`${kind}.${unary}` as IrUnop, args()[0]![0]!, kind as "f32" | "f64")]);
    return;
  }
  if (operation === "copysign") {
    const [[value], [sign]] = args() as [Value, Value];
    set([numbers.binary("copysign", kind as "f32" | "f64", value!, sign!)]);
    return;
  }
  const write = INTRINSICS.get(name);
  const [type, second] = types.map((index) => fn.type(index));
  const value = write?.({ fn, numbers, type: type!, second, args: args() });
  if (value) {
    set(value);
    return;
  }
  if (body === undefined) fn.refuse(`the function ${name} of the compiler`);
  lowerCall(fn, { call: body, arguments: intrinsic.arguments, ...(to && { to }) });
}
