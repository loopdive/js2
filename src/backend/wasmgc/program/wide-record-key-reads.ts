// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9496) A read of a literal key from a wide record, by its slot. Every key remembers the slot it was found in last, and
// a shape knows the key of each slot, so one comparison replaces the search by hash. Objects of different constructors
// share the answer where they hold the key in the same slot.
import {
  globalGet,
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { atPosition, SOURCE_POS } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { projectionRewriter } from "./closed-projection.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { literalLocals } from "./receiver-helper-sites.js";
import { guardLiveRecord } from "./record-table-reads.js";
import { hashOf, loadWideValue, SHAPE, type WideLayout } from "./wide-record-layout.js";
import { ABSENT } from "./wide-record-shapes.js";

const miss = { op: "br_if", depth: 0 } as const;
const ret = { op: "return" } as const;
const eqz = { op: "i32.eqz" } as const;
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });

/** A fused read takes a mark where a plain Get takes the receiver, which is the object itself in the reads here. */
export interface GeneralRead {
  readonly kind: "fused" | "get";
  readonly index: number;
}

/** A general read, and the function that looks in the remembered slot first. */
export type KeyRead = GeneralRead & { readonly reader: number };

const [OBJECT, KEY, PLACE] = [0, 1, 2];

/** (object, key, place): Get of a literal key, in the slot in `place` first. What is no record asks the `general` read. */
export function wideKeyReader(
  d: WideLayout,
  typeIdx: number,
  slotOf: number,
  ordinaryGet: number,
  general: GeneralRead,
): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(3, {
    owner: { name: "wide", type: nullableRef(d.record) },
    shape: { name: "shape", type: nullableRef(d.shape) },
    keys: { name: "keys", type: nullableRef(d.keys) },
    slot: i32Local("slot"),
  });
  const key: NeutralInstr[] = [get(KEY), objectAs(d.hashedString)];
  const proto: NeutralInstr[] = [get(at.owner), recordGet(d.object, OBJECT_FIELD.proto)];
  const load: NeutralInstr[] = [...loadWideValue(d, at.owner, at.slot), ret];
  return {
    name: "__read_wide_key",
    typeIdx,
    exported: false,
    locals,
    body: [
      block([
        get(OBJECT),
        objectIs(d.record),
        eqz,
        miss,
        get(OBJECT),
        objectAs(d.record),
        tee(at.owner),
        recordGet(d.record, d.shapeField),
        tee(at.shape),
        { op: "object.is_null" },
        miss,
        block([
          get(PLACE),
          recordGet(d.place, 0),
          tee(at.slot),
          get(at.shape),
          recordGet(d.shape, SHAPE.keys),
          tee(at.keys),
          { op: "sequence.length" },
          { op: "i32.ge_u" },
          miss,
          get(at.keys),
          get(at.slot),
          { op: "sequence.get", type: d.keys },
          get(KEY),
          { op: "object.same" },
          eqz,
          miss,
          ...load,
        ]),
        ...guardLiveRecord(d, OBJECT, at.owner),
        get(at.shape),
        ...key,
        ...key,
        hashOf(d),
        { op: "call", funcIdx: slotOf },
        tee(at.slot),
        n(0),
        { op: "i32.ge_s" },
        ifEmpty<NeutralInstr>([get(PLACE), get(at.slot), recordSet(d.place, 0), ...load]),
        // The general read would search the shape once more before it asks the prototype.
        get(at.slot),
        n(ABSENT),
        { op: "i32.ne" },
        miss,
        ...proto,
        { op: "object.is_null" },
        miss,
        ...proto,
        get(KEY),
        get(OBJECT),
        { op: "call", funcIdx: ordinaryGet },
        ret,
      ]),
      get(OBJECT),
      get(KEY),
      general.kind === "fused" ? n(0) : get(OBJECT),
      { op: "call", funcIdx: general.index },
    ],
  };
}

/** Every read of a literal key looks in the slot of its last read first. */
export function readKeysBySlot<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: WideLayout,
  reads: readonly KeyRead[],
): M {
  const isCall = directCallMatcher(mod);
  const signatures = indexPhysicalTypes(mod.types).entries;
  const globals = [...mod.globals];
  const places = new Map<number, number>();
  const placeOf = (key: number): number => {
    const known = places.get(key);
    if (known !== undefined) return known;
    const init: NeutralInstr[] = [n(0), { op: "record.new", type: d.place }];
    const place = globals.push({ name: "widePlace", type: nullableRef(d.place), mutable: false, init }) - 1;
    places.set(key, place);
    return place;
  };
  const own = new Set(reads.flatMap(({ index, reader }) => [index, reader]));
  const functions = mod.functions.map((fn, index) => {
    if (own.has(index)) return fn;
    const type = signatures[fn.typeIdx]!.definition as FuncTypeDef;
    let locals: ReturnType<typeof literalLocals> | undefined;
    /** The literal key of the read at `i`. A parameter can hold another key than the function's writes to it say. */
    const literalKey = (ops: readonly NeutralInstr[], i: number, { kind }: KeyRead): number | undefined => {
      const [object, key, last] = [ops[i - 3], ops[i - 2], ops[i - 1]];
      if (kind === "fused" ? last?.op !== "i32.const" : !sameLocal(object, last)) return;
      const global =
        key?.op === "global.get"
          ? key.index
          : key?.op === "local.get" && key.index >= type.params.length
            ? (locals ??= literalLocals(fn)).get(key.index)
            : undefined;
      return global !== undefined && literalPropertyKey(mod.globals[global], d.hashedString) ? global : undefined;
    };
    const rewrite = projectionRewriter((ops, child) => {
      const out: NeutralInstr[] = [];
      for (const [i, op] of ops.entries()) {
        const read = reads.find((candidate) => isCall(op, candidate.index));
        const key = read && literalKey(ops, i, read);
        if (read && key !== undefined && !forcesMiss())
          out.splice(
            -1,
            1,
            globalGet(placeOf(key)),
            atPosition<NeutralInstr>({ op: "call", funcIdx: read.reader }, op[SOURCE_POS]),
          );
        else out.push(rewriteChildren(op, child));
      }
      return out;
    });
    return { ...fn, body: rewrite(fn.body) };
  });
  return { ...mod, globals, functions };
}

const sameLocal = (a: NeutralInstr | undefined, b: NeutralInstr | undefined): boolean =>
  a?.op === "local.get" && b?.op === "local.get" && a.index === b.index;
