// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10460) A dispatch entry can forward a request for length through its result arms. */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { useCountsOf } from "../analysis/function-uses.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import { forEachBodyInstruction, intrinsicInput, isDirectUnitCall } from "../core/node-questions.js";
import type { IrUnitId } from "../identity.js";
import type { IrFunction, IrInstr, IrInstrCall, IrValueId } from "../nodes.js";
import { copiedBlocks } from "./copy-function.js";
import { F64, NewValues } from "./new-values.js";

export type LengthPlan = () => IrFunction;
export type LengthOf = (parent: IrUnitId) => LengthPlan | undefined;

/** Changing the callee invalidates the original call's effects and allocation. */
export function lengthCall(call: IrInstrCall, target: IrFunction, result: IrValueId): IrInstrCall {
  return { kind: "call", target: irUnitFuncRef(target), args: call.args, result, resultType: F64, site: call.site };
}

export function lengthChoice(
  fn: IrFunction,
  unitId: IrUnitId,
  registry: AllocSiteRegistry,
  returned: IrValueId,
  builder: LengthOf,
) {
  const block = fn.blocks[0]!;
  if (block.instrs.at(-1)?.kind !== "if") return;
  let opaque = false;
  forEachBodyInstruction(fn, (i) => {
    opaque ||= i.kind === "early.return" || i.kind === "raw.wasm";
  });
  if (opaque) return;
  const defs = definitionsOf(fn);
  const uses = useCountsOf(fn);
  const fresh = new NewValues(fn.valueCount);
  function arm(body: readonly IrInstr[], value: IrValueId, tested?: IrValueId): (() => readonly IrInstr[]) | undefined {
    const end = body.at(-1);
    if (
      !end ||
      end.result !== value ||
      end.alloc !== undefined ||
      uses[value] !== 1 ||
      end.resultType?.kind !== "string"
    )
      return;
    const prefix = body.slice(0, -1);
    if (isDirectUnitCall(end)) {
      const target = builder(end.target.binding.unitId);
      if (target) return () => [...prefix, lengthCall(end, target(), value)];
    } else if (end.kind === "if") {
      const then = arm(end.then, end.thenValue, intrinsicInput(defs.get(end.cond), "js.value.is_string"));
      const other = then && arm(end.else, end.elseValue);
      if (then && other) return () => [...prefix, { ...end, then: then(), else: other(), resultType: F64 }];
    } else if (tested !== undefined && intrinsicInput(end, "js.value.as_string") === tested) {
      const text = fresh.next();
      return () => [
        ...prefix,
        { ...end, result: text },
        { kind: "string.len", value: text, result: value, resultType: F64, site: end.site },
      ];
    }
  }
  const instrs = arm(block.instrs, returned);
  if (!instrs) return;
  return () => {
    const copy = {
      ...fn,
      unitId,
      name: fn.name + "$length",
      exported: false,
      blocks: [{ ...block, instrs: instrs() }],
      resultTypes: [F64],
      valueCount: fresh.valueCount,
    };
    return { ...copy, blocks: copiedBlocks(copy, unitId, registry) };
  };
}
