// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** An Iterator Record (§7.4.1) as one value of the program: the argument vector « iterator, next ». */
import type { IrValueId } from "../core/nodes.js";
import type { RecordRead } from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, vectorOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";

/** The record the vector `pair` holds. */
export function recordIn(b: ObjectStaticBuilders, pair: IrValueId): RecordRead {
  const [iterator, next] = [argumentOf(b, pair, 0), argumentOf(b, pair, 1)];
  return { record: { iterator: iterator.value, next: next.value }, instrs: [...iterator.instrs, ...next.instrs] };
}

/** The vector of the record `read` answers. */
export const pairOf =
  (b: ObjectStaticBuilders, { instrs, record }: RecordRead): Arm =>
  (r) => [...instrs, ...vectorOf(b, [record.iterator, record.next], r)];
