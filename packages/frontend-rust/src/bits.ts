// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Counts and swaps in the bits of integers of every width. A count is an i32. */
import type { IrUnop, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { RustType } from "./mir.js";
import { bitsOf, carrierOf, type Numbers } from "./numbers.js";
import type { Value } from "./places.js";

const wrapped = (numbers: Numbers, count: IrValueId, carrier: "i32" | "i64"): IrValueId =>
  carrier === "i64" ? numbers.unary("i32.wrap_i64", count, "i32") : count;

/** The bits of a narrow number, with zeros above. */
function plain(numbers: Numbers, value: IrValueId, bits: number): IrValueId {
  return bits < 32 ? numbers.binary("and", "i32", value, numbers.word(2 ** bits - 1)) : value;
}

export function countOfBits(numbers: Numbers, { pieces }: RustType, value: Value): IrValueId {
  const counts = pieces!.map(([, kind], index) => {
    const carrier = carrierOf(kind) as "i32" | "i64";
    const bits = plain(numbers, value[index]!, bitsOf(kind));
    return wrapped(numbers, numbers.unary(`${carrier}.popcnt` as IrUnop, bits, carrier), carrier);
  });
  return counts.reduce((sum, count) => numbers.add(sum, count));
}

/** `clz`: above the highest one. `ctz`: below the lowest. All bits of a zero. */
export function countOfZeros(numbers: Numbers, { pieces }: RustType, value: Value, name: "clz" | "ctz"): IrValueId {
  const kind = pieces![0]![1];
  const carrier = carrierOf(kind) as "i32" | "i64";
  const count = (of: IrValueId) =>
    wrapped(numbers, numbers.unary(`${carrier}.${name}` as IrUnop, of, carrier), carrier);
  if (value.length === 2) {
    const [near, far] = name === "ctz" ? value : [value[1], value[0]];
    const isEmpty = numbers.isZero(near!, "i64");
    return numbers.select(isEmpty, numbers.moved(count(far!), 64), count(near!), "i32");
  }
  const bits = bitsOf(kind);
  if (bits >= 32) return count(value[0]!);
  if (name === "clz") return numbers.moved(count(plain(numbers, value[0]!, bits)), bits - 32);
  return count(numbers.binary("or", "i32", value[0]!, numbers.word(2 ** bits)));
}

/** The groups of `smallest` bits in the opposite order. */
export function reversed(numbers: Numbers, { pieces }: RustType, value: Value, smallest: 1 | 8): Value {
  const swapped = pieces!.map(([, kind], index) => {
    const carrier = carrierOf(kind) as "i32" | "i64";
    const bits = bitsOf(kind);
    let result = value[index]!;
    // Halves first, then the halves of these.
    for (let width = bits / 2; width >= smallest; width /= 2) {
      const mask = Array.from({ length: bits / width / 2 }).reduce<bigint>(
        (all) => (all << BigInt(2 * width)) | ((1n << BigInt(width)) - 1n),
        0n,
      );
      const [low, by] = [numbers.constant(carrier, mask), numbers.constant(carrier, width)];
      const up = numbers.binary("shl", carrier, numbers.binary("and", carrier, result, low), by);
      const down = numbers.binary("and", carrier, numbers.binary("shr_u", carrier, result, by), low);
      result = numbers.binary("or", carrier, up, down);
    }
    return numbers.narrowed(kind, result);
  });
  return swapped.reverse();
}
