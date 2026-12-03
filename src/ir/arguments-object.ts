// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7106 S1e, #7562) What the lowering does with a function's own arguments object, by the one scope-correct answer
// of `ownArgumentsObjectUse` / `argumentsObjectOwner` (`analysis/ast-scope.ts`): it builds `arguments.length` reads
// from the entry count and indexed reads from the supplied parameter values or mapped bindings. (#7717) A run-time
// key reads the same positions, the extras through the entry's argument vector.

import { ts } from "../ts-api.js";
import {
  argumentElementKey,
  argumentsLengthReceiver,
  argumentsObjectOwner,
  argumentsUsePlan,
  ownArgumentsObjectUse,
} from "./analysis/ast-scope.js";
import { irDynamic, irVal, type IrValueId } from "./nodes.js";
import { irBool } from "./boolean-brand.js";
import type { AstToIrOptions } from "./from-ast.js";
import type { IrFunctionBuilder } from "./builder.js";
import {
  IR_CLOSURE_ARGUMENT,
  IR_CLOSURE_ARGUMENT_EXTRA,
  IR_CLOSURE_ARGUMENTS_EXTRAS,
} from "./core/closure-invocation-callables.js";
import { irIntrinsicFuncRef } from "./core/callable-bindings.js";
import { OBJECT_PROTOTYPE_ID, realmIntrinsicSelector } from "./program/builtin-prototype-keys.js";
import { demoteToLegacy } from "./outcomes.js";
import { emitVecIndex } from "./array-element-lowering.js";
import { JS_TAG_IDS } from "./js-tag-domain.js";

/** Per-invocation storage for a written index independent of its parameter (strict or originally omitted). */
interface MutablePosition {
  readonly value: number;
  readonly state: number;
}
export interface ArgumentsFrame {
  count?: IrValueId;
  readonly indexed?: {
    owner: ts.SignatureDeclaration;
    incoming: readonly IrValueId[];
    extras: ReadonlyMap<number, IrValueId>;
    /** (#7717) The entry's extras as an argument vector, taken when some read's key is computed. */
    extrasVector?: IrValueId;
    strict: boolean;
    slots: ReadonlyMap<number, MutablePosition>;
  };
}
type IndexedArguments = NonNullable<ArgumentsFrame["indexed"]>;

/** How the caller lowers the source a read names: a formal's current binding (written with `value`), a key. */
interface ArgumentSourceLowering {
  parameter(id: ts.Identifier, value?: IrValueId): IrValueId;
  key(expr: ts.Expression): IrValueId;
}

/**
 * Everything an indexed read takes at entry, before a nested call can replace it. (#7717) A function expression's
 * frame is a declaration's; a method or accessor takes none.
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
      const offset = positionState(builder, (index - incoming.length) | 0);
      extraValues.set(index, builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENT_EXTRA), [offset], irDynamic())!);
    }
    const extrasVector = computedReads
      ? builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENTS_EXTRAS), [], irVal({ kind: "externref" }))!
      : undefined;
    return {
      indexed: {
        owner: fn,
        incoming,
        extras: extraValues,
        ...(extrasVector === undefined ? {} : { extrasVector }),
        strict: options.functionCodeStrict,
        slots,
      },
    };
  }
  return use === "none" ? undefined : {};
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

// Wasm locals start at zero, so an untouched position needs no initialization.
const initial = 0;
const stored = 1;
const deleted = 2;

function positionState(builder: IrFunctionBuilder, state: number): IrValueId {
  return builder.emitConst({ kind: "i32", value: state }, irVal({ kind: "i32" }));
}

const unsupported = (builder: IrFunctionBuilder): IrValueId =>
  builder.emitBox(builder.emitIntrinsic("js.value.unsupported", []), irDynamic());

/** A missing position reads through to Object.prototype, which only the run-time abort answers when it has `key`. */
function checkedMissingArgument(builder: IrFunctionBuilder, key: () => IrValueId, absent: () => IrValueId): IrValueId {
  const selector = builder.emitConst(
    { kind: "i32", value: realmIntrinsicSelector(OBJECT_PROTOTYPE_ID) },
    irVal({ kind: "i32" }),
  );
  const proto = builder.emitCall(irIntrinsicFuncRef("js.object.intrinsic"), [selector], irVal({ kind: "externref" }))!;
  const inherited = builder.emitCall(
    irIntrinsicFuncRef("js.object.has"),
    [proto, builder.emitCoerceToExternref(key())],
    irBool(),
  )!;
  return builder.emitIfElseValue(inherited, () => unsupported(builder), absent, irDynamic());
}

