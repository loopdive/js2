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
  materializesStableArguments,
  type ArgumentsObjectOwner,
} from "./analysis/ast-scope.js";
import { irBool } from "./boolean-brand.js";
import { irDynamic, irVal, type IrValueId } from "./nodes.js";
import type { AstToIrOptions, ScopeBinding } from "./from-ast.js";
import { emitOwnDeclarationValue } from "./function-declaration-values.js";
import type { IrFunctionBuilder } from "./builder.js";
import {
  IR_CLOSURE_ARGUMENT_EXTRA,
  IR_CLOSURE_ARGUMENTS,
  IR_CLOSURE_EXTRAS_VECTOR,
  irClosureVectorReference,
} from "./core/closure-invocation-callables.js";
import { irIntrinsicFuncRef } from "./core/callable-bindings.js";
import { demoteToLegacy } from "./outcomes.js";
import { isSimpleParameterList } from "../shared/is-strict-function.js";

/**
 * (#7926) §10.2.11 steps 18-22: only sloppy code with a simple parameter list maps its arguments object onto its
 * formals; strict code's and a list with a default, a rest element or a pattern's is unmapped.
 */
function argumentsUnmapped(fn: ts.SignatureDeclaration, strict: boolean): boolean {
  return strict || !isSimpleParameterList(fn.parameters);
}

/** Per-invocation storage for a written index independent of its parameter (unmapped or originally omitted). */
interface MutablePosition {
  readonly value: number;
  readonly state: number;
}
/** (#7717) What a run-time key reads beyond the formals: the entry's extras as an argument vector. */
interface ComputedReads {
  readonly extrasVector: IrValueId;
}
export interface ArgumentsFrame {
  /** The entry count: an object frame takes it itself (after the extras), the caller takes every other frame's. */
  count?: IrValueId;
  readonly object?: { owner: ArgumentsObjectOwner; value: IrValueId };
  readonly indexed?: {
    owner: ts.SignatureDeclaration;
    incoming: readonly IrValueId[];
    extras: ReadonlyMap<number, IrValueId>;
    /** Present exactly when some read's key is computed; every formal is then the dynamic carrier. */
    computed?: ComputedReads;
    /** No index aliases its formal (`argumentsUnmapped`). */
    unmapped: boolean;
    slots: ReadonlyMap<number, MutablePosition>;
  };
}

type EntryOptions = Pick<AstToIrOptions, "unselected" | "functionCodeStrict" | "resolver">;

/**
 * The frame a declaration's unit takes at entry. Its function object is its home's value; module-init code owns
 * neither an arguments object nor a frame.
 */
export function declarationArgumentsFrame(
  fn: ts.SignatureDeclaration,
  options: EntryOptions & Pick<AstToIrOptions, "moduleInitUnit">,
  funcName: string,
  incoming: readonly IrValueId[],
  scope: Map<string, ScopeBinding>,
  builder: IrFunctionBuilder,
): ArgumentsFrame | undefined {
  const callee =
    !options.moduleInitUnit && ts.isFunctionDeclaration(fn)
      ? () => emitOwnDeclarationValue(fn, options.resolver, builder)
      : undefined;
  return entryArgumentsFrame(fn, options, funcName, incoming, scope, builder, callee, !options.moduleInitUnit);
}

/**
 * The frame an entry takes before evaluating its body: the function's own arguments object, bound as `arguments`,
 * else, where the entry serves them (`indexed`), what its indexed reads take.
 */
export function entryArgumentsFrame(
  owner: ts.SignatureDeclaration,
  options: EntryOptions,
  funcName: string,
  incoming: readonly IrValueId[],
  scope: Map<string, ScopeBinding>,
  builder: IrFunctionBuilder,
  callee: (() => IrValueId) | undefined,
  indexed: boolean | undefined,
): ArgumentsFrame | undefined {
  const frame = argumentsObjectFrame(owner, options, funcName, incoming, builder, callee);
  if (!frame) return indexed ? functionArgumentsFrame(owner, incoming, options, builder) : undefined;
  scope.set("arguments", { kind: "local", value: frame.object.value, type: irDynamic() });
  return frame;
}

