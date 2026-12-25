// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9496) A read of a literal key, by what its place in the code remembers (`wide-record-places.ts`). A shape knows the
// key of each slot, so one comparison replaces the search by hash, also for objects of different constructors that hold
// the key in the same slot. A shape that lacks the key answers undefined while its prototypes lack it too, and any other
// object that is read again, as `Array.isArray` or a namespace, has its property remembered.
import {
  globalGet,
  i32Const as n,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import { guardOrdinaryObject } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  FROZEN_OBJECT,
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { guardLiveRecord } from "./record-table-reads.js";
import { accessLocals, hashedKey, readBody } from "./wide-record-access.js";
import { loadWideValue, PLACE, type WideLayout } from "./wide-record-layout.js";
import {
  countMemory,
  fromPlace,
  guardChain,
  guardRememberedChain,
  guardShaped,
  guardSlot,
  loadPlace,
  type MemoryGlobals,
  rememberChain,
  rememberSlot,
  toPlace,
} from "./wide-record-places.js";

const miss = { op: "br_if", depth: 0 } as const;
const ret = { op: "return" } as const;
const eqz = { op: "i32.eqz" } as const;
const isNull = { op: "object.is_null" } as const;
const same = { op: "object.same" } as const;
const call = (funcIdx: number) => ({ op: "call", funcIdx }) as const;
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });

/** A fused read takes a mark where a plain Get takes the receiver, which is the object itself in the reads here. */
export interface GeneralRead {
  readonly kind: "fused" | "get";
  readonly index: number;
  /** The same read without its own test for a wide record. */
  readonly ordinary: number;
}

/** After so many different objects a place stops to remember a single one. */
const MAX_CHANGES = 8;
/** What an own property may be, besides a deleted one, to be read from its entry alone. */
const PLAIN_ENTRY = flags.writable | flags.enumerable | flags.configurable | flags.frozenBuiltIn;

const [OBJECT, KEY, SITE] = [0, 1, 2];

/** The functions a read calls: the search in a shape, the Get of a prototype, and the test whether all of them lack a key. */
export interface ReadCalls {
  readonly slot: number;
  readonly get: number;
  readonly absent: number;
  readonly rememberOwn: number;
}

/** (object, key, place): the place remembers the object and its own property `key`, a data property. */
export function ownPropertyMemory(d: WideLayout, typeIdx: number, places: MemoryGlobals): WasmFunction<NeutralInstr> {
  const place = 2;
  const { at, locals } = localSlotTable(3, {
    bag: { name: "bag", type: nullableRef(d.object) },
    entry: { name: "entry", type: nullableRef(d.propEntry) },
  });
  const functionObject = d.records!.functionObject;
  return {
    name: "__remember_own_property",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...toPlace(d, { place }, "changes", [...fromPlace(d, { place }, "changes"), n(1), { op: "i32.add" }]),
      block([
        get(OBJECT),
        objectIs(d.object),
        ifEmpty<NeutralInstr>(
          [get(OBJECT), objectAs(d.object), set(at.bag)],
          functionObject
            ? [
                get(OBJECT),
                call(functionObject.match),
                eqz,
                { op: "br_if", depth: 1 },
                get(OBJECT),
                call(functionObject.bag),
                objectAs(d.object),
                set(at.bag),
              ]
            : [{ op: "br", depth: 1 }],
        ),
        ...guardOrdinaryObject(
          { objectType: d.object, stringWrapperType: d.stringWrapper },
          at.bag,
          miss,
          // An object the program holds in part has its own properties, and lacks only what it reports.
          flags.nullPrototype | FROZEN_OBJECT | BUILTIN_IDENTITY_ONLY_FLAG,
        ),
        get(at.bag),
        { op: "object.non_null" },
        get(KEY),
        call(d.findOwn),
        tee(at.entry),
        isNull,
        miss,
        get(at.entry),
        recordGet(d.propEntry, PROP_ENTRY_FIELD.flags),
        n(~PLAIN_ENTRY),
        { op: "i32.and" },
        miss,
        ...countMemory(d, places),
        ...toPlace(d, { place }, "object", [get(OBJECT), { op: "object.as", type: COMPARABLE_OBJECT }]),
        ...toPlace(d, { place }, "entry", [get(at.entry)]),
      ]),
    ],
  };
}

