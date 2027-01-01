// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7106 S1e, #7562) What the lowering does with a function's own arguments object, by the one scope-correct answer
// of `ownArgumentsObjectUse` / `argumentsObjectOwner` (`analysis/ast-scope.ts`): the entry frame an invocation takes
// before a nested call can replace it, and `arguments.length` reads from its count. Element reads over the frame are
// `arguments-element-read.ts`. (#8383) A rest parameter's Array is the tail of the same entry.

import { ts } from "../../ts-api.js";
import {
  argumentsLengthReceiver,
  argumentsObjectOwner,
  argumentsUsePlan,
  hasArgumentsFrame,
  ownArgumentsObjectUse,
  hasClassArgumentsFrame,
  materializesStableArguments,
  mappedArgumentNames,
  needsArgumentsObject,
  rebindsStableArguments,
  withinWith,
} from "../analysis/ast-scope.js";
import { irBool } from "../numeric/boolean-brand.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import type { AstToIrOptions, ScopeBinding } from "../from-ast.js";
import type { IrFunctionBuilder } from "../builder.js";
import {
  IR_CLOSURE_ARGUMENT_EXTRA,
  IR_CLOSURE_ARGUMENTS,
  IR_CLOSURE_EXTRAS_VECTOR,
  irClosureVectorReference,
} from "../core/closure-invocation-callables.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../core/callable-bindings.js";
import { ARGUMENT_ARRAY_HELPER } from "../program/dynamic-realm-calls.js";
import { demoteToLegacy } from "../outcomes.js";
import { isClassFrameMethod, isGeneratorFunction } from "../async/generator-selection.js";
import { callReadsBinding } from "../modules/module-binding-script-var.js";
import { isDynamicFunction } from "../eval/function-site-texts.js";
import { isSimpleParameterList } from "../../shared/is-strict-function.js";
import { declareDynamicSlot, type SlotContext } from "./closure-captures.js";
import type { SourceNumberVectors } from "../dynamic/source-number-vectors.js";
import { dynamicCell } from "./entry-lexical-cells.js";
import type { PendingParameterBinding } from "./parameter-entry-bindings.js";

/**
 * (#7926) §10.2.11 steps 18-22: only sloppy code with a simple parameter list maps its arguments object onto its
 * formals; strict code's and a list with a default, a rest element or a pattern's is unmapped.
 */
function argumentsUnmapped(fn: ts.SignatureDeclaration, strict: boolean): boolean {
  return strict || !isSimpleParameterList(fn.parameters);
}

/**
 * Whether `fn`'s unit takes its own function object as a leading parameter, since no home holds it: each evaluation of
 * a class makes a new one of a generator or async method (#8124, #8364), and each run of a `Function` site a new one of
 * its text (#9348), whose arguments object has it as `callee`. (#9733) So does a Script's function whose binding is
 * rewritten, as the `checker` of the Prepared lane tells: no call by name reaches its body directly (`callReadsBinding`).
 * (#9735) A generator needs it even without `arguments`: its objects take their prototype from it.
 */
export const takesFunctionObject = (fn: ts.Node, checker?: ts.TypeChecker): boolean =>
  isClassFrameMethod(fn) ||
  (ts.isFunctionDeclaration(fn) &&
    materializesStableArguments(fn, true) &&
    ((!!checker && ts.isSourceFile(fn.parent) && callReadsBinding(checker, fn)) || isDynamicFunction(fn))) ||
  (!!checker && ts.isFunctionDeclaration(fn) && isGeneratorFunction(fn) && callReadsBinding(checker, fn));

/** The part of `fn`'s unit contract {@link takesFunctionObject} decides (`IrDirectCallSignature`). */
export const functionObjectContract = (
  fn: ts.Node,
  checker?: ts.TypeChecker,
): { readonly leadingFunctionObject?: true } =>
  takesFunctionObject(fn, checker) ? { leadingFunctionObject: true } : {};

/** The leading parameter of such a unit. */
export const leadingFunctionObject = (
  fn: ts.Node,
  builder: IrFunctionBuilder,
  checker?: ts.TypeChecker,
): IrValueId | undefined =>
  takesFunctionObject(fn, checker) ? builder.addParam("__function", irDynamic()) : undefined;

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
  /** An object frame's arguments, as the vector its object was made of; the scope binds the object (`arguments`). */
  readonly vector?: IrValueId;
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

/**
 * Install the invocation's own ordinary arguments object before evaluating the function body, from its arguments as a
 * vector: (#7929) the first `count` formals' incoming values, then the extras, taken before the count consumes them.
 * `callee` reads the invocation's function object: a closure's own, or (#8151) a top-level declaration's home. (#8269)
 * A body that rebinds the name gets the object in a slot marked as its `var`, which a `var` declaration names, or in a
 * cell where an arrow captures the binding. (#8900) An arrow captures the object of any other body.
 */
