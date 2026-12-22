// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { ASCII_METHOD_IDENTITY_FIELD } from "../../../runtime/wasmgc/values/source-function-object-bodies.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { field, nullable } from "./compact-record-storage.js";
import { hintedPropertyCell } from "./literal-field-tests.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

import { descriptorUse } from "./own-layout-read.js";
import { cursorMethodTags } from "./cursor-method-tags.js";

const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };
const anyref = { kind: "anyref" } as const;

function guarded(type: ValType, hit: NeutralInstr[], fallback: NeutralInstr[]): NeutralInstr {
  return {
    op: "block",
    blockType: { kind: "val", type },
    body: [{ op: "block", blockType: { kind: "empty" }, body: [...hit, { op: "br", depth: 1 }] }, ...fallback],
  };
}

interface Probe {
  owner: number;
  key: number;
  map: number;
  cell: number;
}

/** Preserve the evaluated operands and return the live descriptor, including
 * accessors. The cursor still verifies kind and writability before committing. */
function hintedLookup(slots: NativeReceiverSlots, at: Probe, call: NeutralInstr): NeutralInstr[] {
  return [
    set(at.key),
    set(at.owner),
    guarded(
      nullable(slots.propEntry),
      [
        get(at.key),
        { op: "object.is", type: slots.hashedString },
        eqz,
        miss,
        get(at.owner),
        field(slots.object, OBJECT_FIELD.props),
        tee(at.map),
        { op: "object.is_null" },
        miss,
        ...hintedPropertyCell(slots, at, at.key),
        get(at.cell),
        field(slots.propEntry, PROP_ENTRY_FIELD.flags),
        n(flags.tombstone),
        { op: "i32.and" },
        miss,
        get(at.cell),
      ],
      [get(at.owner), { op: "object.non_null" }, get(at.key), call],
    ),
  ];
}

/** Identity proves equal source strings. Distinct carriers can still contain
 * the same string, so only a positive comparison bypasses SameValue. */
function sourceIdentity(typeIdx: number, actual: number, expected: number, call: NeutralInstr): NeutralInstr[] {
  return [
    set(expected),
    set(actual),
    guarded(
      { kind: "i32" },
      [
        get(actual),
        { op: "object.is", type: typeIdx },
        eqz,
        miss,
        get(expected),
        { op: "object.is", type: typeIdx },
        eqz,
        miss,
        get(actual),
        { op: "object.as", type: typeIdx },
        get(expected),
        { op: "object.as", type: typeIdx },
        { op: "object.same" },
        eqz,
        miss,
        n(1),
      ],
      [get(actual), get(expected), call],
    ),
  ];
}

/** Run after receiver specialization and compact records. Only remaining raw
 * lookups qualify. A null lazy map must escape through the original lookup. */
export function specializeCursorGuards<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots | undefined,
  children: (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr,
): M {
  if (!slots || (!slots.cursor && !slots.hintedLookups)) return mod;
  const { cursor, hintedLookups } = slots;
  const cursors = new Set(cursor?.functions);
  const lookups = new Set([...cursors, ...(hintedLookups?.functions ?? [])]);
  const pushLength = hintedLookups?.arrayPushLength;
  const indices = new Set(lookups);
  if (pushLength) indices.add(pushLength.function);
  const types = indexPhysicalTypes(mod.types).entries;
  const functions = [...mod.functions];
  const methods = cursor && cursorMethodTags(mod, slots);
  for (const index of indices) {
    const isCursor = cursors.has(index);
    const fn = functions[index]!;
    const signature = types[fn.typeIdx]?.definition;
    if (signature?.kind !== "func") continue;
    const locals = [...fn.locals];
    const local = (name: string, type: ValType) => signature.params.length + locals.push({ name, type }) - 1;
    let probe: Probe | undefined, actual: number | undefined, expected: number | undefined;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const known = memo.get(ops);
      if (known) return known;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        if (op.op === "local.tee" && isCursor && methods) {
          const proof = methods(index, ops, i);
          if (proof) {
            out.push(...proof.body);
            i += proof.consumed - 1;
            continue;
          }
        }
        if (op.op === "call") {
          const target = physicalFunctionIndex(mod, op.funcIdx);
          const key = ops[i - 1];
          // Push's dynamic-key probes establish inherited absence. Keep those
          // lookups intact and hint only the realm's literal length key.
          const hintLength = pushLength?.function === index && key?.op === "global.get" && key.index === pushLength.key;
          if (target === slots.findOwn && (lookups.has(index) || hintLength)) {
            probe ??= {
              owner: local("cursorOwner", nullable(slots.object)),
              key: local("cursorKey", anyref),
              map: local("cursorMap", nullable(slots.propMap)),
              cell: local("cursorCell", nullable(slots.propEntry)),
            };
            const use = isCursor && descriptorUse(ops, i + 1, slots.propEntry);
            if (use) {
              out.push(set(probe.key), set(probe.owner), {
                op: "block",
                blockType: { kind: "empty" },
                body: [
                  {
                    op: "block",
                    blockType: { kind: "empty" },
                    body: [
                      get(probe.key),
                      { op: "object.is", type: slots.hashedString },
                      eqz,
                      miss,
                      get(probe.owner),
                      field(slots.object, OBJECT_FIELD.props),
                      tee(probe.map),
                      { op: "object.is_null" },
                      miss,
                      ...hintedPropertyCell(slots, probe, probe.key),
                      get(probe.cell),
                      ...use.check,
                      miss,
                      // The slow lookup assigns its own result. Publish only a checked
                      // cell here so the key and descriptor guards stay adjacent.
                      get(probe.cell),
                      use.save,
                      { op: "br", depth: 1 },
                    ],
                  },
                  get(probe.owner),
                  { op: "object.non_null" },
                  get(probe.key),
                  op,
                  ...use.slow,
                ],
              });
              i += 11;
              continue;
            }
            out.push(...hintedLookup(slots, probe, op));
            continue;
          }
          const source = ops[i - 2];
          if (
            isCursor &&
            target === cursor?.sameValue &&
            source?.op === "record.get" &&
            source.type === cursor.methodBag &&
            source.field === ASCII_METHOD_IDENTITY_FIELD &&
            ops[i - 1]?.op === "local.get"
          ) {
            actual ??= local("cursorIdentity", anyref);
            expected ??= local("cursorExpected", anyref);
            out.push(...sourceIdentity(slots.hashedString, actual, expected, op));
            continue;
          }
        }
        out.push(children(op, rewrite));
      }
      return out;
    };
    const body = rewrite(fn.body);
    if ((isCursor && methods) || locals.length > fn.locals.length) functions[index] = { ...fn, locals, body };
  }
  return { ...mod, functions };
}
