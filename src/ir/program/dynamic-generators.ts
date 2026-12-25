// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8038) %GeneratorPrototype%'s methods (§27.5.1.2-4) in the dynamic-value legalization. A generator object is a realm
 * object branded `REALM_BRAND.generator` that holds its function's native frame (`realm-generator-bodies.ts`): each
 * method resumes that frame in its own mode with its argument (GeneratorResume, GeneratorResumeAbrupt) and answers
 * CreateIterResultObject of what the frame yields or returns. The frame itself throws for a running generator
 * (GeneratorValidate) and rethrows a `throw` into a completed one.
 */
import { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import type { GeneratorMethod } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import type { InPlaceCall } from "./builtin-method-algorithms.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { dataObject, realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, carried } from "./dynamic-value-types.js";

/** CreateIterResultObject(`value`, `done`) (§7.4.14) into `result`; `done` is a Boolean `i32`. */
export function iterResult(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  done: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const boxed = b.fresh();
  return [
    b.intrinsic(instr, "js.boolean.box", [done], boxed),
    ...dataObject(
      b,
      [
        ["value", value],
        ["done", boxed],
      ],
      result,
    ),
  ];
}

/** CreateIterResultObject(`value`, true) into `result`. */
export function doneResult(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const done = b.fresh();
  return [booleanConst(true, done), ...iterResult(b, instr, value, done, result)];
}

/** The generator `receiver` resumed in `name`'s mode with `sent`: what its frame yields or returns, into `value`. */
const resumed = (
  b: ObjectStaticBuilders,
  name: GeneratorMethod,
  receiver: IrValueId,
  sent: IrValueId,
  value: IrValueId,
) => b.selectorCall("js.object.generator-resume", [receiver, sent], RESUME_MODE[name], value);

/** Whether the frame of the generator `receiver` has ended, into the Boolean `done`. */
const ended = (receiver: IrValueId, done: IrValueId): IrInstr =>
  realmCall("js.object.generator-done", [receiver], done);

/**
 * (#9598) IteratorStepValue (§7.4.10) of a generator by the pristine `next`, without the result object, which only the
 * step would read: `value`, and whether it came, into `proceed`. Not for a generator that delegates, whose step may
 * answer the inner iterator's own result object.
 */
export function generatorStepValue(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  value: IrValueId,
  proceed: IrValueId,
): IrInstr[] {
  const [sent, done] = [b.fresh(), b.fresh()];
  return [
    b.intrinsic(instr, "js.value.undefined", [], sent),
    ...resumed(b, "next", receiver, sent, value),
    ended(receiver, done),
    { kind: "unary", op: "i32.eqz", rand: done, result: proceed, resultType: BOOLEAN },
  ];
}

/**
 * The method `name` of %GeneratorPrototype% called on `call`'s receiver, into `result`: also (#8097) the iterator
 * protocol's call of the pristine method (`dynamic-iterator-protocol.ts`), whose instruction is the iterating one's.
 */
export function generatorMethod(
  b: ObjectStaticBuilders,
  name: GeneratorMethod,
  call: InPlaceCall,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, args } = call;
  const answer = (value: IrValueId, r: IrValueId): IrInstr[] => {
    const done = b.fresh();
    return [ended(receiver, done), ...iterResult(b, instr, value, done, r)];
  };
  // (#8139) Where a generator delegates, the step of a `yield*` answers its inner result object as it is.
  const delegating = (value: IrValueId, r: IrValueId): IrInstr[] => {
    const delegated = b.fresh();
    return [
      realmCall("js.object.generator-delegated", [receiver], delegated),
      b.branch(
        delegated,
        (d) => [carried(value, d)],
        (d) => answer(value, d),
        r,
        CARRIER,
      ),
    ];
  };
  const resume = (r: IrValueId): IrInstr[] => {
    const [sent, value] = [b.fresh(), b.fresh()];
    return [
      args[0] === undefined ? b.intrinsic(instr, "js.value.undefined", [], sent) : carried(args[0], sent),
      ...resumed(b, name, receiver, sent, value),
      ...(b.program.objects.delegatesYield ? delegating : answer)(value, r),
    ];
  };
  return requireReceiverBrand(b, call, REALM_BRAND.generator, "[Generator]", name, resume, result);
}
