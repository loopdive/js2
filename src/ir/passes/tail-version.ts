// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { builderCall } from "./builder-call.js";
import { isPlainCarrier } from "../core/node-questions.js";
import { writeSlot } from "../core/statements.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import type { IrFunction, IrInstr, IrValueId } from "../nodes.js";
import { booleanOf, STRING } from "../program/dynamic-value-types.js";
import { appendSize } from "./append-size.js";
import { copiedBlocks, fitsValueBudget } from "./copy-function.js";
import { finalUnit } from "./final-unit.js";
import { soleResult, stringBuilder } from "./length-version.js";
import { NewValues } from "./new-values.js";
import { rewriteBlocks } from "./rewriting.js";

/** Only empty tests see the prefix inside the builder. Keep the last nonempty
 * piece in its place and carry the true length alongside each SSA value. */
function tailVersion(fn: IrFunction, unitId: IrUnitId, registry: AllocSiteRegistry) {
  const returned = soleResult(fn);
  if (returned === undefined || !isPlainCarrier(fn.resultTypes[0])) return;
  const builder = stringBuilder(fn, returned);
  if (!builder) return;
  const {
    slot,
    plan: { lengths, aliases },
  } = builder;
  const defs = definitionsOf(fn);
  // A join of two prefixes would also need a join of their sizes.
  for (const value of lengths) if (defs.get(value)?.kind === "if") return;
  const sizeSlot = fn.slots!.length;
  const slots = [...fn.slots!, { index: sizeSlot, name: "prefixLength", type: { kind: "f64" as const } }];
  const copy = {
    ...fn,
    name: fn.name + "$tail",
    exported: false,
    unitId,
    slots,
    blocks: copiedBlocks(fn, unitId, registry),
  };
  const fresh = new NewValues(fn.valueCount);
  const sizes = new Map<IrValueId, IrValueId>();
  const blocks = rewriteBlocks(copy, (i, out) => {
    if (i.kind === "slot.write" && i.slotIndex === slot) {
      const size = sizes.get(i.value) ?? fresh.constantNumber(0, i, out);
      out.push(writeSlot(sizeSlot, size));
    }
    if (i.result !== null && lengths.has(i.result)) {
      if (i.kind === "slot.read") sizes.set(i.result, fresh.number({ kind: "slot.read", slotIndex: sizeSlot }, i, out));
      else if (i.kind === "string.concat") {
        const total = fresh.next();
        const rhs = appendSize(i, sizes.get(i.lhs)!, total, fresh, registry, out);
        sizes.set(i.result, total);
        const nonempty = fresh.next();
        out.push(booleanOf("f64.ne", rhs, fresh.constantNumber(0, i, out), nonempty), {
          kind: "if",
          cond: nonempty,
          then: [],
          thenValue: i.rhs,
          else: [],
          elseValue: i.lhs,
          result: i.result,
          resultType: STRING,
          site: i.site,
        });
        return;
      } else sizes.set(i.result, sizes.get(aliases.get(i.result)!)!);
    }
    out.push(i);
  });
  return { ...copy, blocks, valueCount: fresh.valueCount };
}

export function stringTails(sources: ReadonlyMap<IrUnitId, IrFunction>, registry: AllocSiteRegistry, limit: number) {
  const copies = new Map<IrFunction, IrDerivedUnitProvenance>();
  const versions = new Map<IrUnitId, IrFunction | undefined>();
  function version(parentId: IrUnitId) {
    if (versions.has(parentId)) return versions.get(parentId);
    const fn = sources.get(parentId);
    const origin = { parentId, role: "string-tail", ordinal: 0 } as const;
    const copy =
      fn && fitsValueBudget(fn, limit) ? tailVersion(fn, createDerivedIrUnitId(origin), registry) : undefined;
    versions.set(parentId, copy);
    if (copy) copies.set(copy, { ...origin, id: copy.unitId });
    return copy;
  }
  function calls(fn: IrFunction, counts: Uint32Array) {
    const defs = definitionsOf(fn);
    const targets = new Map<IrInstr, IrInstr>();
    for (const i of defs.values()) {
      if (i.kind !== "if") continue;
      const call = finalUnit(i, defs, counts);
      if (!call) continue;
      const copy = version(call.target.binding.unitId);
      if (copy) targets.set(call, builderCall(call, copy, call.result!));
    }
    return targets;
  }
  return { calls, copies };
}
