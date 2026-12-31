// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmConstructorId } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest, requireBrand, requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { BYTE_BUFFERS, type ByteBuffer } from "./dynamic-buffer.js";
import { relativeRange } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { notConstructor } from "./dynamic-function-operations.js";
import { speciesConstructor } from "./dynamic-promise-capability.js";
import { constructAnyOr } from "./dynamic-proxy-invocation.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

/** `slice` of ArrayBuffer.prototype or (#8365) SharedArrayBuffer.prototype (§25.2.5.6), fixed-length buffers. */
export function bufferSlice(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: ByteBuffer,
  result: IrValueId,
): IrInstr[] {
  const { brand, create } = BYTE_BUFFERS[name];
  const constructorId = realmConstructorId(name)!.id;
  const { instr, receiver, args } = call;
  const slice = (r: IrValueId): IrInstr[] => {
    const [length, ctor, boxed, target] = Array.from({ length: 4 }, b.fresh);
    const range = relativeRange(b, instr, args[0], args[1], length);
    const allocate = (s: IrValueId) => [realmCall(create, [range.count], s)];
    const other = (s: IrValueId) => [
      b.intrinsic(instr, "js.number.box", [range.count], boxed),
      ...constructAnyOr(b, instr, ctor, [boxed], notConstructor(b, instr))(s),
    ];
    b.kinds.learn(target, b.functionOperations.objects);
    const copy = (s: IrValueId) => [
      realmCall("js.object.buffer-slice-copy", [receiver, target, range.from, range.count]),
      carried(target, s),
    ];
    return [
      realmCall("js.object.buffer-slice-length", [receiver], length),
      ...range.instrs,
      ...speciesConstructor(b, instr, receiver, ctor, constructorId),
      ...builtinMethodChain(b, [() => identityTest(b, instr, constructorId, ctor, allocate)], other, CARRIER)(target),
      ...requireBrand(
        b,
        instr,
        target,
        b.kinds.kindsOf(target),
        brand,
        `${name} species did not return ${name === "ArrayBuffer" ? "an" : "a"} ${name}`,
        copy,
        r,
      ),
    ];
  };
  return requireReceiverBrand(b, call, brand, name, "slice", slice, result);
}

/** (#9725) `sliceToImmutable(start, end)` of the call's receiver, which asks no species: an immutable buffer. */
export function immutableSlice(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const slice = (r: IrValueId): IrInstr[] => {
    const length = b.fresh();
    const { instrs, from, count, to } = relativeRange(b, instr, args[0], args[1], length);
    return [
      realmCall("js.object.buffer-slice-length", [receiver], length),
      ...instrs,
      realmCall("js.object.buffer-slice-immutable", [receiver, from, count, to], r),
    ];
  };
  return requireReceiverBrand(
    b,
    call,
    BYTE_BUFFERS.ArrayBuffer.brand,
    "ArrayBuffer",
    "sliceToImmutable",
    slice,
    result,
  );
}
