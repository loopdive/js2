// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { BackendEmitter } from "../backend/emitter.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import type { IrInstrCall, IrValueId } from "../core/nodes.js";
import { closureMethodArity } from "../core/closure-invocation-callables.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";

/** Emit the selected native realm arm or an ordinary call with its declared result adapter. */
export function emitResolvedCall<S>(
  instr: IrInstrCall,
  out: S,
  emitter: BackendEmitter<S>,
  resolver: IrLowerResolver,
  emitValue: (value: IrValueId, out: S) => void,
  functionName: string,
): void {
  const realmValue = emitter.backend === "wasmgc" && resolver.constantRealmIntrinsic?.(instr);
  if (realmValue) {
    // pushraw-ok(#3521): physical instructions from the reserved realm provider.
    for (const instruction of realmValue) emitter.pushRaw(out, { ...instruction });
    return;
  }
  for (const a of instr.args) emitValue(a, out);
  const target = resolver.resolveFunc(instr.target);
  const unitId = resolver.callTargetProfileUnit;
  const { binding } = instr.target;
  const sharedMethodArity = emitter.backend === "wasmgc" ? instr.sharedMethodArity : undefined;
  const arity = binding.kind === "intrinsic" && unitId !== undefined ? closureMethodArity(binding.symbol) : undefined;
  const profile =
    unitId !== undefined &&
    (arity === 1 || ((arity !== undefined || sharedMethodArity !== undefined) && instr.prototypeMethod !== undefined));
  if (Array.isArray(out) && (profile || sharedMethodArity !== undefined))
    (out as LoweredInstr[]).push({
      op: "call",
      funcIdx: target,
      ...(instr.prototypeMethod && { prototypeMethod: instr.prototypeMethod }),
      ...(profile && { callTargetProfile: { unitId: unitId!, value: instr.args[1]! } }),
      ...(sharedMethodArity !== undefined && { sharedMethodArity }),
    });
  else emitter.emitCall(target, out, instr.prototypeMethod);
  if (resolver.callResultAdapter?.(instr.target) === "native-string-from-externref") {
    const stringCarrier = resolver.resolveString?.();
    if (!stringCarrier || (stringCarrier.kind !== "ref" && stringCarrier.kind !== "ref_null")) {
      throw new Error(`ir/lower: native string call adapter has no reference carrier (${functionName})`);
    }
    emitter.emitFromExternref({ typeIdx: stringCarrier.typeIdx }, out);
  }
}