/** The entry count, with the entry values a read takes from; each must be the dynamic carrier. */
function entryCount(frame: ArgumentsFrame, entries: readonly (IrValueId | undefined)[], builder: IrFunctionBuilder) {
  if (
    frame.count === undefined ||
    entries.some((entry) => entry === undefined || builder.typeOf(entry).kind !== "dynamic")
  )
    demoteToLegacy("body-shape-rejected", "indexed argument requires a dynamic parameter and its entry count");
  return frame.count;
}

/** The parameter a supplied sloppy position shares its value with; none for strict code or an extra position. */
function mappedParameter(args: IndexedArguments, index: number, site: ts.Node, checker: ts.TypeChecker | undefined) {
  if (args.strict || index >= args.incoming.length) return undefined;
  const name = args.owner.parameters[index]!.name as ts.Identifier;
  const symbol = checker?.getSymbolAtLocation(name);
  if (!symbol || checker?.resolveName(name.text, site, ts.SymbolFlags.Value, false) !== symbol)
    demoteToLegacy("body-shape-rejected", "mapped arguments index needs the original parameter binding");
  return name;
}

/** The key of a read whose receiver belongs to this invocation's indexed plan: a literal position, or `"computed"`. */
export function plannedArgumentRead(expr: ts.ElementAccessExpression, frame: ArgumentsFrame | undefined) {
  const owner = frame?.indexed?.owner;
  if (!owner || !ts.isIdentifier(expr.expression) || argumentsObjectOwner(expr.expression) !== owner) return undefined;
  return argumentElementKey(expr, owner);
}

interface ArgumentReadScope {
  readonly argumentsFrame?: ArgumentsFrame;
  readonly builder: IrFunctionBuilder;
  readonly checker?: ts.TypeChecker;
  readonly funcName: string;
}

/** Strict arguments preserve the incoming value. Sloppy simple parameters share their current binding. */
export function indexedArgumentAccess(
  expr: ts.ElementAccessExpression,
  scope: ArgumentReadScope,
  source: ArgumentSourceLowering,
  operation?: "delete" | (() => IrValueId),
): IrValueId | undefined {
  const { argumentsFrame: frame, builder, checker, funcName } = scope;
  if (operation === undefined) {
    const length = argumentsLengthRead(expr, frame?.count, funcName);
    if (length !== undefined) return length;
  }
  const args = frame?.indexed;
  if (!args) return undefined;
  const index = plannedArgumentRead(expr, frame);
  if (index === undefined) return undefined;
  if (index === "computed")
    return computedArgumentRead(expr, args, entryCount(frame, args.incoming, builder), scope, source);
  const slot = args.slots.get(index);
  if (operation !== undefined && !slot)
    demoteToLegacy("body-shape-rejected", "indexed mutation without a writable arguments position");
  if (operation === "delete") {
    builder.emitSlotWrite(slot!.state, positionState(builder, deleted));
    return builder.emitConst({ kind: "i32", value: 1 }, irBool());
  }

  const entry = args.incoming[index] ?? args.extras.get(index);
  const count = entryCount(frame, [entry], builder);
  const rhs = operation?.();
  const detached = (read: () => IrValueId) => {
    if (rhs === undefined) return read();
    builder.emitSlotWrite(slot!.value, rhs);
    builder.emitSlotWrite(slot!.state, positionState(builder, stored));
    return rhs;
  };
  const missing = () =>
    checkedMissingArgument(
      builder,
      () => builder.emitBox(builder.emitStringConst(String(index)), irDynamic()),
      () => detached(() => builder.emitDynUndefined()),
    );
  const fromEntry = () => {
    const offset = builder.emitConst({ kind: "f64", value: index }, irVal({ kind: "f64" }));
    const supplied = builder.emitBinary("f64.gt", count, offset, irBool());
    return builder.emitIfElseValue(
      supplied,
      () => {
        const name = mappedParameter(args, index, expr, checker);
        return name ? source.parameter(name, rhs) : detached(() => entry!);
      },
      missing,
      irDynamic(),
    );
  };
  if (!slot) return fromEntry();
  const state = builder.emitSlotRead(slot.state);
  return builder.emitIfElseValue(
    builder.emitBinary("i32.eq", state, positionState(builder, initial), irBool()),
    fromEntry,
    () =>
      builder.emitIfElseValue(
        builder.emitBinary("i32.eq", state, positionState(builder, deleted), irBool()),
        missing,
        () => detached(() => builder.emitSlotReadAs(slot.value, irDynamic())),
        irDynamic(),
      ),
    irDynamic(),
  );
}

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

