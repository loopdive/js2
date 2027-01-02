// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The one throw of an error the realm's own code raises: ArraySetLength's RangeError, a JSON text's SyntaxError, … */
import {
  NATIVE_ERROR_CONSTRUCTORS,
  NATIVE_ERROR_TAGS,
  type NativeErrorConstructor,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { buildErrorConstructorBody } from "../../../runtime/wasmgc/values/error-bodies.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { nativeBuiltinFunctionOperands, NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";

/**
 * A thrown error of the constructor `name` whose message is a realm literal, or the text that instructions leave. Where
 * the realm holds the Error family it holds that constructor with the family that throws it
 * (`native-realm-requirements.ts`). Elsewhere no code of the program reads a thrown value, but its host does (#9181):
 * the runtime's record says the name.
 */
export const realmErrorThrow =
  (name: NativeErrorConstructor) =>
  (d: ReturnType<typeof nativeBuiltinFunctionOperands>, { errorCreate }: NativeBuiltinFunctionReservations) =>
  (message: string | readonly NeutralInstr[]): NeutralInstr[] => {
    const text = typeof message === "string" ? d.text(message) : message;
    return [
      ...(errorCreate
        ? [
            ...text,
            { op: "i32.const", value: NATIVE_ERROR_CONSTRUCTORS.indexOf(name) } as const,
            { op: "call", funcIdx: errorCreate.handle } as const,
          ]
        : buildErrorConstructorBody(
            d.errorTypeIdx,
            NATIVE_ERROR_TAGS.TypeError,
            1,
            { kind: "instructions", instructions: d.text(name) },
            text,
          )),
      { op: "throw", tagIdx: d.exceptionTag },
    ];
  };
