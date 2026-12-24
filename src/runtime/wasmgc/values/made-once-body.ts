// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/**
 * The body of a function that answers the object in `global` (nullable, initially null): the first call makes it with
 * `make`, which leaves it on the stack. For constants too long for a global's initializer.
 */
export function madeOnceBody(
  global: number,
  locals: NeutralFunction["locals"],
  make: readonly NeutralInstr[],
): NeutralFunction {
  return {
    locals,
    body: [
      { op: "global.get", index: global },
      { op: "object.is_null" },
      { op: "if", blockType: { kind: "empty" }, then: [...make, { op: "global.set", index: global }] },
      { op: "global.get", index: global },
      { op: "object.non_null" },
    ],
  };
}
