// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10131) The functions that decorators add with `context.addInitializer` (the decorators proposal). A list of them is a
 * record of the realm: the methods and accessors of one placement share one, and each field, each auto-accessor and the
 * class have their own. A link of a list has its `function` and the `next` link; the list itself is the link before the
 * first one, and knows its `last`.
 */
import { whileLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import { emitBuiltInFunction, type BuiltInFunctionHost } from "../functions/built-in-function.js";
import { callFunctionObject } from "../functions/function-object-lowering.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { boxedBoolean, boxedString } from "../objects/boxed-constants.js";
import { emitRecord, recordSlot, setRecordSlot } from "../objects/realm-record.js";
import { REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

export const isUndefined = (b: IrFunctionBuilder, value: IrValueId): IrValueId =>
  b.emitTagTest(value, JS_TAG_IDS.Undefined);

export const not = (b: IrFunctionBuilder, condition: IrValueId): IrValueId =>
  b.emitUnary("i32.eqz", condition, irBool());

export const isFunction = (b: IrFunctionBuilder, value: IrValueId): IrValueId =>
  b.emitDynEq(b.emitBox(b.emitDynTypeof(value), irDynamic(JS_TAG_IDS.String)), boxedString(b, "function"), {
    loose: false,
    negate: false,
  });

/** An empty list. */
export const emitInitializerList = emitRecord;

/** What one call of a decorator may still do: add to `list`, until it is `finished`. */
export function emitDecorationState(b: IrFunctionBuilder, list: IrValueId): IrValueId {
  const state = emitRecord(b);
  setRecordSlot(b, state, "list", list);
  return state;
}

export const finishDecoration = (b: IrFunctionBuilder, state: IrValueId): void =>
  setRecordSlot(b, state, "finished", boxedBoolean(b, true));

/** A decorator context's `addInitializer`: a TypeError once the decorator has returned, or for a value that is no function. */
export const emitAddInitializer = (cx: BuiltInFunctionHost, state: IrValueId): IrValueId =>
  emitBuiltInFunction(cx, { name: "", length: 1 }, [state], (b, [initializer], [held]) => {
    const isOpen = isUndefined(b, recordSlot(b, held!, "finished"));
    const late = "Cannot add initializers after decoration has completed";
    emitThrowTypeErrorIf(b, not(b, isOpen), late, REALM_TYPE_ERROR);
    emitThrowTypeErrorIf(b, not(b, isFunction(b, initializer!)), "An initializer must be a function", REALM_TYPE_ERROR);
    const list = recordSlot(b, held!, "list");
    const link = emitRecord(b);
    setRecordSlot(b, link, "function", initializer!);
    const last = recordSlot(b, list, "last");
    const before = b.emitIfElseValue(
      isUndefined(b, last),
      () => list,
      () => last,
      irDynamic(),
    );
    setRecordSlot(b, before, "next", link);
    setRecordSlot(b, list, "last", link);
    return b.emitDynUndefined(JS_TAG_IDS.Undefined);
  });

/** Calls the functions of `list` on `receiver`, in the order they were added. */
export function runInitializerList(b: IrFunctionBuilder, list: IrValueId, receiver: IrValueId): void {
  const current = b.declareSlot("__initializer", { kind: "externref" });
  const next = () => recordSlot(b, b.emitSlotRead(current), "next");
  b.emitSlotWrite(current, b.emitCoerceToExternref(list));
  whileLoop(
    b,
    () => not(b, isUndefined(b, next())),
    () => {
      const link = next();
      callFunctionObject(b, recordSlot(b, link, "function"), receiver, []);
      b.emitSlotWrite(current, b.emitCoerceToExternref(link));
    },
  );
}
