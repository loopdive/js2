// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7106 S1e, #7562) An element of a function's own arguments object, over the entry frame `arguments-object.ts`
// builds: a literal position reads the supplied parameter value or its mapped binding, and may be written or deleted
// through the frame's slots. (#7717) A run-time key reads the same positions, the extras through the entry's argument
// vector.

import { ts } from "../../ts-api.js";
import { argumentElementKey, argumentsObjectOwner } from "../analysis/ast-scope.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { OBJECT_PROTOTYPE_ID, realmIntrinsicSelector } from "../program/builtin-prototype-keys.js";
import { demoteToLegacy } from "../outcomes.js";
import { emitUnsupportedValue } from "../dynamic/unsupported-value.js";
import { emitVecIndex } from "../arrays/array-element-lowering.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import {
  argumentsLengthRead,
  entryCount,
  ENTRY_REQUIRED,
  type ArgumentsFrame,
  type ArgumentsReader,
} from "./arguments-object.js";

type IndexedArguments = NonNullable<ArgumentsFrame["indexed"]>;

/** How the caller lowers the source a read names: a formal's current binding (written with `value`), a key. */
interface ArgumentSourceLowering {
  parameter(id: ts.Identifier, value?: IrValueId): IrValueId;
  key(expr: ts.Expression): IrValueId;
}

// Wasm locals start at zero, so an untouched position needs no initialization.
const initial = 0;
const stored = 1;
const deleted = 2;

function i32Const(builder: IrFunctionBuilder, value: number): IrValueId {
  return builder.emitConst({ kind: "i32", value }, irVal({ kind: "i32" }));
}

/**
 * A missing position reads through to Object.prototype, which only the run-time abort answers when it has `key`. (#10811)
 * Where no code of the program can reach a prototype to give it one, nobody asks.
 */
function checkedMissingArgument(
  { builder, resolver }: ArgumentReadScope,
  key: () => IrValueId,
  absent: () => IrValueId,
): IrValueId {
  if (resolver?.numberVectors?.mayInheritElements() === false) return absent();
  const selector = i32Const(builder, realmIntrinsicSelector(OBJECT_PROTOTYPE_ID));
  const proto = builder.emitCall(irIntrinsicFuncRef("js.object.intrinsic"), [selector], irVal({ kind: "externref" }))!;
  const inherited = builder.emitCall(
    irIntrinsicFuncRef("js.object.has"),
    [proto, builder.emitCoerceToExternref(key())],
    irBool(),
  )!;
  return builder.emitIfElseValue(inherited, () => emitUnsupportedValue(builder), absent, irDynamic());
}

/** The key of a read whose receiver belongs to this invocation's indexed plan: a literal position, or computed. */
export function plannedArgumentRead(
  expr: ts.ElementAccessExpression,
  frame: ArgumentsFrame | undefined,
): number | IndexedArguments["computed"] {
  const args = frame?.indexed;
  if (!args || !ts.isIdentifier(expr.expression) || argumentsObjectOwner(expr.expression) !== args.owner)
    return undefined;
  const key = argumentElementKey(expr.expression, args.owner);
  return key === "computed" ? args.computed : key;
}

interface ArgumentReadScope extends ArgumentsReader {
  readonly builder: IrFunctionBuilder;
  readonly checker?: ts.TypeChecker;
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
  if (args.unmapped || index >= args.incoming.length) return unmapped();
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
    const length = argumentsLengthRead(expr, scope);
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
      scope,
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
      () => emitUnsupportedValue(builder),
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
    () => checkedMissingArgument(site.scope, propertyKey, () => builder.emitDynUndefined()),
    irDynamic(),
  );
}