/** (object, key, number of the place): Get of a literal key. */
export function wideKeyReader(
  d: WideLayout,
  typeIdx: number,
  calls: ReadCalls,
  general: GeneralRead,
  places: MemoryGlobals,
): WasmFunction<NeutralInstr> {
  const first = 3;
  const access = accessLocals(d, first);
  const { at: own, locals } = localSlotTable(first + access.locals.length, {
    shape: { name: "shape", type: nullableRef(d.shape) },
    keys: { name: "keys", type: nullableRef(d.keys) },
    place: { name: "place", type: nullableRef(d.place) },
    proto: { name: "proto", type: nullableRef(d.object) },
    top: { name: "top", type: nullableRef(d.object) },
    value: { name: "value", type: { kind: "anyref" } },
  });
  const at = { ...access.at, ...own, ...places };
  const undefinedValue = globalGet(d.records!.undefinedGlobal);
  const ask = (funcIdx: number): NeutralInstr[] => [
    get(OBJECT),
    get(KEY),
    general.kind === "fused" ? n(0) : get(OBJECT),
    call(funcIdx),
  ];
  const trySlot = (field: "last" | "before"): NeutralInstr =>
    block([
      ...fromPlace(d, at, field),
      set(at.slot),
      ...guardSlot(d, { ...at, key: KEY }),
      ...loadWideValue(d, at.owner, at.slot),
      ret,
    ]);
  const lacksAsBefore = block([
    get(at.shape),
    ...fromPlace(d, at, "shape"),
    same,
    eqz,
    miss,
    ...guardRememberedChain(d, at, at),
    undefinedValue,
    ret,
  ]);
  const rememberLacking = block([
    ...guardChain(d, at),
    get(at.owner),
    get(at.key),
    get(at.hash),
    call(calls.absent),
    eqz,
    miss,
    ...toPlace(d, at, "shape", [get(at.shape)]),
    ...rememberChain(d, at, at),
    undefinedValue,
    ret,
  ]);
  const ownAsBefore = block([
    get(OBJECT),
    { op: "object.is", type: COMPARABLE_OBJECT },
    eqz,
    miss,
    get(OBJECT),
    { op: "object.as", type: COMPARABLE_OBJECT },
    ...fromPlace(d, at, "object"),
    same,
    eqz,
    miss,
    ...fromPlace(d, at, "entry"),
    recordGet(d.propEntry, PROP_ENTRY_FIELD.flags),
    n(~PLAIN_ENTRY),
    { op: "i32.and" },
    miss,
    ...fromPlace(d, at, "entry"),
    recordGet(d.propEntry, PROP_ENTRY_FIELD.value),
    ret,
  ]);
  return {
    name: "__read_wide_key",
    typeIdx,
    exported: false,
    locals: [...access.locals, ...locals],
    body: [
      ...loadPlace(d, at, SITE),
      block([
        ...guardShaped(d, OBJECT, at),
        trySlot("last"),
        trySlot("before"),
        lacksAsBefore,
        block([
          ...guardLiveRecord(d, OBJECT, at.owner),
          ...hashedKey(d, at),
          ...readBody(d, at, calls, { kind: "get", get: calls.get, receiver: OBJECT }, rememberSlot(d, at, at.slot), [
            rememberLacking,
          ]),
        ]),
        ...ask(general.index),
        ret,
      ]),
      ownAsBefore,
      ...ask(general.ordinary),
      set(at.value),
      ...fromPlace(d, at, "changes"),
      n(MAX_CHANGES),
      { op: "i32.lt_u" },
      ifEmpty<NeutralInstr>([get(OBJECT), get(KEY), get(at.place), call(calls.rememberOwn)]),
      get(at.value),
    ],
  };
}
