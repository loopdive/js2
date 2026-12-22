// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the front end asks about the Prepared dynamic-value lane before it lowers anything. A leaf module, so that both
 * the function lowerings and the member keys, which they reach through the iteration helpers, can ask.
 */
import type { IrType } from "../core/types.js";

/** The resolver (or host) answer the lane predicates read. */
export type LaneResolver = { createsFunctionObjects?(): boolean } | undefined;

/**
 * (#7354 F1b) Whether a closure is a function value with properties on this lane: the Prepared native dynamic lane
 * with native strings (`source-dynamic-contracts.ts`). There every closure literal that can become a value is created
 * as a function object (`emitFunctionObjectInit`) and may be stored as a member.
 */
export function createsFunctionObjects(resolver: LaneResolver): boolean {
  return resolver?.createsFunctionObjects?.() === true;
}

/**
 * (#7354 L0a, L0b) Whether the program is lowered on the Prepared dynamic-value lane, where the front end puts what it
 * cannot type into the carrier and its legalization implements JavaScript's conversions. That lane is exactly where
 * closures are function objects (one resolver answer, above); this name is for the sites that ask about the lane.
 */
export function onPreparedDynamicLane(resolver: LaneResolver): boolean {
  return createsFunctionObjects(resolver);
}

/**
 * (#8344) A closure value where closures are function objects: a member read or write on it, and a throw of it, box
 * it as its function value (`functionObjectDynamicValue`).
 */
export function isFunctionObjectValue(type: IrType, resolver: LaneResolver): boolean {
  return type.kind === "closure" && createsFunctionObjects(resolver);
}
