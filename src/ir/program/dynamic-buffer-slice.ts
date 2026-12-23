// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, realmConstructorId } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest, requireBrand, requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { constructValue } from "./dynamic-function-operations.js";
import { relativeRange } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { speciesConstructor } from "./dynamic-promise-capability.js";
import { constructThroughProxies } from "./dynamic-proxy-invocation.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

const BUFFER_ID = realmConstructorId("ArrayBuffer")!.id;

/** ArrayBuffer.prototype.slice, fixed-length ordinary buffers. */
export function bufferSlice(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const slice = (r: IrValueId): IrInstr[] => {
    const [length, ctor, boxed, target] = Array.from({ length: 4 }, b.fresh);
    const range = relativeRange(b, instr, args[0], args[1], length);
    const allocate = (s: IrValueId) => [realmCall("js.object.create-array-buffer", [range.count], s)];
    const other = (s: IrValueId) => [
      b.intrinsic(instr, "js.number.box", [range.count], boxed),
      ...constructThroughProxies(
        b,
        instr,
        ctor,
        [boxed],
        constructValue(b.functionOperations, instr, ctor, [boxed]),
      )(s),
    ];
    b.kinds.learn(target, b.functionOperations.objects);
    const copy = (s: IrValueId) => [
      realmCall("js.object.buffer-slice-copy", [receiver, target, range.from, range.count]),
      carried(target, s),
    ];
    return [
      realmCall("js.object.buffer-slice-length", [receiver], length),
      ...range.instrs,
      ...speciesConstructor(b, instr, receiver, ctor, BUFFER_ID),
      ...builtinMethodChain(b, [() => identityTest(b, instr, BUFFER_ID, ctor, allocate)], other, CARRIER)(target),
      ...requireBrand(
        b,
        instr,
        target,
        b.kinds.kindsOf(target),
        REALM_BRAND.arrayBuffer,
        "ArrayBuffer species did not return an ArrayBuffer",
        copy,
        r,
      ),
    ];
  };
  return requireReceiverBrand(b, call, REALM_BRAND.arrayBuffer, "ArrayBuffer", "slice", slice, result);
}
