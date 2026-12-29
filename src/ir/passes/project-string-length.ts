// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9835) Direct builder calls used only by a length read can return a number instead. */
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { builderCall, builderUses } from "./builder-call.js";
import {
  calledIntrinsic,
  forEachBodyInstruction,
  isDirectUnitCall,
  isPlainCarrier,
  suspendsFunction,
} from "../core/node-questions.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import { mapArray, type IrFunction, type IrInstr } from "../nodes.js";
import { fitsValueBudget } from "./copy-function.js";
import { lengthChoice, type LengthPlan } from "./length-choice.js";
import { nestedLengths } from "./nested-lengths.js";
import { lengthVersion, projectKeyText, soleResult } from "./length-version.js";
import { stringTails } from "./tail-version.js";
import { rewriteBlocks } from "./rewriting.js";

function lengthVersions(input: readonly IrFunction[], registry: AllocSiteRegistry, limit: number) {
  const sources = new Map(input.map((fn) => [fn.unitId, fn]));
  const versions = new Map<IrUnitId, LengthPlan | undefined>();
  const made: IrFunction[] = [];
  const derivedUnits: IrDerivedUnitProvenance[] = [];
  function version(parentId: IrUnitId): LengthPlan | undefined {
    if (versions.has(parentId)) return versions.get(parentId);
    const fn = sources.get(parentId);
    if (!fn) return;
    // Typed builders drop carrier conversions. Bound the analysis before
    // counting just the source values that survive in the copy.
    const typed = fn.slots?.length && fn.resultTypes[0]?.kind === "string";
    if (!fitsValueBudget(fn, typed ? 2 * limit : limit)) return;
    const returned = soleResult(fn);
    if (returned === undefined) return;
    const origin = { parentId, role: "string-length", ordinal: 0 } as const;
    const id = createDerivedIrUnitId(origin);
    // A forwarding entry may call builders, never another forwarding entry.
    const build = fn.slots?.length
      ? lengthVersion(fn, id, registry, returned, limit)
      : lengthChoice(fn, id, registry, returned, (callee) =>
          sources.get(callee)?.slots?.length ? version(callee) : undefined,
        );
    let copy: IrFunction | undefined;
    const emit =
      build &&
      (() => {
        if (copy) return copy;
        copy = build();
        made.push(copy);
        derivedUnits.push({ ...origin, id });
        return copy;
      });
    versions.set(parentId, emit);
    return emit;
  }
  return { version, made, derivedUnits, sources };
}

export function projectStringLengths(input: readonly IrFunction[], registry: AllocSiteRegistry, limit: number) {
  const { version, made, derivedUnits, sources } = lengthVersions(input, registry, limit);
  const tails = stringTails(sources, registry, limit);
  const builders = new Set<IrUnitId>();
  const projected = mapArray(input, (fn) => {
    if (suspendsFunction(fn) || fn.asyncRuntime) return fn;
    let readsUnit = false;
    let readsLength = false;
    let joins = false;
    let opaque = false;
    forEachBodyInstruction(fn, (i) => {
      const { kind } = i;
      joins ||= kind === "for.loop" && !!i.joinsTruthyKeys;
      readsUnit ||= kind === "call" && calledIntrinsic(i) === "js.object.flat-string-unit";
      readsLength ||= kind === "string.len";
      opaque ||= kind === "raw.wasm";
    });
    if (opaque) return fn;
    if (joins) builders.add(fn.unitId);
    if (!readsLength) return fn;
    // A call and its cast may have other consumers, including a return or a value carried around a loop.
    let counts: ReturnType<typeof builderUses> | undefined;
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
        !isDirectUnitCall(call) ||
        call.result !== cast.args[0] ||
        !isPlainCarrier(call.resultType) ||
        call.alloc !== undefined
      )
        return false;
      counts ??= builderUses(fn);
      if (counts[cast.result] !== 1 || counts[call.result] !== 1) return false;
      const copy = version(call.target.binding.unitId)?.();
      if (!copy) return false;
      out.pop();
      out[position] = builderCall(call, copy, len.result);
      return true;
    }
    const calls = readsUnit ? tails.calls(fn, (counts ??= builderUses(fn))) : undefined;
    const blocks = rewriteBlocks(fn, (i, out) => {
      if (!project(i, out)) out.push(calls?.get(i) ?? i);
    });
    return blocks === fn.blocks ? fn : { ...fn, blocks };
  });
  const roots = made.length;
  for (let i = 0; i < roots; i++) made[i] = nestedLengths(made[i]!, version, registry);
  // A length clone can leave a cold reference to its original builder in the
  // function table. Avoid retaining string tables for those builders.
  for (const { parentId } of derivedUnits) builders.delete(parentId);
  const functions = builders.size
    ? mapArray(projected, (fn) => (builders.has(fn.unitId) ? projectKeyText(fn) : fn))
    : projected;
  for (const [fn, origin] of tails.copies) {
    made.push(fn);
    derivedUnits.push(origin);
  }
  return { functions: made.length ? [...functions, ...made] : functions, derivedUnits };
}
