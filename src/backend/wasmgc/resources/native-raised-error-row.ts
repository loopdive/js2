// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { buildErrorConstructorBody } from "../../../runtime/wasmgc/values/error-bodies.js";
import { NATIVE_ERROR_CONSTRUCTORS, NATIVE_ERROR_TAGS } from "../../../runtime/contracts/native-realm-catalog.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { literalKey } from "./native-builtin-function-requests.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const EXTERNREF = { kind: "externref" } as const;
const NAME: NeutralInstr = { op: "local.get", index: 0 };
const MESSAGE: NeutralInstr = { op: "local.get", index: 1 };

/**
 * (#10075) An error with a name that JavaScript has no class for. In a realm that holds the Error family, program code
 * can read it: an `Error` with its own `name`. Elsewhere only the host asks for its name and message, and the runtime's
 * record has them without a prototype, and so without the code for objects.
 */
export const RAISED_ERROR_ROW: NativeSourceObjectRow = {
  signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
  literals: ["name"],
  body: (dependencies, tx) => {
    const { kernel, errors, descriptors } = dependencies;
    if (!kernel.errorCreate)
      return {
        locals: [],
        body: buildErrorConstructorBody(
          errors.type.typeIndex,
          NATIVE_ERROR_TAGS.TypeError,
          1,
          { kind: "argument", index: 0, representation: "externref" },
          [MESSAGE],
        ),
      };
    return {
      locals: [{ name: "error", type: EXTERNREF }],
      body: [
        MESSAGE,
        { op: "i32.const", value: NATIVE_ERROR_CONSTRUCTORS.indexOf("Error") },
        { op: "call", funcIdx: kernel.errorCreate.handle },
        { op: "local.tee", index: 2 },
        ...literalKey(tx, dependencies)("name"),
        NAME,
        { op: "f64.const", value: FULL_DATA_DESCRIPTOR },
        { op: "call", funcIdx: descriptors.defineData.handle },
        { op: "local.get", index: 2 },
      ],
    };
  },
};
