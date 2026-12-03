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
  IR_CLOSURE_EXTRAS_VECTOR,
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
type IndexedArguments = NonNullable<ArgumentsFrame["indexed"]>;

/** How the caller lowers the source a read names: a formal's current binding (written with `value`), a key. */
interface ArgumentSourceLowering {
  parameter(id: ts.Identifier, value?: IrValueId): IrValueId;
  key(expr: ts.Expression): IrValueId;
}

const ENTRY_REQUIRED = "indexed argument requires a dynamic parameter and its entry count";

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
      const offset = i32Const(builder, (index - incoming.length) | 0);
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

function i32Const(builder: IrFunctionBuilder, value: number): IrValueId {
  return builder.emitConst({ kind: "i32", value }, irVal({ kind: "i32" }));
}

function unsupported(builder: IrFunctionBuilder): IrValueId {
  return builder.emitBox(builder.emitIntrinsic("js.value.unsupported", []), irDynamic());
}

/** A missing position reads through to Object.prototype, which only the run-time abort answers when it has `key`. */
function checkedMissingArgument(builder: IrFunctionBuilder, key: () => IrValueId, absent: () => IrValueId): IrValueId {
  const selector = i32Const(builder, realmIntrinsicSelector(OBJECT_PROTOTYPE_ID));
  const proto = builder.emitCall(irIntrinsicFuncRef("js.object.intrinsic"), [selector], irVal({ kind: "externref" }))!;
  const inherited = builder.emitCall(
    irIntrinsicFuncRef("js.object.has"),
    [proto, builder.emitCoerceToExternref(key())],
    irBool(),
  )!;
  return builder.emitIfElseValue(inherited, () => unsupported(builder), absent, irDynamic());
}

/** The count the frame took at entry; a frame without one (a constructor's) serves no indexed read. */
function entryCount(frame: ArgumentsFrame): IrValueId {
  if (frame.count === undefined) demoteToLegacy("body-shape-rejected", ENTRY_REQUIRED);
  return frame.count;
}

/** The key of a read whose receiver belongs to this invocation's indexed plan: a literal position, or computed. */
export function plannedArgumentRead(expr: ts.ElementAccessExpression, frame: ArgumentsFrame | undefined) {
  const args = frame?.indexed;
  if (!args || !ts.isIdentifier(expr.expression) || argumentsObjectOwner(expr.expression) !== args.owner)
    return undefined;
  const key = argumentElementKey(expr, args.owner);
  return key === "computed" ? args.computed : key;
}

interface ArgumentReadScope {
  readonly argumentsFrame?: ArgumentsFrame;
  readonly builder: IrFunctionBuilder;
  readonly checker?: ts.TypeChecker;
  readonly funcName: string;
}
/** One planned read: its site, the frame it reads, and how the caller lowers what it names. */
interface ArgumentRead {
  readonly expr: ts.ElementAccessExpression;
  readonly args: IndexedArguments;
  readonly scope: ArgumentReadScope;
  readonly source: ArgumentSourceLowering;
}

/**
 * A supplied position: the parameter a sloppy formal shares its value with (written with `rhs`), else `unmapped`
 * (strict code, an extra position).
 */
function suppliedPosition(
  { expr, args, scope: { checker }, source }: ArgumentRead,
  index: number,
  unmapped: () => IrValueId,
  rhs?: IrValueId,
): IrValueId {
  if (args.strict || index >= args.incoming.length) return unmapped();
  const name = args.owner.parameters[index]!.name as ts.Identifier;
  const symbol = checker?.getSymbolAtLocation(name);
  if (!symbol || checker?.resolveName(name.text, expr, ts.SymbolFlags.Value, false) !== symbol)
    demoteToLegacy("body-shape-rejected", "mapped arguments index needs the original parameter binding");
  return source.parameter(name, rhs);
}

