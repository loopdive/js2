// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8327) Whether the program reads its functions' source text. Function.prototype.toString is reached only through
 * a function value's OrdinaryToPrimitive (`ordinary-to-primitive.ts`, `ToPrimitiveBuilders.sourceText`), which
 * legalization writes as a `js.object.source-text` call. A program without one never reads a text, so its function
 * objects are created without one (`js.object.init-function` in place of `init-source-function`): the text constants
 * die with their one use, and the realm reserves no source bag.
 */
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { forEachInstrDeep, type IrFunction, type IrInstr } from "../core/nodes.js";
import { irOrdinaryObjectCallableDeclaration } from "../runtime/ordinary-object-callables.js";
import { rewriteCalls } from "./retarget-calls.js";

const INIT_FUNCTION = irIntrinsicFuncRef("js.object.init-function");

/** The legalized `functions`, with every function object's unread source text dropped; `functions` itself else. */
export function dropUnreadSourceText(functions: readonly IrFunction[]): readonly IrFunction[] {
  return functions.some(readsSourceText) ? functions : functions.map(withoutSourceText);
}

function readsSourceText(fn: IrFunction): boolean {
  let reads = false;
  for (const block of fn.blocks)
    for (const instr of block.instrs)
      forEachInstrDeep(instr, (i) => (reads ||= featureOf(i) === "js.object.source-text"));
  return reads;
}

/** `fn` with each `init-source-function` call retargeted to `init-function`, without the text operand. */
const withoutSourceText = (fn: IrFunction): IrFunction =>
  rewriteCalls(fn, (call) =>
    featureOf(call) === "js.object.init-source-function"
      ? { ...call, target: INIT_FUNCTION, args: call.args.slice(0, -1) }
      : undefined,
  );

const featureOf = (instr: IrInstr) =>
  instr.kind === "call" ? irOrdinaryObjectCallableDeclaration(instr.target)?.feature : undefined;
