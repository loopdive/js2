// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9835) Direct builder calls used only by a length read can return a number instead. */
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { useCountsOf } from "../analysis/function-uses.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import { forEachBodyInstruction, isPlainCarrier, suspendsFunction } from "../core/node-questions.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import { mapArray, type IrFunction, type IrInstr } from "../nodes.js";
import { lengthVersion } from "./length-version.js";
import { rewriteBlocks } from "./rewriting.js";

export function projectStringLengths(input: readonly IrFunction[], registry: AllocSiteRegistry, limit: number) {
  const sources = new Map(input.map((fn) => [fn.unitId, fn]));
  const versions = new Map<IrUnitId, IrFunction | undefined>();
  const made: IrFunction[] = [];
  const derivedUnits: IrDerivedUnitProvenance[] = [];
  function version(parentId: IrUnitId) {
    if (versions.has(parentId)) return versions.get(parentId);
    const fn = sources.get(parentId);
    if (!fn || fn.valueCount > limit) return;
    const origin = { parentId, role: "string-length", ordinal: 0 } as const;
    const id = createDerivedIrUnitId(origin);
    const copy = lengthVersion(fn, id, registry);
    if (copy) {
      made.push(copy);
      derivedUnits.push({ ...origin, id });
    }
    versions.set(parentId, copy);
    return copy;
  }
  const functions = mapArray(input, (fn) => {
    if (suspendsFunction(fn) || fn.asyncRuntime) return fn;
    let readsLength = false;
    let opaque = false;
    forEachBodyInstruction(fn, ({ kind }) => {
      readsLength ||= kind === "string.len";
      opaque ||= kind === "raw.wasm";
    });
    if (!readsLength || opaque) return fn;
    // A call and its cast may have other consumers, including a return or a value carried around a loop.
    let counts: ReturnType<typeof useCountsOf> | undefined;
    function project(len: IrInstr, out: IrInstr[]) {
      if (
        len.kind !== "string.len" ||
        len.result === null ||
        len.provider ||
        len.inputEncoding ||
        len.alloc !== undefined
      )
        return false;
      const cast = out.at(-1);
      // A folded string test can leave constants between the direct call and its sole cast.
      // Keep them in place. No call, control flow or conversion may intervene.
      let position = out.length - 2;
      while (out[position]?.kind === "const") position--;
      const call = out[position];
      if (
        cast?.kind !== "intrinsic" ||
        cast.id !== "js.value.as_string" ||
        cast.args.length !== 1 ||
        cast.provider ||
        cast.resultType?.kind !== "string" ||
        cast.result !== len.value ||
        cast.alloc !== undefined ||
        call?.kind !== "call" ||
        call.target.binding.kind !== "unit" ||
        call.sharedMethodArity !== undefined ||
        call.prototypeMethod !== undefined ||
        call.result !== cast.args[0] ||
        !isPlainCarrier(call.resultType) ||
        call.alloc !== undefined
      )
        return false;
      counts ??= useCountsOf(fn);
      if (counts[cast.result] !== 1 || counts[call.result] !== 1) return false;
      const copy = version(call.target.binding.unitId);
      if (!copy) return false;
      out.pop();
      out[position] = {
        kind: "call",
        target: irUnitFuncRef(copy),
        args: call.args,
        result: len.result,
        resultType: len.resultType,
        site: call.site,
      };
      return true;
    }
    const blocks = rewriteBlocks(fn, (i, out) => {
      if (!project(i, out)) out.push(i);
    });
    return blocks === fn.blocks ? fn : { ...fn, blocks };
  });
  return { functions: made.length ? [...functions, ...made] : input, derivedUnits };
}
