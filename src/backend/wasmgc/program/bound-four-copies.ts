// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { i32Const as n, localGet as get, localTee as tee } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { descriptorValueStore, literalPropertyKey } from "./literal-property-key.js";
import { inspectReceiverSites } from "./receiver-helper-sites.js";
import type { HelperLookup, helperLayout } from "./receiver-helper-lookup.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

const keyCount = 8;
const empty = { kind: "empty" } as const;
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const isNull: NeutralInstr = { op: "object.is_null" };
const miss: NeutralInstr = { op: "br_if", depth: 0 };

function literalKeys(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  ops: NeutralInstr[],
  end: number,
) {
  const keysStart = end - keyCount;
  if (ops[keysStart - 1]?.op !== "local.get") return;
  const assigned = new Map<number, number>();
  for (let i = keysStart - 2; i > 0 && i >= keysStart - 2 * keyCount - 1; i -= 2) {
    const save = ops[i],
      value = ops[i - 1];
    if (save?.op !== "local.set" || value?.op !== "global.get") break;
    if (!assigned.has(save.index)) assigned.set(save.index, value.index);
  }
  const keys: number[] = [];
  for (const arg of ops.slice(keysStart, end)) {
    const key = arg.op === "local.get" ? assigned.get(arg.index) : undefined;
    if (key === undefined || !literalPropertyKey(mod.globals[key], slots.hashedString)) return;
    keys.push(key);
  }
  return keys;
}

function copyHelper(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  keys: readonly number[],
  target: number,
  typeIdx: number,
  name: string,
  marker?: number,
): WasmFunction<NeutralInstr> {
  const owner = 1,
    view = 2,
    first = 3;
  const { object, propEntry } = slots;
  const propMap = receiverViewType(slots);
  const loadCell = (slot: number): NeutralInstr[] => [get(view), n(slot), { op: "sequence.get", type: propMap }];
  const resolve = (key: number): NeutralInstr[] => [get(owner), global(key), ...lookup.resolve({ key, proven: true })];
  const check = (cell: number, index: number, depth: number): NeutralInstr[] => {
    const writable = index % 2 !== 0;
    return [
      isNull,
      { op: "br_if", depth },
      ...maskOwnDataEntryFlags(propEntry, cell, writable),
      n(writable ? flags.writable : 0),
      { op: "i32.ne" },
      { op: "br_if", depth },
    ];
  };
  const checks: NeutralInstr[] =
    marker === undefined
      ? keys.flatMap((key, index): NeutralInstr[] => {
          const slot = lookup.ownSlot(key);
          const cell = first + index;
          if (slot === undefined)
            return [
              get(owner),
              { op: "object.non_null" },
              global(key),
              call(slots.findOwn),
              tee(cell),
              ...check(cell, index, 0),
            ];
          return [
            {
              op: "block",
              blockType: empty,
              body: [
                {
                  op: "block",
                  blockType: empty,
                  body: [...loadCell(slot), tee(cell), ...check(cell, index, 0), { op: "br", depth: 1 }],
                },
                ...resolve(key),
                tee(cell),
                ...check(cell, index, 1),
              ],
            },
          ];
        })
      : [
          ...loadCell(marker),
          isNull,
          { op: "i32.eqz" },
          {
            op: "if",
            blockType: empty,
            then: [
              ...keys.flatMap((key, index) => [...resolve(key), tee(first), ...check(first, index, 1)]),
              // Each checked cell is now in the real receiver vector. This marker
              // retires with the cells when their identity or flags can change.
              get(view),
              n(marker),
              { op: "object.null", type: propEntry },
              { op: "sequence.set", type: propMap },
            ],
          },
        ];
  const writes: NeutralInstr[] = [];
  const descriptor = (index: number) =>
    marker === undefined ? [get(first + index)] : loadCell(lookup.ownSlot(keys[index]!)!);
  // Read each live value at its assignment: an earlier destination may also
  // be a later source. Payload stores cannot invalidate these descriptors.
  for (let source = 0; source < keyCount; source += 2)
    writes.push(
      ...descriptor(source + 1),
      ...descriptor(source),
      field(propEntry, PROP_ENTRY_FIELD.value),
      descriptorValueStore(mod, slots, keys[source + 1]),
    );
  return {
    name,
    typeIdx,
    exported: false,
    locals: [
      { name: "owner", type: nullable(lookup.receiver) },
      { name: "view", type: nullable(propMap) },
      ...Array.from({ length: marker === undefined ? keyCount : 1 }, (_, i) => ({
        name: "cell" + i,
        type: nullable(propEntry),
      })),
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          global(slots.state),
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(0),
          { op: "object.is", type: lookup.receiver },
          { op: "i32.eqz" },
          miss,
          get(0),
          { op: "object.as", type: lookup.receiver },
          tee(owner),
          field(object, OBJECT_FIELD.flags),
          miss,
          get(owner),
          field(object, OBJECT_FIELD.props),
          isNull,
          miss,
          get(owner),
          field(lookup.receiver, lookup.resolved),
          tee(view),
          isNull,
          miss,
          ...checks,
          ...writes,
          n(1),
          { op: "return" },
        ],
      },
      get(0),
      ...keys.map(global),
      call(target),
    ],
  };
}