export function entryArgumentsObject(
  owner: ts.SignatureDeclaration,
  strict: boolean | undefined,
  callee: () => IrValueId,
  incoming: readonly IrValueId[],
  cx: SlotContext,
  scope: Map<string, ScopeBinding>,
): ArgumentsFrame | undefined {
  if (strict === undefined || !materializesStableArguments(owner, true)) return;
  const { builder } = cx;
  // A lifted declaration can take the same entry frame as a function expression.
  // Keep the object when a missing index could expose it through the prototype.
  if (strict && !scope.has("arguments") && argumentsUsePlan(owner).boundedReads)
    return functionArgumentsFrame(
      owner,
      incoming,
      { unselected: true, functionCodeStrict: strict, resolver: cx.resolver },
      builder,
    );
  const calleeValue = builder.emitCoerceToExternref(callee());
  const { count, vector: argv } = entryArguments(incoming, builder);
  const strictValue = builder.emitConst({ kind: "bool", value: argumentsUnmapped(owner, strict) }, irBool());
  const value = builder.emitCall(
    irIntrinsicFuncRef("js.object.create-arguments"),
    [argv, calleeValue, strictValue],
    irDynamic(),
  )!;
  if (!rebindsStableArguments(owner)) scope.set("arguments", { kind: "local", value, type: irDynamic() });
  else if (argumentsUsePlan(owner).inArrow)
    scope.set("arguments", { ...dynamicCell(value, builder), bodyVar: owner.body });
  else {
    const binding = declareDynamicSlot("arguments", owner.body, cx);
    builder.emitSlotWrite(binding.slotIndex, value);
    scope.set("arguments", binding);
  }
  const mapped = mappedArgumentNames(owner);
  if (strict || !mapped || !mapped.size) return { count, vector: argv };
  const parameters = new Set<string>();
  // Duplicate parameter names are resolved before consulting the actual arity (§10.4.4.7).
  // An absent rightmost duplicate has an independent undefined binding even when an earlier index was supplied.
  for (let i = incoming.length - 1; i >= 0; i--) {
    const name = (owner.parameters[i]!.name as ts.Identifier).text;
    if (!mapped.has(name) || parameters.has(name)) continue;
    const key = builder.emitCoerceToExternref(builder.emitStringConst(String(i)));
    const cell = builder.emitCall(
      irIntrinsicFuncRef("js.object.bind-argument"),
      [value, key, incoming[i]!],
      irVal({ kind: "externref" }),
    )!;
    parameters.add(name);
    scope.set(name, { kind: "mappedParameter", cell, type: irDynamic(), bodyVar: owner.body });
  }
  return { count, vector: argv };
}

/** The entry's count and its arguments as a vector: the extras are taken before the count consumes them. */
function entryArguments(
  incoming: readonly IrValueId[],
  builder: IrFunctionBuilder,
): { count: IrValueId; vector: IrValueId } {
  requireDynamicIncoming(incoming, builder);
  const extras = builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_EXTRAS_VECTOR), [], irVal({ kind: "externref" }))!;
  const count = builder.emitDynArgumentsLength(incoming.length);
  return { count, vector: incoming.length ? entryVector(incoming, count, extras, builder) : extras };
}

/**
 * What an entry takes of its invocation before a default's initializer or a nested call can replace it: the frame's
 * count, and (#8383) a rest parameter's Array (§10.2.11 step 26, §8.6.3 BindingRestElement), the raw value its binding
 * takes in place of its slot's one argument. The rest parameter, the last one, has a slot of its own in the signature:
 * the argument at its index arrives there and only the ones after it are extras, so its Array is the tail of the
 * arguments vector, which an object frame has taken already.
 */
export function takeEntry(
  pending: readonly PendingParameterBinding[],
  incoming: readonly IrValueId[],
  frame: ArgumentsFrame | undefined,
  builder: IrFunctionBuilder,
): readonly PendingParameterBinding[] {
  const rest = pending.find((binding) => binding.parameter.dotDotDotToken !== undefined);
  const entry = rest && frame?.vector === undefined ? entryArguments(incoming, builder) : undefined;
  if (frame) frame.count ??= entry?.count ?? builder.emitDynArgumentsLength(incoming.length);
  if (!rest) return pending;
  const start = builder.emitConst({ kind: "f64", value: incoming.length - 1 }, irVal({ kind: "f64" }));
  const vector = frame?.vector ?? entry!.vector;
  const rawValue = builder.emitCall(irRuntimeFuncRef(ARGUMENT_ARRAY_HELPER), [vector, start], irDynamic())!;
  return pending.map((binding) => (binding === rest ? { ...binding, rawValue } : binding));
}

