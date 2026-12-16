// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8038) %GeneratorPrototype%'s methods (§27.5.1.2-4) in the dynamic-value legalization. A generator object is a realm
 * object branded `REALM_BRAND.generator` that holds its function's native frame (`realm-generator-bodies.ts`): each
 * method resumes that frame in its own mode with its argument (GeneratorResume, GeneratorResumeAbrupt) and answers
 * CreateIterResultObject of what the frame yields or returns. The frame itself throws for a running generator
 * (GeneratorValidate) and rethrows a `throw` into a completed one.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import type { GeneratorMethod } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { receiverKinds, requireBrand } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { carried, numberConst } from "./dynamic-value-types.js";

/** CreateIterResultObject(`value`, `done`) (§7.4.14) into `result`; `done` is a Boolean `i32`. */
function iterResult(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  done: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [word, boxed] = [b.fresh(), b.fresh()];
  const define = (name: string, field: IrValueId): IrInstr[] => {
    const [text, key] = [b.fresh(), b.fresh()];
    return [b.text(name, text), carried(text, key), realmCall("js.object.define-data", [result, key, field, word])];
  };
  return [
    realmCall("js.object.create-default", [], result),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    b.intrinsic(instr, "js.boolean.box", [done], boxed),
    ...define("value", value),
    ...define("done", boxed),
  ];
}

/** The method `name` of %GeneratorPrototype% called on `call`'s receiver, into `result`. */
export function generatorMethod(
  b: ObjectStaticBuilders,
  name: GeneratorMethod,
  call: BuiltinCall,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, args } = call;
  const resume = (r: IrValueId): IrInstr[] => {
    const [sent, value, done] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      args[0] === undefined ? b.intrinsic(instr, "js.value.undefined", [], sent) : carried(args[0], sent),
      ...b.selectorCall("js.object.generator-resume", [receiver, sent], RESUME_MODE[name], value),
      realmCall("js.object.generator-done", [receiver], done),
      ...iterResult(b, instr, value, done, r),
    ];
  };
  return requireBrand(
    b,
    instr,
    receiver,
    receiverKinds(b, receiver, call.detached),
    REALM_BRAND.generator,
    `Method [Generator].prototype.${name} called on incompatible receiver`,
    resume,
    result,
  );
}