/** Complete nearly full batches without widening existing receiver groups. */
export function reserveFourCopySlots(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  layout: ReturnType<typeof helperLayout>,
): string[] {
  const target = slots.records?.copyFour;
  if (target === undefined) return [];
  const matches = directCallMatcher(mod);
  const added = new Set<number>();
  const batches = new Map<string, number[]>();
  for (const fn of mod.functions)
    inspectReceiverSites(fn, (ops, i, op) => {
      if (!matches(op, target)) return;
      const keys = literalKeys(mod, slots, ops, i);
      if (!keys) return;
      if (new Set(keys).size === keyCount) batches.set(keys.join(","), keys);
      if (added.size >= keyCount) return;
      const missing = keys.filter((key) => layout.ownSlot(key) === undefined);
      if (missing.length !== 1) return;
      layout.reserve(missing[0]!, false);
      added.add(missing[0]!);
    });
  // Each private marker costs one cell on every promoted receiver.
  return [...batches]
    .filter(([, keys]) => keys.every((key) => layout.ownSlot(key) !== undefined))
    .slice(0, 4)
    .map(([id]) => id);
}

/** All key operands are immutable literals loaded from immediately preceding
 * assignments. A single receiver check covers cached and uncached own probes. */
export function specializeBoundFourCopies<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  markers: ReadonlyMap<string, number>,
): M {
  const target = slots.records?.copyFour;
  if (target === undefined) return mod;
  const matches = directCallMatcher(mod);
  const helpers = new Map<string, number>();
  const extra: WasmFunction<NeutralInstr>[] = [];
  const signature = indexPhysicalTypes(mod.types).entries.length;

  const helper = (keys: readonly number[]) => {
    const id = keys.join(",");
    const existing = helpers.get(id);
    if (existing !== undefined) return existing;
    const created = mod.functions.length + extra.length;
    extra.push(
      copyHelper(mod, slots, lookup, keys, target, signature, "__copy_bound_four_" + helpers.size, markers.get(id)),
    );
    helpers.set(id, created);
    return created;
  };
  const functions = mod.functions.map((fn) => {
    let changed = false;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const cached = memo.get(ops);
      if (cached) return cached;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (const [i, op] of ops.entries()) {
        const keys = matches(op, target) ? literalKeys(mod, slots, ops, i) : undefined;
        if (keys && keys.filter((key) => lookup.ownSlot(key) !== undefined).length >= 2) {
          out.splice(out.length - keyCount, keyCount, call(helper(keys)));
          changed = true;
        } else out.push(rewriteChildren(op, rewrite));
      }
      return out;
    };
    const body = rewrite(fn.body);
    return changed ? { ...fn, body } : fn;
  });
  return extra.length
    ? {
        ...mod,
        functions: [...functions, ...extra],
        types: [...mod.types, { kind: "func", params: [{ kind: "anyref" }], results: [{ kind: "i32" }] }],
      }
    : mod;
}
