// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8686) Error.prototype's `stack` accessor (the error-stack-accessor proposal). The realm records no frames, so the
 * text is the header line, which Error.prototype.toString answers when `stack` is read: unlike V8's, it follows a later
 * change of `name` or `message`. (#8927) And V8's Error.captureStackTrace, which gives any object such a text.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { ERROR_STACK } from "../../runtime/contracts/realm-error-family.js";
import { ERROR_ID, REALM_BRAND } from "./builtin-prototype-keys.js";
import { branded, receiverKinds, type Algorithm } from "./dynamic-builtin-methods.js";
import { paddedArguments, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { createDataProperty, prototypeIgnoringSetter } from "./prototype-ignoring-setter.js";
import { dataObject, getNamed, namedKey, realmCall, typeErrorAnswer, unlessUndefined } from "./dynamic-realm-calls.js";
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

/** `undefined` for an object without an [[ErrorData]], a proxy of an error among them. */
export const errorStackGetter: Algorithm = (b, { instr, receiver, detached }, result) => {
  const none: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  const text: Arm = (r) => headerLine(b, instr, receiver, r);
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
 * that is no object and for a proxy. The property holds the text of the call, as in the error-captureStackTrace proposal; V8
 * makes an accessor that forms the text at its first read, through `Error.prepareStackTrace` where a program set one,
 * and drops what a getter of `name` or `message` throws. The second argument, the function whose frames V8 leaves
 * out, has no effect without frames.
 */
export const captureStackTrace: Algorithm = (b, { instr, args }, result) => {
  const padded = paddedArguments(b, instr, args, 1);
  const [target] = padded.values;
  const capture: Arm = (r) => {
    const text = b.fresh();
    const { key, instrs } = namedKey(b, ERROR_STACK);
    return [
      ...headerLine(b, instr, target!, text),
      ...instrs,
      ...createDataProperty(b, instr, target!, key, text, false),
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
      prototypeIgnoringSetter(b, call, errorPrototype, { name: ERROR_STACK, ...namedKey(b, ERROR_STACK) }, value!),
      () => (r) => typeErrorAnswer(b, instr, "The stack of an error must be a string", r),
      result,
      CARRIER,
    ),
  ];
};
