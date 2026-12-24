// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8686) Error.prototype's `stack` accessor (the error-stack-accessor proposal). The realm records no frames, so the
 * text is the header line, which Error.prototype.toString answers when `stack` is read: unlike V8's, it follows a later
 * change of `name` or `message`. (#8927) And V8's Error.captureStackTrace, which gives any object such a text. (#9105)
 * Where a program sets V8's hook Error.prepareStackTrace, that function forms the value, from an empty list of frames.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { ERROR_PREPARE_STACK_TRACE, ERROR_STACK } from "../../runtime/contracts/realm-error-family.js";
import { ERROR_ID, REALM_BRAND } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { branded, receiverKinds, type Algorithm } from "./dynamic-builtin-methods.js";
import { paddedArguments, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { createDataProperty, prototypeIgnoringSetter } from "./prototype-ignoring-setter.js";
import { emptyArray } from "./dynamic-array-like.js";
import {
  callbackCall,
  dataObject,
  getNamed,
  namedKey,
  realmCall,
  typeErrorAnswer,
  unlessUndefined,
} from "./dynamic-realm-calls.js";
import { CARRIER, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, isOrdinaryObject } from "./dynamic-value-kinds.js";
import { carried } from "./dynamic-value-types.js";
import { argumentString } from "./string-operands.js";

/**
 * Error.prototype.toString's answer for `object` (§20.5.3.4). The realm's joins strings alone, so it takes them from a
 * record of ToString of `name` and `message`.
 */
function headerLine(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, result: IrValueId): IrInstr[] {
  const parts = (["name", "message"] as const).map((key) => {
    const [value, text] = [b.fresh(), b.fresh()];
    const { instrs, get } = getNamed(b, object, key, value);
    const present =
      (held: IrValueId): Arm =>
      (r) =>
        argumentString(b, instr, held, r);
    const read = unlessUndefined(b, instr, value, { absent: (r) => [carried(value, r)], present }, text, CARRIER);
    return { property: [key, text] as const, instrs: [...instrs, get, ...read] };
  });
  const record = b.fresh();
  return [
    ...parts.flatMap(({ instrs }) => instrs),
    ...dataObject(
      b,
      parts.map(({ property }) => property),
      record,
      "js.object.create-null",
    ),
    realmCall("js.object.error-to-string", [record], result),
  ];
}

/**
 * The `stack` of `object`: its header line, or what the hook answers for it, where the program set a function. V8 calls
 * the hook once, and answers the header line to a read of `stack` inside it: `object` holds each as its own property.
 */
function stackOf(
  b: ObjectStaticBuilders,
  instr: BuiltinCall["instr"],
  object: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const header: Arm = (r) => headerLine(b, instr, object, r);
  if (!b.program.objects.methodValues.has(ERROR_PREPARE_STACK_TRACE)) return header(result);
  const [ctor, hook, frames, text] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const read = getNamed(b, ctor, ERROR_PREPARE_STACK_TRACE, hook);
  const callable = b.callable(instr, hook);
  const prepared: Arm = (r) => [
    ...header(text),
    ...keepStack(b, instr, object, text),
    ...emptyArray(b, frames),
    ...callbackCall(b, instr, `Error.${ERROR_PREPARE_STACK_TRACE}`, hook, ctor, [object, frames], r),
    ...keepStack(b, instr, object, r),
  ];
  return [
    ...b.realmIntrinsic(ERROR_ID, ctor),
    ...read.instrs,
    read.get,
    ...callable.instrs,
    b.branch(callable.cond, prepared, header, result, CARRIER),
  ];
}

/** Define `object`'s own `stack`. */
function defineStack(
  b: ObjectStaticBuilders,
  instr: BuiltinCall["instr"],
  object: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const { key, instrs } = namedKey(b, ERROR_STACK);
  return [...instrs, ...createDataProperty(b, instr, object, key, value, false)];
}

/** {@link defineStack} where `object` is extensible. */
function keepStack(
  b: ObjectStaticBuilders,
  instr: BuiltinCall["instr"],
  object: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const [extensible, done] = [b.fresh(), b.fresh()];
  const skip: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  return [
    realmCall("js.object.is-extensible", [object], extensible),
    b.branch(extensible, (r) => [...defineStack(b, instr, object, value), ...skip(r)], skip, done, CARRIER),
  ];
}

/** `undefined` for an object without an [[ErrorData]], a proxy of an error among them. */
export const errorStackGetter: Algorithm = (b, { instr, receiver, detached }, result) => {
  const none: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  const text: Arm = (r) => stackOf(b, instr, receiver, r);
  return b.answeringProxies.kindChain(
    instr,
    receiver,
    result,
    (kind, r) => {
      if (!IS_OBJECT[kind]) return typeErrorAnswer(b, instr, "get stack called on non-object", r);
      return isOrdinaryObject(kind) ? branded(b, receiver, REALM_BRAND.error, text, none)(r) : none(r);
    },
    receiverKinds(b, receiver, detached),
    CARRIER,
  );
};

/**
 * (#8927) V8's Error.captureStackTrace(target): the header line of `target` as its own `stack`, a TypeError for a value
 * that is no object and for a proxy. The property holds the text of the call, as in the error-captureStackTrace
 * proposal; V8 makes an accessor that forms the text, or calls the hook, at its first read, and drops what a getter of
 * `name` or `message` throws. The second argument, the function whose frames V8 leaves out, has no effect without
 * frames.
 */
export const captureStackTrace: Algorithm = (b, { instr, args }, result) => {
  const padded = paddedArguments(b, instr, args, 1);
  const [target] = padded.values;
  const capture: Arm = (r) => {
    const text = b.fresh();
    return [
      ...stackOf(b, instr, target!, text),
      ...defineStack(b, instr, target!, text),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
  };
  return [
    ...padded.instrs,
    ...b.answeringProxies.splitKinds(
      instr,
      target!,
      (kind) => IS_OBJECT[kind] && kind !== "proxy",
      capture,
      () => (r) => typeErrorAnswer(b, instr, "Invalid object passed to captureStackTrace", r),
      result,
      CARRIER,
    ),
  ];
};

export const errorStackSetter: Algorithm = (b, call, result) => {
  const { instr } = call;
  const padded = paddedArguments(b, instr, call.args, 1);
  const [value] = padded.values;
  const errorPrototype: Arm = (r) => {
    const ctor = b.fresh();
    const prototype = getNamed(b, ctor, "prototype", r);
    return [...b.realmIntrinsic(ERROR_ID, ctor), ...prototype.instrs, prototype.get];
  };
  return [
    ...padded.instrs,
    ...b.splitKinds(
      instr,
      value!,
      (kind) => kind === "string",
      prototypeIgnoringSetter(b, call, errorPrototype, ERROR_STACK, value!),
      () => (r) => typeErrorAnswer(b, instr, "The stack of an error must be a string", r),
      result,
      CARRIER,
    ),
  ];
};
