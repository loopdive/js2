// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9496) A read of a literal key from a wide record, by its slot. Every key remembers the slots it was found in last, and
// a shape knows the key of each slot, so one comparison replaces the search by hash. Objects of different constructors
// share the answer where they hold the key in the same slot.
import {
  globalGet,
  i32Const as n,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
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
import { literalOperands } from "./receiver-helper-sites.js";
import { guardLiveRecord } from "./record-table-reads.js";
import { accessLocals, hashedKey, readBody } from "./wide-record-access.js";
import { loadWideValue, SHAPE, type WideLayout } from "./wide-record-layout.js";

const miss = { op: "br_if", depth: 0 } as const;
const ret = { op: "return" } as const;
const eqz = { op: "i32.eqz" } as const;
const isNull = { op: "object.is_null" } as const;
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });

/** A fused read takes a mark where a plain Get takes the receiver, which is the object itself in the reads here. */
interface GeneralRead {
  readonly kind: "fused" | "get";
  readonly index: number;
  /** The same read without its own test for a wide record. */
  readonly ordinary: number;
}

/** A general read, and the function that looks in the remembered slots first. */
type KeyRead = GeneralRead & { readonly reader: number };

const [OBJECT, KEY, PLACE] = [0, 1, 2];
/** The fields of a place. */
const [LAST, BEFORE] = [0, 1];

/**
 * (object, key, place): Get of a literal key. The two slots in `place` come first, so a read that meets two kinds of
 * objects in turns searches neither.
 */
export function wideKeyReader(
  d: WideLayout,
  typeIdx: number,
  calls: { readonly slot: number; readonly get: number },
  general: GeneralRead,
): WasmFunction<NeutralInstr> {
  const first = 3;
  const access = accessLocals(d, first);
  const { at } = access;
  const { at: own, locals } = localSlotTable(first + access.locals.length, {
    shape: { name: "shape", type: nullableRef(d.shape) },
    keys: { name: "keys", type: nullableRef(d.keys) },
  });
  const ask = (funcIdx: number): NeutralInstr[] => [
    get(OBJECT),
    get(KEY),
    general.kind === "fused" ? n(0) : get(OBJECT),
    { op: "call", funcIdx },
  ];
  const slotIn = (field: number): NeutralInstr[] => [get(PLACE), recordGet(d.place, field)];
  const tryPlace = (field: number): NeutralInstr =>
    block([
      ...slotIn(field),
      tee(at.slot),
      get(own.keys),
      { op: "sequence.length" },
      { op: "i32.ge_u" },
      miss,
      get(own.keys),
      get(at.slot),
      { op: "sequence.get", type: d.keys },
      get(KEY),
      { op: "object.same" },
      eqz,
      miss,
      ...loadWideValue(d, at.owner, at.slot),
      ret,
    ]);
  const remember: NeutralInstr[] = [
    get(PLACE),
    ...slotIn(LAST),
    recordSet(d.place, BEFORE),
    get(PLACE),
    get(at.slot),
    recordSet(d.place, LAST),
  ];
  return {
    name: "__read_wide_key",
    typeIdx,
    exported: false,
    locals: [...access.locals, ...locals],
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
        tee(own.shape),
        isNull,
        miss,
        get(own.shape),
        recordGet(d.shape, SHAPE.keys),
        set(own.keys),
        tryPlace(LAST),
        tryPlace(BEFORE),
        block([
          ...guardLiveRecord(d, OBJECT, at.owner),
          ...hashedKey(d, at),
          ...readBody(d, at, calls, { kind: "get", get: calls.get, receiver: OBJECT }, remember),
        ]),
        ...ask(general.index),
        ret,
      ]),
      ...ask(general.ordinary),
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
    const init: NeutralInstr[] = [n(0), n(0), { op: "record.new", type: d.place }];
    const place = globals.push({ name: "widePlace", type: nullableRef(d.place), mutable: false, init }) - 1;
    places.set(key, place);
    return place;
  };
  const own = new Set(reads.flatMap(({ index, reader }) => [index, reader]));
  const functions = mod.functions.map((fn, index) => {
    if (own.has(index)) return fn;
    const type = signatures[fn.typeIdx]!.definition as FuncTypeDef;
    const literalOf = literalOperands(fn);
    /** The literal key of the read at `i`. A parameter can hold another key than the function's writes to it say. */
    const literalKey = (ops: readonly NeutralInstr[], i: number, { kind }: KeyRead): number | undefined => {
      const [object, key, last] = [ops[i - 3], ops[i - 2], ops[i - 1]];
      if (kind === "fused" ? last?.op !== "i32.const" : !sameLocal(object, last)) return;
      if (key?.op === "local.get" && key.index < type.params.length) return;
      const global = literalOf(key);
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
