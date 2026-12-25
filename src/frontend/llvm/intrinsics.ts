// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions named `llvm.*`, which stand for operations that have no instruction, and hints that do nothing. */
import type { IrUnop, IrValueId } from "../../ir/core/nodes.js";
import { saturating } from "../rust/integers.js";
import { carrierOf } from "../rust/numbers.js";
import { calculatedNumber, comparedNumbers } from "./calculate.js";
import { type FunctionBody, spaceOf } from "./lower-function.js";
import type { Instruction, Value } from "./syntax.js";
import { type Ids, knownInteger } from "./values.js";

type Call = Extract<Instruction, { kind: "call" }>;

const HINTS = /^llvm\.(?:assume|lifetime\.\w+|experimental\.noalias\.scope\.decl|invariant\.\w+|donothing)\b/;
const ORDERS: Readonly<Record<string, string>> = { umin: "ult", umax: "ugt", smin: "slt", smax: "sgt" };
/** Of two floats, the one that is a number if the other is none. */
const FLOAT_ORDERS: Readonly<Record<string, string>> = { minnum: "olt", maxnum: "ogt" };

/** Up to this many bytes are written one by one. */
const LARGEST_IN_PARTS = 64;

/** Undefined for a function that this does not know. */
export function calledIntrinsic(body: FunctionBody, name: string, call: Call): Ids | undefined {
  if (HINTS.test(name)) return [];
  const { numbers, values } = body;
  const [, operation] = /^llvm\.([a-z]+(?:\.sat|\.with\.overflow)?)/.exec(name) ?? [];
  if (operation === "memcpy" || operation === "memmove" || operation === "memset") {
    changeMemory(body, operation, call.arguments);
    return [];
  }
  const leaf =
    operation && call.returns.kind !== "void" && call.returns.kind !== "vector" ? body.leaf(call.returns) : undefined;
  if (!leaf || !operation) return undefined;
  const [a, b] = call.arguments.map((argument) => values.read(argument)[0]!);
  const compared = (predicate: string, left: IrValueId, right: IrValueId) =>
    comparedNumbers(numbers, predicate, leaf, left, right);
  const pick = (condition: IrValueId, whenTrue: IrValueId, whenFalse: IrValueId): Ids => [
    numbers.select(condition, whenTrue, whenFalse, carrierOf(leaf.kind)),
  ];
  const order = ORDERS[operation];
  if (order) return pick(compared(order, a!, b!), a!, b!);
  const floatOrder = FLOAT_ORDERS[operation];
  if (floatOrder) {
    const isFirst = numbers.binary("or", "i32", compared(floatOrder, a!, b!), compared("uno", b!, b!));
    return pick(isFirst, a!, b!);
  }
  if (operation === "abs") {
    const isNegative = compared("slt", a!, numbers.constant(leaf.kind, 0));
    const opposite = calculatedNumber(numbers, "sub", leaf, numbers.constant(leaf.kind, 0), a!);
    return pick(isNegative, opposite, a!);
  }
  if (operation === "ctlz" && leaf.kind === "i32") return [numbers.unary("i32.clz", a!, "i32")];
  if (operation === "usub.sat") return [saturating(numbers, "Sub", { kind: leaf.kind, signed: false }, a!, b!)];
  if (operation === "fabs") return [numbers.unary(`${leaf.kind}.abs` as IrUnop, a!, carrierOf(leaf.kind))];
  return undefined;
}

function changeMemory({ numbers, values }: FunctionBody, operation: string, args: readonly Value[]): void {
  const { builder } = numbers;
  const [target, source, length] = args as [Value, Value, Value];
  const [to, from] = [values.one(target), values.one(source)];
  const known = knownInteger(length);
  if (known !== undefined && known <= LARGEST_IN_PARTS && known % 4 === 0) {
    const words = Array.from({ length: known / 4 }, (_, index) => index * 4);
    const space = (value: Value) => (spaceOf(value) === 3 ? "group" : undefined);
    const value =
      operation === "memset"
        ? words.map(() => numbers.binary("mul", "i32", from, numbers.word(0x01010101)))
        : words.map((offset) => builder.emitMemoryLoad("int32", from, offset, "any", space(source)));
    words.forEach((offset, index) => builder.emitMemoryStore("int32", to, value[index]!, offset, "any", space(target)));
    return;
  }
  const size = numbers.integerAs(values.one(length), { kind: knownWidth(length), signed: false }, "i32");
  builder.emitMemoryBulk(operation === "memset" ? "fill" : "copy", to, from, size);
}

const knownWidth = ({ type }: Value): "i32" | "i64" => (type.kind === "integer" && type.bits === 64 ? "i64" : "i32");