/**
 * The invocation's own ordinary arguments object, from its arguments as a vector: (#7929) the first `count` formals'
 * incoming values, then the extras, taken before the count consumes them. `callee` emits the invocation's function
 * object. A use the entry cannot serve this way stays on the Prepared run-time abort path.
 */
function argumentsObjectFrame(
  owner: ts.SignatureDeclaration,
  { unselected, functionCodeStrict: strict }: EntryOptions,
  funcName: string,
  incoming: readonly IrValueId[],
  builder: IrFunctionBuilder,
  callee: (() => IrValueId) | undefined,
): (ArgumentsFrame & Required<Pick<ArgumentsFrame, "object">>) | undefined {
  if (!unselected) return;
  if (strict === undefined || !callee || !materializesStableArguments(owner)) {
    if (ownArgumentsObjectUse(owner) === "other")
      demoteToLegacy("body-shape-rejected", `ir/from-ast: arguments object beyond arguments.length (${funcName})`);
    return;
  }
  requireDynamicIncoming(incoming, builder);
  const extras = builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_EXTRAS_VECTOR), [], irVal({ kind: "externref" }))!;
  const count = builder.emitDynArgumentsLength(incoming.length);
  const argv = incoming.length ? entryVector(incoming, count, extras, builder) : extras;
  const strictValue = builder.emitConst({ kind: "bool", value: argumentsUnmapped(owner, strict) }, irBool());
  const value = builder.emitCall(
    irIntrinsicFuncRef("js.object.create-arguments"),
    [argv, builder.emitCoerceToExternref(callee()), strictValue],
    irDynamic(),
  )!;
  return { count, object: { owner, value } };
}

/** The invocation's arguments: the first `count` of its formals' incoming values, followed by `extras`. */
function entryVector(
  incoming: readonly IrValueId[],
  count: IrValueId,
  extras: IrValueId,
  builder: IrFunctionBuilder,
): IrValueId {
  const externref = irVal({ kind: "externref" });
  const formals = builder.emitCall(
    irClosureVectorReference(incoming.length),
    [count, ...incoming.map((value) => builder.emitCoerceToExternref(value))],
    externref,
  )!;
  const start = builder.emitConst({ kind: "f64", value: 0 }, irVal({ kind: "f64" }));
  return builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENTS), [formals, start, extras], externref)!;
}
export const ENTRY_REQUIRED = "indexed argument requires a dynamic parameter and its entry count";

/** A frame that reads the incoming values back as arguments needs them as passed: a specialised formal may not be. */
function requireDynamicIncoming(incoming: readonly IrValueId[], builder: IrFunctionBuilder): void {
  if (incoming.some((value) => builder.typeOf(value).kind !== "dynamic"))
    demoteToLegacy("body-shape-rejected", ENTRY_REQUIRED);
}

/**
 * Everything an indexed read takes at entry, before a nested call can replace it. (#7717) A function expression's
 * frame is a declaration's; a method or accessor takes none.
 *
 * The caller sets `count` (`emitDynArgumentsLength`) after this returns, never before: reading the count clears the
 * published extras (`__extra_args`) this frame takes. The count stays the caller's because a declaration reads it only
 * once its parameter preamble has run, and a constructor takes no count.
 */
function functionArgumentsFrame(
  fn: ts.SignatureDeclaration,
  incoming: readonly IrValueId[],
  options: EntryOptions,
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
    if (computedReads) requireDynamicIncoming(incoming, builder);
    const computed = computedReads && {
      extrasVector: builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_EXTRAS_VECTOR), [], irVal({ kind: "externref" }))!,
    };
    return {
      indexed: {
        owner: fn,
        incoming,
        extras: extraValues,
        ...(computed ? { computed } : {}),
        unmapped: argumentsUnmapped(fn, options.functionCodeStrict),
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
  frame: ArgumentsFrame | undefined,
  funcName: string,
): IrValueId | undefined {
  const receiver = argumentsLengthReceiver(expr);
  const owner = receiver && argumentsObjectOwner(receiver);
  if (owner === undefined || frame?.object?.owner === owner) return undefined;
  const entry = frame?.count;
  const use = ownArgumentsObjectUse(owner);
  if (entry === undefined || (use !== "length" && use !== "indexed"))
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: arguments.length outside its function's entry prologue (${funcName})`,
    );
  return entry;
}
