// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8853) The source texts of a program's functions, kept only where the program can read one. A function object is
 * created with its text (`function-object-lowering.ts`) before it is known whether anything converts a function to a
 * string. Once every function of the program is lowered, its calls answer that: one contract reads a text, and only
 * lowered code calls it.
 */
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import type { IrFuncRef, IrFunction } from "../core/nodes.js";
import { readBodies, type BodyReader } from "./body-readers.js";
import { SOURCE_TEXT_READ } from "./dynamic-function-operations.js";
import { replaceCalls } from "./retarget-calls.js";

const isContract = ({ binding }: IrFuncRef, symbol: string): boolean =>
  binding.kind === "intrinsic" && binding.symbol === symbol;

/** `functions`, their function objects created without a source text where none of them reads one. */
export function dropUnreadSourceTexts(functions: readonly IrFunction[]): readonly IrFunction[] {
  return readBodies(functions, { read: sourceTextReader() }).read ? functions : functions.map(withoutSourceTexts);
}

function sourceTextReader(): BodyReader<boolean> {
  let reads = false;
  return {
    read(instr) {
      if (instr.kind === "call" && isContract(instr.target, SOURCE_TEXT_READ)) reads = true;
    },
    result: () => reads,
  };
}

/** The text's constant stays behind without a use, and the dead-code pass removes it. */
const withoutSourceTexts = (fn: IrFunction): IrFunction =>
  replaceCalls(fn, (call) =>
    isContract(call.target, "js.object.init-source-function")
      ? { ...call, target: irIntrinsicFuncRef("js.object.init-function"), args: call.args.slice(0, -1) }
      : undefined,
  );
