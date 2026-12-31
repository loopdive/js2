// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the front end asks about the Prepared dynamic-value lane before it lowers anything. A leaf module, so that both
 * the function lowerings and the member keys, which they reach through the iteration helpers, can ask.
 */
import type { IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { ScopeBinding } from "../from-ast.js";
import type { IrFunctionBuilder } from "../builder.js";
import { referenceStorage } from "../classes/sealed-values.js";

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

/** What a native probe ahead of the source statements asks about the function it is emitted into. */
export interface SpeculativeHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: LaneResolver;
  readonly scope: ReadonlyMap<string, ScopeBinding>;
  readonly sourceMap?: unknown;
  readonly noEarlyReturn?: boolean;
  readonly objectEnvironment?: unknown;
}

/** (#9698) What stands for `this` where a probe looks at it as a general object: nothing where it is a struct. */
export function receiverToProbe({
  builder,
  scope,
}: Pick<SpeculativeHost, "builder" | "scope">): ScopeBinding | undefined {
  const receiver = scope.get("this");
  return receiver?.kind === "local" && referenceStorage(builder, receiver.value) ? undefined : receiver;
}

/**
 * The dynamic `this` such a probe may read before the statements it stands for. Each probe decides for itself whether
 * a `with` object environment rules it out.
 */
export function speculativeReceiver(host: SpeculativeHost): IrValueId | undefined {
  if (host.sourceMap || host.noEarlyReturn || !onPreparedDynamicLane(host.resolver)) return;
  const receiver = receiverToProbe(host);
  if (receiver?.kind === "local" && receiver.type.kind === "dynamic") return receiver.value;
}

/**
 * (#8344) A closure value where closures are function objects: a member read or write on it, and a throw of it, box
 * it as its function value (`functionObjectDynamicValue`).
 */
export function isFunctionObjectValue(type: IrType, resolver: LaneResolver): boolean {
  return type.kind === "closure" && createsFunctionObjects(resolver);
}
