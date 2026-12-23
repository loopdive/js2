// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 C2, #7737) OrdinaryCallBindThis (§10.2.1.2) of a function that reads its own `this`. Strict code keeps the
 * receiver its caller installed. (#8829) Sloppy code tests once for an ordinary object, which binds as it is; every
 * other receiver is the shared function's (`objects/shared-functions.ts`), where the program shares any.
 */
import { IR_CLOSURE_RECEIVER } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { GLOBAL_OBJECT_ID } from "./builtin-prototype-keys.js";
import type { FunctionOperationBuilders } from "./dynamic-function-operations.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import { closureCall, realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, carried, type Arm } from "./dynamic-value-chains.js";
import { BIND_THIS_HELPER, sharedConversionCall } from "./to-primitive-variants.js";

type CurrentThis = Extract<IrInstr, { kind: "dyn.current_this" }>;

export function dynamicCurrentThis(b: FunctionOperationBuilders, instr: CurrentThis): IrInstr[] {
  const result = instr.result!;
  if (instr.strict) return [closureCall(IR_CLOSURE_RECEIVER, [], result)];
  b.kinds.learn(result, b.objects);
  const [receiver, ordinary] = [b.fresh(), b.fresh()];
  const other: Arm = b.program.sharedToPrimitive
    ? (r) => [sharedConversionCall(instr, BIND_THIS_HELPER, [receiver], r, CARRIER)]
    : (r) => sloppyThis(b, instr, receiver, r);
  return [
    closureCall(IR_CLOSURE_RECEIVER, [], receiver),
    realmCall("js.object.is-ordinary-carrier", [receiver], ordinary),
    b.branch(ordinary, (r) => [carried(receiver, r)], other, result, CARRIER),
  ];
}

/** Steps 6.a and 6.b for sloppy code: the realm's global object for a nullish receiver, else ToObject of it. */
export function sloppyThis(
  b: FunctionOperationBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const { instrs, cond } = b.holds(instr, receiver, b.objects);
  const primitives = b.kinds.kindsOf(receiver).filter((kind) => !b.objects.includes(kind));
  const toObject: Arm = (r) =>
    b.kindChain(
      instr,
      receiver,
      r,
      (kind, out) => {
        if (kind === "null" || kind === "undefined") return b.realmIntrinsic(GLOBAL_OBJECT_ID, out);
        return (
          toObjectOf(b, receiver, kind, out)?.instrs ??
          b.abort(instr, "a sloppy-mode this primitive has no wrapper", out)
        );
      },
      primitives,
      CARRIER,
    );
  return [...instrs, b.branch(cond, (r) => [carried(receiver, r)], toObject, result, CARRIER)];
}
