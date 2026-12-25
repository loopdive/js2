// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9157) A line of text on one of the two streams of the program's host. */
import { HOST_FLUSH } from "../../shared/contracts/host-io.js";
import { IR_ASYNC_CONSOLE_LOG_STRING_FN } from "../core/async-callables.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { numberConst } from "./dynamic-value-types.js";

export const STREAM = { output: 1, error: 2 } as const;

/**
 * Prints the string `line`. The program keeps the text for its output until the host asks; text for
 * the error stream goes to the host by itself, after what was printed before.
 */
export function printLine(
  b: ObjectStaticBuilders,
  stream: (typeof STREAM)[keyof typeof STREAM],
  line: IrValueId,
): IrInstr[] {
  const flushTo = (to: number): IrInstr[] => {
    if (stream === STREAM.output) return [];
    const number = b.fresh();
    return [numberConst(to, number), realmCall(HOST_FLUSH, [number], b.fresh())];
  };
  return [
    ...flushTo(STREAM.output),
    {
      kind: "call",
      target: irIntrinsicFuncRef(IR_ASYNC_CONSOLE_LOG_STRING_FN),
      args: [line],
      result: null,
      resultType: null,
    },
    ...flushTo(STREAM.error),
  ];
}
