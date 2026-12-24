// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** §20.1.3.8 Object.prototype's `__proto__` accessor, over the statics `Object.getPrototypeOf` and `setPrototypeOf`. */
import { PROTO_KEY } from "../../runtime/contracts/program-accessors.js";
import type { Algorithm } from "./dynamic-builtin-methods.js";
import { objectStatic, paddedArguments } from "./dynamic-object-statics.js";
import { typeErrorAnswer } from "./dynamic-realm-calls.js";
import { CARRIER, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";

export const protoGetter: Algorithm = (b, { instr, receiver }, result) =>
  objectStatic(b, instr, "getPrototypeOf", [receiver], result);

/** A value that is neither an object nor `null` changes nothing, where `Object.setPrototypeOf` throws. */
export const protoSetter: Algorithm = (b, { instr, receiver, args }, result) => {
  const padded = paddedArguments(b, instr, args, 1);
  const [proto] = padded.values;
  const unchanged: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  const set: Arm = (r) => [...objectStatic(b, instr, "setPrototypeOf", [receiver, proto!], b.fresh()), ...unchanged(r)];
  const coercible: Arm = (r) =>
    b.answeringProxies.splitKinds(
      instr,
      proto!,
      (kind) => IS_OBJECT[kind] || kind === "null",
      set,
      () => unchanged,
      r,
      CARRIER,
    );
  return [
    ...padded.instrs,
    ...b.answeringProxies.splitKinds(
      instr,
      receiver,
      (kind) => kind === "undefined" || kind === "null",
      (r) => typeErrorAnswer(b, instr, `set ${PROTO_KEY} called on null or undefined`, r),
      () => coercible,
      result,
      CARRIER,
    ),
  ];
};
