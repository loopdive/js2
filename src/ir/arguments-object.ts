// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7106 S1e, #7562) What the lowering does with a function's own arguments object, by the one scope-correct answer
// of `ownArgumentsObjectUse` / `argumentsObjectOwner` (`analysis/ast-scope.ts`): the entry frame an invocation takes
// before a nested call can replace it, and `arguments.length` reads from its count. Element reads over the frame are
// `arguments-element-read.ts`.

import { ts } from "../ts-api.js";
import {
  argumentsLengthReceiver,
  argumentsObjectOwner,
  argumentsUsePlan,
  ownArgumentsObjectUse,
} from "./analysis/ast-scope.js";
import { irDynamic, irVal, type IrValueId } from "./nodes.js";
import type { AstToIrOptions } from "./from-ast.js";
import type { IrFunctionBuilder } from "./builder.js";
import { IR_CLOSURE_ARGUMENT_EXTRA, IR_CLOSURE_EXTRAS_VECTOR } from "./core/closure-invocation-callables.js";
import { irIntrinsicFuncRef } from "./core/callable-bindings.js";
import { demoteToLegacy } from "./outcomes.js";

/** Per-invocation storage for a written index independent of its parameter (strict or originally omitted). */
interface MutablePosition {
  readonly value: number;
  readonly state: number;
}
/** (#7717) What a run-time key reads beyond the formals: the entry's extras as an argument vector. */
interface ComputedReads {
  readonly extrasVector: IrValueId;
}
export interface ArgumentsFrame {
  count?: IrValueId;
  readonly indexed?: {
    owner: ts.SignatureDeclaration;
    incoming: readonly IrValueId[];
    extras: ReadonlyMap<number, IrValueId>;
    /** Present exactly when some read's key is computed; every formal is then the dynamic carrier. */
    computed?: ComputedReads;
    strict: boolean;
    slots: ReadonlyMap<number, MutablePosition>;
  };
}

export const ENTRY_REQUIRED = "indexed argument requires a dynamic parameter and its entry count";

/**
 * Everything an indexed read takes at entry, before a nested call can replace it. (#7717) A function expression's
 * frame is a declaration's; a method or accessor takes none.
 *
 * The caller sets `count` (`emitDynArgumentsLength`) after this returns, never before: reading the count clears the
 * published extras (`__extra_args`) this frame takes. The count stays the caller's because a declaration reads it only
 * once its parameter preamble has run, and a constructor takes no count.
 */
export function functionArgumentsFrame(
  fn: ts.SignatureDeclaration,
  incoming: readonly IrValueId[],
  options: Pick<AstToIrOptions, "unselected" | "functionCodeStrict" | "resolver">,
  builder: IrFunctionBuilder,
): ArgumentsFrame | undefined {
  if (!ts.isFunctionDeclaration(fn) && !ts.isFunctionExpression(fn)) return undefined;
  const { use, writes, deletes, extras, computedReads } = argumentsUsePlan(fn);
  if (use === "indexed" && options.unselected && options.functionCodeStrict !== undefined) {
    const slots = new Map<number, MutablePosition>();
    for (const i of new Set([...writes, ...deletes])) {
      const storage = options.resolver?.resolveDynamic?.();
      if (!storage) demoteToLegacy("param-shape-rejected", "indexed arguments mutation needs dynamic local storage");
      slots.set(i, {
        value: builder.declareSlot(`arguments[${i}]`, storage),
        state: builder.declareSlot(`arguments[${i}] state`, { kind: "i32" }),
      });
    }
    const extraValues = new Map<number, IrValueId>();
    for (const index of extras) {
      const offset = builder.emitConst({ kind: "i32", value: (index - incoming.length) | 0 }, irVal({ kind: "i32" }));
      extraValues.set(index, builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENT_EXTRA), [offset], irDynamic())!);
    }
    if (computedReads && incoming.some((value) => builder.typeOf(value).kind !== "dynamic"))
      demoteToLegacy("body-shape-rejected", ENTRY_REQUIRED);
    const computed = computedReads && {
      extrasVector: builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_EXTRAS_VECTOR), [], irVal({ kind: "externref" }))!,
    };
    return {
      indexed: {
        owner: fn,
        incoming,
        extras: extraValues,
        ...(computed ? { computed } : {}),
        strict: options.functionCodeStrict,
        slots,
      },
    };
  }
  return use === "none" ? undefined : {};
}

/** The count the frame took at entry; a frame without one (a constructor's) serves no indexed read. */
export function entryCount(frame: ArgumentsFrame): IrValueId {
  if (frame.count === undefined) demoteToLegacy("body-shape-rejected", ENTRY_REQUIRED);
  return frame.count;
}

/**
 * The value of `expr` when it reads `arguments.length` of an arguments object: `entry`, the count the reading
 * function took at entry. `undefined` when `expr` reads no arguments object (a property of anything else, or of a
 * declared binding named `arguments`).
 */
export function argumentsLengthRead(
  expr: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  entry: IrValueId | undefined,
  funcName: string,
): IrValueId | undefined {
  const receiver = argumentsLengthReceiver(expr);
  const owner = receiver && argumentsObjectOwner(receiver);
  if (owner === undefined) return undefined;
  const use = ownArgumentsObjectUse(owner);
  if (entry === undefined || (use !== "length" && use !== "indexed"))
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: arguments.length outside its function's entry prologue (${funcName})`,
    );
  return entry;
}

/** A body needing a materialized arguments object stays on the Prepared run-time abort path. */
export function refuseArgumentsObjectUse(fn: ts.SignatureDeclaration, unselected: true | undefined, funcName: string) {
  if (unselected && ownArgumentsObjectUse(fn) === "other")
    demoteToLegacy("body-shape-rejected", `ir/from-ast: arguments object beyond arguments.length (${funcName})`);
}
