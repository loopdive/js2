// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8686) Error.prototype's `stack` accessor (the error-stack-accessor proposal). The realm records no frames, so the
 * text is the header line, which Error.prototype.toString answers when `stack` is read: unlike V8's, it follows a later
 * change of `name` or `message`.
 */
import { ERROR_STACK } from "../../runtime/contracts/realm-error-family.js";
import { ERROR_ID, REALM_BRAND } from "./builtin-prototype-keys.js";
import { branded, receiverKinds, type Algorithm } from "./dynamic-builtin-methods.js";
import { paddedArguments } from "./dynamic-object-statics.js";
import { prototypeIgnoringSetter } from "./prototype-ignoring-setter.js";
import { getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { CARRIER, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, isOrdinaryObject } from "./dynamic-value-kinds.js";

/** `undefined` for an object without an [[ErrorData]], a proxy of an error among them. */
export const errorStackGetter: Algorithm = (b, { instr, receiver, detached }, result) => {
  const none: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  const text: Arm = (r) => [realmCall("js.object.error-to-string", [receiver], r)];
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
