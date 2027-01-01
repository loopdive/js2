// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10986) Tests that a uint32 is an index below a length. `i32.trunc_sat_f64_s` of the number saturates past int32, which
 * costs a comparison and a choice for a number that is a word already. The word itself fails `word < length` there, as
 * no length has the high bit, so an index needs nothing else.
 */
import type { IrFunction, IrValueId } from "../core/nodes.js";
import { Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { readingOf } from "../packed/reading.js";
import { indexConversionsOf, indexTestOf } from "./index-conversions.js";
import { testedConversion } from "./index-variables.js";

export interface UnsignedIndexes {
  /** The conversions that the word of their number can take the place of. */
  readonly conversions: ReadonlySet<IrValueId>;
  /** The number of each test that such a conversion is exact: with the word, the test has to be `word >= 0`. */
  readonly exactTests: ReadonlyMap<IrValueId, IrValueId>;
  /** `exact & index < length`, which its second operand answers alone. */
  readonly indexTests: ReadonlySet<IrValueId>;
}

/** `canSaturate` says that a conversion is one of a number with a word that can have the high bit. */
export function unsignedIndexesOf(
  fn: IrFunction,
  defs: Definitions,
  canSaturate: (conversion: IrValueId) => boolean,
): UnsignedIndexes {
  const conversions = new Set<IrValueId>();
  const exactTests = new Map<IrValueId, IrValueId>();
  const indexTests = new Set<IrValueId>();
  const indexes = { conversions, exactTests, indexTests };
  if (!readingOf(fn).does(Op["i32.trunc_sat_f64_s"])) return indexes;
  const values = [...(defs.order as Iterable<IrValueId>)];
  const found = values.filter((value) => defs.operationOf(value) === Op["i32.trunc_sat_f64_s"] && canSaturate(value));
  if (found.length === 0) return indexes;
  const isIndex = indexConversionsOf(fn, defs);
  for (const conversion of found) if (isIndex[conversion]) conversions.add(conversion);
  for (const value of values) {
    const conversion = testedConversion(value, defs);
    if (conversion !== undefined && conversions.has(conversion)) exactTests.set(value, defs.operandOf(conversion, 0));
    else if (exactTests.has(defs.operandOf(value, 0)) && indexTestOf(value, defs)) indexTests.add(value);
  }
  return indexes;
}
