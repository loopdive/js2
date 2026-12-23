// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The one throw of an error the realm's own code raises: ArraySetLength's RangeError, a JSON text's SyntaxError, … */
import {
  NATIVE_ERROR_CONSTRUCTORS,
  type NativeErrorConstructor,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { builtinTypeError } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { nativeBuiltinFunctionOperands, NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";

/**
 * A thrown error of the constructor `name` whose message is a realm literal. Where the realm holds the Error family it
 * holds that constructor with the family that throws it (`native-realm-requirements.ts`); elsewhere no code reads a
 * thrown value.
 */
export const realmErrorThrow =
  (name: NativeErrorConstructor) =>
  (d: ReturnType<typeof nativeBuiltinFunctionOperands>, { errorCreate }: NativeBuiltinFunctionReservations) =>
  (message: string): NeutralInstr[] =>
    errorCreate
      ? [
          ...d.text(message),
          { op: "i32.const", value: NATIVE_ERROR_CONSTRUCTORS.indexOf(name) },
          { op: "call", funcIdx: errorCreate.handle },
          { op: "throw", tagIdx: d.exceptionTag },
        ]
      : builtinTypeError(d, d.text(message));
