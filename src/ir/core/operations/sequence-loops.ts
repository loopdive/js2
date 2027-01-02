// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { OPAQUE, READ, type Operations } from "./operation.js";

/** `for (… of …)` over what is known to be an array or a text. */
export const SEQUENCE_LOOPS: Operations<"forof.vec" | "forof.string"> = {
  "forof.vec": {
    operands: { vec: READ },
    result: "none",
    buffers: { body: true },
    reads: ["vector length", "vector numbers", "vector references"],
    slots: { counterSlot: true, lengthSlot: true, vecSlot: true, dataSlot: true, elementSlot: true },
    backends: [],
  },
  "forof.string": {
    operands: { str: OPAQUE },
    result: "none",
    buffers: { body: true },
    reads: "any",
    slots: { counterSlot: true, lengthSlot: true, strSlot: true, elementSlot: true },
    backends: [],
  },
};
