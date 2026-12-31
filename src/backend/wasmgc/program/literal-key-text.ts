// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A private table of strings indexed by the truth bits of checked ordinary entries. */
import {
  i32Const as n,
  i32Local,
  localGet as get,
  localSet as set,
  miss,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD as P } from "../../../runtime/wasmgc/values/object-layouts.js";
import { buildNativeWtf16LiteralInitializer } from "../../../runtime/wasmgc/values/string-literal-bodies.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PackedStorage } from "../../../wasm/physical/packed-code.js";
import { literalLayoutProbe, type Layout, type TextAnswer } from "./literal-layout-probe.js";
import type { LiteralTableSlots } from "./literal-tables.js";

type Plan = NonNullable<NonNullable<LiteralTableSlots["keyLists"]>["text"]>;
/** Keep at most eight strings per layout. Empty names would require tracking
 * whether each prefix is empty even after it has accepted a key. */
function table(plan: Plan, names: number, { texts }: Layout) {
  if (texts.length > 3 || texts.some((t) => !t.length) || texts.reduce((n, t) => n + t.length, 0) > 64) return;
  const low = plan.separator & 0xffff,
    high = plan.separator >>> 16;
  const delimiter = high === 0 ? String.fromCharCode(low) : String.fromCharCode(low, high);
  const length = 1 << texts.length;
  const init: NeutralInstr[] = [];
  for (let mask = 0; mask < length; mask++) {
    const text = texts.filter((_, i) => mask & (1 << i)).join(delimiter);
    init.push(...buildNativeWtf16LiteralInitializer(plan.strings, text));
  }
  init.push({ op: "sequence.new_fixed", type: names, length });
  return { name: "literalKeyText" + texts.length, type: nullableRef(names), mutable: false, init };
}

// The internal ToBoolean contract already returns zero or one.
function shiftedBit(i: number, mask: number): NeutralInstr[] {
  return i ? [n(i), { op: "i32.shl" }, get(mask), { op: "i32.or" }] : [];
}

/** ToBoolean on ordinary data is pure. A later failed descriptor or order
 * check discards the partial mask. Each first entry starts a fresh mask. */
function answer(d: LiteralTableSlots, plan: Plan, names: number, mask: number): TextAnswer {
  return {
    select: (entry, i) => [
      get(entry),
      { op: "record.get", type: d.propEntry, field: P.value },
      { op: "call", funcIdx: plan.truth },
      ...shiftedBit(i, mask),
      set(mask),
    ],
    read: [get(mask), { op: "sequence.get", type: names }],
  };
}

export function installKeyText(mod: PackedStorage, d: LiteralTableSlots, plan: Plan, names: number, layouts: Layout[]) {
  const { code, functions } = mod;
  const fn = functions[plan.target]!;
  const roots = code.rowsOf(fn.list);
  if (roots.length !== 2 || !code.is(roots[0]!, "block") || !code.is(roots[1]!, "object.null")) return;
  const rows = code.rowsOf(code.nestedIn(roots[0]!)[0]!);
  const [load, test] = rows.slice(-5);
  if (load === undefined || test === undefined || !code.is(load, "local.get")) return;
  const count = code.shallow(test);
  if (count.op !== "record.get" || count.type !== d.object || count.field !== O.count) return;
  const owner = code.word(load, 0);
  const map = 3 + fn.locals.length;
  const text = answer(d, plan, names, map + 2);
  const checks: NeutralInstr[] = [];
  for (const layout of layouts) {
    const global = table(plan, names, layout);
    if (global) checks.push(literalLayoutProbe(d, owner, layout, mod.globals.push(global) - 1, map, text));
  }
  if (!checks.length) {
    // With no eligible layout a second prototype walk can never pay off.
    functions[plan.target] = { ...fn, list: code.add([roots[1]!]), locals: [] };
    return;
  }
  const body = code.add([get(2), n(plan.separator), { op: "i32.ne" }, miss, ...rows, ...checks]);
  functions[plan.target] = {
    ...fn,
    list: code.add([{ of: roots[0]!, nested: [body] }, roots[1]!]),
    locals: [
      ...fn.locals,
      { name: "joinMap", type: nullableRef(d.propMap) },
      { name: "joinEntry", type: nullableRef(d.propEntry) },
      i32Local("joinMask"),
    ],
  };
}
