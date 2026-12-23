// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { methodAbort, ownProtocol } from "./dynamic-regexp-test.js";
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { speciesConstructor } from "./dynamic-promise-capability.js";
import { whereConstructor } from "./dynamic-function-operations.js";
import type { Arm } from "./dynamic-value-chains.js";
import { argumentString } from "./string-operands.js";
import { splitLimit } from "./dynamic-string-split.js";
import { CARRIER } from "./dynamic-value-types.js";
/**
 * Run the existing private sticky matcher for a guarded native RegExp.
 * Resolve the constructor after subject conversion. User getters can throw
 * or mutate the pattern. Check again after the observable limit conversion
 * so changes cannot silently change the already selected matcher.
 */
export function regexpSymbolSplit(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver: rx,
    args: [str, limit],
  } = call;
  const unsupported = methodAbort(b, instr, "RegExp.prototype[Symbol.split]");
  const [subject, ctor, defaultCtor, same, brand, count] = Array.from({ length: 6 }, b.fresh);

  const run: Arm = (r) =>
    ownProtocol(
      b,
      rx,
      unsupported,
      (_, s) => [
        ...splitLimit(b, instr, limit, count),
        ...ownProtocol(b, rx, unsupported, (_, t) => [realmCall("js.object.regexp-split", [subject, rx, count], t)], s),
      ],
      r,
    );
  const intrinsic: Arm = (r) => [
    realmCall("js.object.is-regexp", [rx], brand),
    b.branch(brand, run, unsupported("on a non-RegExp"), r, CARRIER),
  ];
  const custom = unsupported("with a custom species");
  const otherConstructor = whereConstructor(b.functionOperations, instr, ctor, custom, (s) =>
    typeErrorAnswer(b, instr, "RegExp species is not a constructor", s),
  );
  const object: Arm = (r) => [
    ...argumentString(b, instr, str, subject),
    ...speciesConstructor(b, instr, rx, ctor, REGEXP_ID),
    ...b.realmIntrinsic(REGEXP_ID, defaultCtor),
    b.intrinsic(instr, "js.value.strict_eq", [ctor, defaultCtor], same),
    b.branch(
      same,
      intrinsic,
      (s) =>
        b.answeringProxies.splitKinds(
          instr,
          ctor,
          (k) => k === "proxy",
          custom,
          () => otherConstructor,
          s,
          CARRIER,
        ),
      r,
      CARRIER,
    ),
  ];
  return b.splitKinds(
    instr,
    rx,
    (k) => k === "object" || k === "function",
    object,
    () => (r) => typeErrorAnswer(b, instr, "RegExp splitter requires an object", r),
    result,
    CARRIER,
  );
}
