// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";
import type { HelperLookup, helperLayout } from "./receiver-helper-lookup.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  i32Const as n,
  recordGet,
  nullableRef,
  globalGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { receiverPrologue } from "./receiver-helper-sites.js";
import { descriptorValueStore, literalPropertyKey } from "./literal-property-key.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import { mayContain, rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";
const miss: NeutralInstr = { op: "br_if", depth: 0 },
  eqz: NeutralInstr = { op: "i32.eqz" };
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const any: ValType = { kind: "anyref" };
function match(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  receiver: number,
  ops: NeutralInstr[],
  i: number,
  op: NeutralInstr,
) {
  if (op.op !== "call") return;
  const target = physicalFunctionIndex(mod, op.funcIdx),
    r = slots.records;
  if (!r || (target !== r.replace && target !== r.copy)) return;
  const pair = target === r.replace;
  const start = i - (pair ? 5 : 3);
  const base = ops[start];
  if (base?.op !== "local.get" || base.index !== receiver) return;
  if (pair && (ops[start + 3]?.op !== "local.get" || ops[start + 4]?.op !== "local.get")) return;
  const keys: number[] = [];
  for (let j = 1; j <= 2; j++) {
    const arg = ops[start + j];
    if (arg?.op !== "local.get") return;
    let key;
    for (let k = start - 1; k >= 1 && k >= start - 7; k -= 2) {
      const store = ops[k],
        value = ops[k - 1];
      if (store?.op !== "local.set" || value?.op !== "global.get") break;
      if (store.index === arg.index) {
        key = value.index;
        break;
      }
    }
    if (key == null || !literalPropertyKey(mod.globals[key], slots.hashedString)) return;
    keys.push(key);
  }
  if (keys[0] === keys[1]) return;
  return { pair, start, keys, target };
}
export function planGroups(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  tail: ReturnType<typeof helperLayout>,
  indices: ReadonlyMap<number, number>,
  replacements: Map<number, readonly number[]>,
  copies: Map<number, readonly number[]>,
) {
  if (!slots.records) return;
  const { replace, copy } = slots.records;
  const prologue = receiverPrologue(mod, slots);
  const sought = seek([], mod, { calls: [replace, copy] });
  const plans = new Map<number, number>(),
    cells = new Map<number, number>();
  for (const [index, fn] of mod.functions.entries()) {
    const receiver = prologue?.(fn)?.index;
    if (receiver === undefined) continue;
    for (const row of rowsOf(fn.body, sought)) {
      const { ops, i, op } = siteAt(row);
      const site = match(mod, slots, receiver, ops, i, op);
      // Paired writes may share existing keys, never widen the per-object layout.
      if (!site || !site.keys.every((key) => indices.has(key))) continue;
      for (const k of site.keys) cells.set(k, tail.reserve(k, false));
      plans.set(index, receiver);
    }
  }
  if (!plans.size) return;
  return <M extends PhysicalModuleStorage<NeutralInstr>>(complete: M, lookup: HelperLookup) => {
    const functions = [...complete.functions],
      types = [...complete.types];
    let next = indexPhysicalTypes(types).entries.length;
    const { propEntry, object } = slots;
    const propMap = receiverViewType(slots);
    const helper = new Map<string, number>();
    function add({ keys, pair, target }: NonNullable<ReturnType<typeof match>>): number {
      const id = String([pair, ...keys]);
      if (helper.has(id)) return helper.get(id)!;
      const p = pair ? 3 : 1;
      const owner = p,
        layout = p + 1,
        a = p + 2,
        b = p + 3,
        prev = p + 4;
      const check = (cell: number, key: number, writable: boolean): NeutralInstr[] => [
        get(layout),
        n(cells.get(key)!),
        { op: "sequence.get", type: propMap },
        tee(cell),
        { op: "object.is_null" },
        miss,
        ...maskOwnDataEntryFlags(propEntry, cell, writable),
        n(writable ? flags.writable : 0),
        { op: "i32.ne" },
        miss,
      ];
      const store = (cell: number, param: number, key: number): NeutralInstr[] => [
        get(cell),
        get(param),
        descriptorValueStore(complete, slots, lookup.ownSlot(key) === cells.get(key) ? key : undefined),
      ];
      const params: ValType[] = Array(p).fill(any);
      const warm = keys.flatMap((key): NeutralInstr[] => [
        get(owner),
        globalGet(key),
        ...lookup.resolve({ key }),
        { op: "drop" },
      ]);
      const body: NeutralInstr[] = [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            get(0),
            { op: "object.is", type: lookup.receiver },
            eqz,
            miss,
            globalGet(slots.state),
            n(BUILTIN_REALM_INITIALIZED),
            { op: "i32.ne" },
            miss,
            get(0),
            { op: "object.as", type: lookup.receiver },
            tee(owner),
            recordGet(object, OBJECT_FIELD.flags),
            miss,
            get(owner),
            recordGet(lookup.receiver, lookup.resolved),
            set(layout),
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                ...check(a, keys[0]!, pair),
                ...check(b, keys[1]!, true),
                get(a),
                recordGet(propEntry, PROP_ENTRY_FIELD.value),
                tee(prev),
                { op: "object.is_null" },
                miss,
                ...(pair ? store(a, 1, keys[0]!) : []),
                ...store(b, pair ? 2 : prev, keys[1]!),
                get(prev),
                { op: "return" },
              ],
            },
            ...warm,
          ],
        },
        get(0),
        ...keys.map(globalGet),
        ...(pair ? [get(1), get(2)] : []),
        call(target),
      ];
      types.push({ kind: "func", params, results: [any] });
      const index =
        functions.push({
          name: "__write_bound_group_" + helper.size,
          typeIdx: next++,
          body,
          exported: false,
          locals: [
            nullableRef(lookup.receiver),
            nullableRef(propMap),
            nullableRef(propEntry),
            nullableRef(propEntry),
            any,
          ].map((type, i) => ({
            name: "g" + i,
            type,
          })),
        }) - 1;
      helper.set(id, index);
      (pair ? replacements : copies).set(index, keys);
      return index;
    }
    const sites = seek([], complete, { calls: [replace, copy] });
    for (const [index, receiver] of plans) {
      const fn = functions[index]!,
        cache = new Map<NeutralInstr[], NeutralInstr[]>();
      function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
        if (!mayContain(ops, sites)) return ops;
        if (cache.has(ops)) return cache.get(ops)!;
        const out: NeutralInstr[] = [];
        cache.set(ops, out);
        for (const [i, op] of ops.entries()) {
          const site = match(complete, slots, receiver, ops, i, op);
          if (!site || site.keys.some((k) => !cells.has(k)) || forcesMiss()) {
            out.push(rewriteChildren(op, rewrite));
            continue;
          }
          out.splice(out.length - (site.pair ? 4 : 2), 2);
          out.push(call(add(site)));
        }
        return out;
      }
      functions[index] = withBody(fn, rewrite(fn.body));
    }
    return { ...complete, functions, types };
  };
}