/**
 * (#7717) A read whose key is evaluated at run time, in a function with no indexed writes. A key that is not a Number
 * (a string may name `length` or a non-index property) is the run-time abort.
 */
function computedArgumentRead(
  expr: ts.ElementAccessExpression,
  args: IndexedArguments,
  count: IrValueId,
  scope: ArgumentReadScope,
  source: ArgumentSourceLowering,
): IrValueId {
  const { builder } = scope;
  const key = source.key(expr.argumentExpression);
  const read = (number: IrValueId) => numberKeyRead(expr, number, args, count, scope, source);
  const type = builder.typeOf(key);
  if (type.kind === "dynamic")
    return builder.emitIfElseValue(
      builder.emitIntrinsic("js.value.is_number", [builder.emitCoerceToExternref(key)]),
      () => read(builder.emitDynToNumber(key)),
      () => unsupported(builder),
      irDynamic(),
    );
  if (type.kind !== "val" || (type.val.kind !== "f64" && type.val.kind !== "i32"))
    demoteToLegacy("body-shape-rejected", "a computed arguments key must be a number or a dynamic value");
  return read(type.val.kind === "i32" ? builder.emitUnary("f64.convert_i32_s", key, F64) : key);
}

/** A Number key's position: a supplied formal, a supplied extra (from the entry's argument vector), or a missing one. */
function numberKeyRead(
  expr: ts.ElementAccessExpression,
  number: IrValueId,
  args: IndexedArguments,
  count: IrValueId,
  { builder, checker }: ArgumentReadScope,
  source: ArgumentSourceLowering,
): IrValueId {
  const index = emitVecIndex(number, false, { builder });
  const position = builder.emitUnary("f64.convert_i32_s", index, F64);
  const supplied = builder.emitBinary(
    "i32.and",
    builder.emitBinary("i32.ge_s", index, builder.emitConst({ kind: "i32", value: 0 }, I32), irBool()),
    builder.emitBinary("f64.lt", position, count, irBool()),
    irBool(),
  );
  const formals = args.incoming.length;
  const suppliedAt = (formal: number): IrValueId => {
    if (formal === formals) {
      const offset = builder.emitBinary(
        "f64.sub",
        position,
        builder.emitConst({ kind: "f64", value: formals }, F64),
        F64,
      );
      return builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENT), [args.extrasVector!, offset], irDynamic())!;
    }
    return builder.emitIfElseValue(
      builder.emitBinary("i32.eq", index, builder.emitConst({ kind: "i32", value: formal }, I32), irBool()),
      () => {
        const name = mappedParameter(args, formal, expr, checker);
        return name ? source.parameter(name) : args.incoming[formal]!;
      },
      () => suppliedAt(formal + 1),
      irDynamic(),
    );
  };
  const propertyKey = () =>
    builder.emitBox(builder.emitDynToString(builder.emitBox(number, irDynamic(JS_TAG_IDS.NumberF64))), irDynamic());
  return builder.emitIfElseValue(
    supplied,
    () => suppliedAt(0),
    () => checkedMissingArgument(builder, propertyKey, () => builder.emitDynUndefined()),
    irDynamic(),
  );
}