/** The private cell is carried by closures; only these operations expose its JavaScript value to the body. */
export function readParameter(cell: IrValueId, builder: IrFunctionBuilder): IrValueId {
  return builder.emitCall(irIntrinsicFuncRef("js.object.read-parameter"), [cell], irDynamic())!;
}
export function writeParameter(cell: IrValueId, value: IrValueId, builder: IrFunctionBuilder): void {
  builder.emitCall(irIntrinsicFuncRef("js.object.write-parameter"), [cell, value], null);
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

/** (#8229) Whether the entry of a class member that has a frame builds it: on the Prepared path, in strict code. */
const servesClassMembers = (options: Pick<AstToIrOptions, "unselected" | "functionCodeStrict">): boolean =>
  options.unselected === true && options.functionCodeStrict === true;

/**
 * Everything an indexed read takes at entry, before a nested call can replace it. (#7717, #8464) A function
 * expression's, an object method's and an accessor's frame is a declaration's; (#8229) a class member's is served on the
 * Prepared path only.
 *
 * The caller sets `count` (`emitDynArgumentsLength`) after this returns, never before: reading the count clears the
 * published extras (`__extra_args`) this frame takes. The count stays the caller's because a declaration reads it only
 * once its parameter preamble has run, and a typed _init constructor takes no count.
 */
export function functionArgumentsFrame(
  fn: ts.SignatureDeclaration,
  incoming: readonly IrValueId[],
  options: Pick<AstToIrOptions, "unselected" | "functionCodeStrict" | "resolver">,
  builder: IrFunctionBuilder,
): ArgumentsFrame | undefined {
  if (!hasArgumentsFrame(fn)) return undefined;
  if (hasClassArgumentsFrame(fn) && !servesClassMembers(options)) return undefined;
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

/**
 * (#8151) A top-level declaration's entry frame: the arguments object where its entry builds one, whose `callee` is
 * the `functionObject` its unit takes or its home holds (`ownFunctionObject`), else the frame {@link functionArgumentsFrame} plans. A
 * body that needs an object without a home to read refuses.
 */
export function declarationArgumentsFrame(
  fn: ts.SignatureDeclaration,
  incoming: readonly IrValueId[],
  options: Pick<AstToIrOptions, "unselected" | "functionCodeStrict" | "resolver" | "ownFunctionObject">,
  builder: IrFunctionBuilder,
  scope: Map<string, ScopeBinding>,
  funcName: string,
  functionObject: IrValueId | undefined,
): ArgumentsFrame | undefined {
  const home = options.ownFunctionObject;
  // Class code is strict. CreateUnmappedArgumentsObject installs the throwing
  // callee accessor, so the mapped callee operand is never observed.
  const read =
    hasClassArgumentsFrame(fn) && servesClassMembers(options)
      ? () => builder.emitDynUndefined()
      : functionObject !== undefined
        ? () => functionObject
        : home && (() => builder.emitGlobalGet(home.globalRef, home.type));
  const cx = { builder, resolver: options.resolver, funcName };
  const object = read && entryArgumentsObject(fn, options.functionCodeStrict, read, incoming, cx, scope);
  if (object) return object;
  refuseArgumentsObjectUse(fn, options.unselected, funcName);
  return functionArgumentsFrame(fn, incoming, options, builder);
}

/** The count the frame took at entry; a frame without one (a constructor's) serves no indexed read. */
export function entryCount(frame: ArgumentsFrame): IrValueId {
  if (frame.count === undefined) demoteToLegacy("body-shape-rejected", ENTRY_REQUIRED);
  return frame.count;
}

/** What a read of an arguments object asks of the program. */
export interface ArgumentsResolver {
  readonly numberVectors?: Pick<SourceNumberVectors, "mayInheritElements">;
}

/** What a read of an arguments object asks of the function it is in. */
export interface ArgumentsReader {
  readonly argumentsFrame?: ArgumentsFrame;
  readonly resolver?: ArgumentsResolver;
  readonly scope: ReadonlyMap<string, ScopeBinding>;
  readonly funcName: string;
}

/**
 * The value of `expr` when it reads `arguments.length` of an arguments object: `entry`, the count the reading
 * function took at entry. `undefined` when `expr` reads no arguments object (a property of anything else, or of a
 * declared binding named `arguments`), or one the owner's entry built, whose `length` is a property.
 */
export function argumentsLengthRead(
  expr: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  { argumentsFrame, scope, funcName }: ArgumentsReader,
): IrValueId | undefined {
  const receiver = argumentsLengthReceiver(expr);
  const owner = receiver && argumentsObjectOwner(receiver);
  if (receiver === undefined || owner === undefined) return undefined;
  // (#9100) A `with` body reads the name through the statement's object.
  if (needsArgumentsObject(owner) && (scope.has("arguments") || withinWith(receiver, owner))) return undefined;
  const entry = argumentsFrame?.count;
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
  if (unselected && needsArgumentsObject(fn))
    demoteToLegacy("body-shape-rejected", `ir/from-ast: arguments object beyond arguments.length (${funcName})`);
}
