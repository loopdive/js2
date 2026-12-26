// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The names and the locals that the front end computes and stores as an i32, by a proof on the source.
 *
 * (#9526) On the Prepared lane there are none in most functions: `narrowIntegers` picks the numbers on the IR, for every
 * front end alike. It leaves out the functions that suspend, so those still get theirs here.
 */
import { ts } from "../../ts-api.js";
import { planI32Slots } from "../analysis/i32-slots.js";
import { suspends, type CheckedBounds } from "../analysis/loop-counter.js";
import { writtenInTopLevelFunction } from "../bindings/const-binding-writes.js";
import type { CounterPlan } from "../control-flow/checked-counter-loop.js";
import { widensLocalToDynamic } from "../dynamic/dynamic-local-widening.js";
import type { IrFromAstResolver } from "../from-ast.js";
import { onPreparedDynamicLane, type LaneResolver } from "../functions/prepared-lane.js";
import { computeI32PureNames, computesWithBigInt, type I32PureNames } from "./i32-pure-bitwise.js";

const picksWordsLate = (fn: ts.FunctionLikeDeclaration, resolver: LaneResolver): boolean =>
  onPreparedDynamicLane(resolver) && !suspends(fn);

/** The locals of `fn` that get an i32 slot. With `checked`, the ones that the loop declares whose bounds these are. */
export function i32SlotsOf(
  fn: ts.FunctionLikeDeclaration,
  resolver: LaneResolver,
  mutatedLets: ReadonlySet<string>,
  checked?: CheckedBounds,
): ReadonlySet<ts.VariableDeclaration> | undefined {
  return picksWordsLate(fn, resolver) ? undefined : planI32Slots(fn, mutatedLets, checked);
}

/**
 * (#8049) A local in the dynamic carrier (`widensLocalToDynamic`), or (#8377) created with a BigInt, is never an i32-pure
 * name; nor (#8378) is a variable of the module's initialization with a dynamic home, or one a function of the module
 * writes.
 */
export function i32PureNamesOf(
  fn: ts.FunctionLikeDeclaration,
  resolver: IrFromAstResolver | undefined,
  widenedStringLocals?: ReadonlySet<string>,
  checked?: CheckedBounds,
): I32PureNames {
  if (picksWordsLate(fn, resolver)) return new Set();
  return computeI32PureNames(
    fn,
    (d) =>
      widensLocalToDynamic(d, resolver, widenedStringLocals) ||
      writtenInTopLevelFunction(d) ||
      (ts.isIdentifier(d.name) && resolver?.resolveModuleBinding?.(d.name)?.type.kind === "dynamic") ||
      (d.initializer !== undefined && computesWithBigInt(d.initializer, resolver?.mayBeBigInt)),
    checked,
  );
}

/**
 * (#3760) The int32 storage of the locals a loop of `fn` declares, in the copy that has checked bounds. Where the
 * words are picked late, so are the copies (#9659): `checkLoopBounds` makes them on the IR.
 */
export function counterPlansOf(
  fn: ts.FunctionLikeDeclaration,
  { resolver }: { readonly resolver?: IrFromAstResolver },
  mutatedLets: ReadonlySet<string>,
  widenedStringLocals: ReadonlySet<string>,
): ((checked: CheckedBounds) => CounterPlan) | undefined {
  if (picksWordsLate(fn, resolver)) return undefined;
  return (checked) => ({
    i32PureNames: i32PureNamesOf(fn, resolver, widenedStringLocals, checked),
    i32Slots: i32SlotsOf(fn, resolver, mutatedLets, checked),
  });
}
