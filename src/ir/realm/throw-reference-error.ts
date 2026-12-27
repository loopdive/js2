// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { realmConstructorId } from "../program/builtin-prototype-keys.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irVal, type IrGlobalRef, type IrValueId } from "../nodes.js";

/** Throw a fresh error of the realm's native constructor `name`: one the realm holds wherever it holds the Error family. */
export function emitThrowNativeError(
  builder: IrFunctionBuilder,
  name: "Error" | "ReferenceError",
  message: string,
): void {
  const carrier = irVal({ kind: "externref" });
  const error = builder.emitCall(
    irIntrinsicFuncRef("js.object.create-error"),
    [
      builder.emitCoerceToExternref(builder.emitStringConst(message, true)),
      builder.emitConst({ kind: "i32", value: realmConstructorId(name)!.selector }, irVal({ kind: "i32" })),
    ],
    carrier,
  );
  if (error === null) throw new Error(`The realm's ${name} constructor returned no value`);
  builder.emitThrow(error);
}

/** Throw through the selected lane's ReferenceError constructor when a lexical binding is still uninitialized. */
export function emitBindingReferenceError(builder: IrFunctionBuilder, name: string, prepared: boolean): void {
  if (prepared) {
    emitThrowNativeError(builder, "ReferenceError", `Cannot access '${name}' before initialization`);
    return;
  }
  const carrier = irVal({ kind: "externref" });
  const result = builder.emitCall(
    irRuntimeFuncRef("__new_ReferenceError"),
    [builder.emitConst({ kind: "null", ty: carrier }, carrier)],
    carrier,
  );
  if (result === null) throw new Error("The ReferenceError constructor returned no value");
  builder.emitThrow(result);
}

/** Throw while the lexical binding `name` is uninitialized: `flag`, its TDZ global, is still zero. */
export function emitInitializedCheck(
  builder: IrFunctionBuilder,
  name: string,
  flag: IrGlobalRef | null,
  prepared: boolean,
): void {
  if (!flag) return;
  const initialized = builder.emitGlobalGet(flag, irVal({ kind: "i32" }));
  const cond = builder.emitUnary("i32.eqz", initialized, irVal({ kind: "i32" }));
  const then = builder.collectBodyInstrs(() => emitBindingReferenceError(builder, name, prepared));
  builder.emitIfStmt({ cond, then, else: [] });
}

/** InitializeBinding (§9.1.1.1.4): store the value, then end the binding's TDZ. */
export function initializeModuleBinding(
  builder: IrFunctionBuilder,
  binding: Pick<ModuleBindingGlobal, "globalRef" | "tdzGlobalRef">,
  value: IrValueId,
): void {
  builder.emitGlobalSet(binding.globalRef, value);
  endTdz(builder, binding);
}

/** End the binding's TDZ, if it has a slot for one. */
export function endTdz(builder: IrFunctionBuilder, binding: Pick<ModuleBindingGlobal, "tdzGlobalRef">): void {
  if (!binding.tdzGlobalRef) return;
  builder.emitGlobalSet(binding.tdzGlobalRef, builder.emitConst({ kind: "i32", value: 1 }, irVal({ kind: "i32" })));
}
