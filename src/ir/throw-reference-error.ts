// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NATIVE_ERROR_CONSTRUCTORS } from "../runtime/contracts/native-realm-catalog.js";
import type { IrFunctionBuilder } from "./builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "./callable-bindings.js";
import { irVal } from "./nodes.js";

/** Throw through the selected lane's ReferenceError constructor when a lexical binding is still uninitialized. */
export function emitBindingReferenceError(builder: IrFunctionBuilder, name: string, prepared: boolean): void {
  const carrier = irVal({ kind: "externref" });
  const result = prepared
    ? builder.emitCall(
        irIntrinsicFuncRef("js.object.create-error"),
        [
          builder.emitCoerceToExternref(builder.emitStringConst(`Cannot access '${name}' before initialization`)),
          builder.emitConst(
            { kind: "i32", value: NATIVE_ERROR_CONSTRUCTORS.indexOf("ReferenceError") },
            irVal({ kind: "i32" }),
          ),
        ],
        carrier,
      )
    : builder.emitCall(
        irRuntimeFuncRef("__new_ReferenceError"),
        [builder.emitConst({ kind: "null", ty: carrier }, carrier)],
        carrier,
      );
  if (result === null) throw new Error("The ReferenceError constructor returned no value");
  builder.emitThrow(result);
}