/** Strict arguments preserve the incoming value. Sloppy simple parameters share their current binding. */
export function indexedArgumentAccess(
  expr: ts.ElementAccessExpression,
  scope: ArgumentReadScope,
  source: ArgumentSourceLowering,
  operation?: "delete" | (() => IrValueId),
): IrValueId | undefined {
  const { argumentsFrame: frame, builder, funcName } = scope;
  if (operation === undefined) {
    const length = argumentsLengthRead(expr, frame?.count, funcName);
    if (length !== undefined) return length;
  }
  const args = frame?.indexed;
  const index = plannedArgumentRead(expr, frame);
  if (!args || index === undefined) return undefined;
  const site: ArgumentRead = { expr, args, scope, source };
  if (typeof index !== "number") return computedArgumentRead(site, index.extrasVector, entryCount(frame));
  const slot = args.slots.get(index);
  if (operation !== undefined && !slot)
    demoteToLegacy("body-shape-rejected", "indexed mutation without a writable arguments position");
  if (operation === "delete") {
    builder.emitSlotWrite(slot!.state, i32Const(builder, deleted));
    return builder.emitConst({ kind: "i32", value: 1 }, irBool());
  }

  const entry = args.incoming[index] ?? args.extras.get(index);
  const count = entryCount(frame);
  if (entry === undefined || builder.typeOf(entry).kind !== "dynamic")
    demoteToLegacy("body-shape-rejected", ENTRY_REQUIRED);
  const rhs = operation?.();
  const detached = (read: () => IrValueId) => {
    if (rhs === undefined) return read();
    builder.emitSlotWrite(slot!.value, rhs);
    builder.emitSlotWrite(slot!.state, i32Const(builder, stored));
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
    const read = () => suppliedPosition(site, index, () => detached(() => entry), rhs);
    return builder.emitIfElseValue(supplied, read, missing, irDynamic());
  };
  if (!slot) return fromEntry();
  const state = builder.emitSlotRead(slot.state);
  return builder.emitIfElseValue(
    builder.emitBinary("i32.eq", state, i32Const(builder, initial), irBool()),
    fromEntry,
    () =>
      builder.emitIfElseValue(
        builder.emitBinary("i32.eq", state, i32Const(builder, deleted), irBool()),
        missing,
        () => detached(() => builder.emitSlotReadAs(slot.value, irDynamic())),
        irDynamic(),
      ),
    irDynamic(),
  );
}

/**
 * (#7717) A read whose key is evaluated at run time, in a function with no indexed writes. A dynamic key that is not
 * a Number (a string may name `length` or a non-index property) is the run-time abort. An `i32` key demotes: it may
 * be a boolean (`arguments[a > b]` names the property "true"), and no brand proves an `i32` a Number.
 */
function computedArgumentRead(site: ArgumentRead, extrasVector: IrValueId, count: IrValueId): IrValueId {
  const { builder } = site.scope;
  const key = site.source.key(site.expr.argumentExpression);
  const read = (number: IrValueId) => numberKeyRead(site, number, extrasVector, count);
  const type = builder.typeOf(key);
  if (type.kind === "dynamic")
    return builder.emitIfElseValue(
      builder.emitIntrinsic("js.value.is_number", [builder.emitCoerceToExternref(key)]),
      () => read(builder.emitDynToNumber(key)),
      () => unsupported(builder),
      irDynamic(),
    );
  if (type.kind !== "val" || type.val.kind !== "f64")
    demoteToLegacy("body-shape-rejected", "a computed arguments key must be a number or a dynamic value");
  return read(key);
}

/** A Number key's position: a supplied formal, a supplied extra (from the entry's argument vector), or a missing one. */
function numberKeyRead(site: ArgumentRead, number: IrValueId, extrasVector: IrValueId, count: IrValueId): IrValueId {
  const { builder } = site.scope;
  const index = emitVecIndex(number, false, { builder });
  const position = builder.emitUnary("f64.convert_i32_s", index, irVal({ kind: "f64" }));
  const supplied = builder.emitBinary(
    "i32.and",
    builder.emitBinary("i32.ge_s", index, i32Const(builder, 0), irBool()),
    builder.emitBinary("f64.lt", position, count, irBool()),
    irBool(),
  );
  const formals = site.args.incoming.length;
  const suppliedAt = (formal: number): IrValueId => {
    if (formal === formals) {
      const base = builder.emitConst({ kind: "f64", value: formals }, irVal({ kind: "f64" }));
      const offset = builder.emitBinary("f64.sub", position, base, irVal({ kind: "f64" }));
      return builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENT), [extrasVector, offset], irDynamic())!;
    }
    return builder.emitIfElseValue(
      builder.emitBinary("i32.eq", index, i32Const(builder, formal), irBool()),
      () => suppliedPosition(site, formal, () => site.args.incoming[formal]!),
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
