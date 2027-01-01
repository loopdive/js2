// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The rows of `system-calls.ts`. Only a command has a host to ask (`src/wasi/platform/system-calls.ts`). */
import {
  type ByteCopy,
  perSystemContract,
  SHARED_MEMORY_COPIES,
  type SystemContract,
  type SystemParameter,
  type TextCopy,
} from "../contracts/system-calls.js";
import {
  f64Const,
  i32Const,
  increment,
  localGet,
  localSet,
  localTee,
  whileAbove0,
} from "../../runtime/wasmgc/values/emit-idioms.js";
import {
  carrierOf,
  inSharedMemory,
  type SharedMemoryAccess,
  slotOf,
} from "../../runtime/wasmgc/values/realm-buffer-bodies.js";
import { liveElementCount } from "../../runtime/wasmgc/values/realm-typed-array-bodies.js";
import type { ValType } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { realmBufferCarrier } from "../../backend/wasmgc/resources/native-realm-buffers.js";
import type { NativeSourceObjectRow } from "../../backend/wasmgc/resources/native-source-objects.js";
import { flatString, unitsHelper } from "../../backend/wasmgc/resources/native-text-copies.js";

const F64 = { kind: "f64" } as const;
const I32 = { kind: "i32" } as const;
const EXTERNREF = { kind: "externref" } as const;
const TYPES: Readonly<Record<SystemParameter, ValType>> = { number: F64, bytes: EXTERNREF, text: EXTERNREF };
const [ARRAY, FROM, ADDRESS, COUNT, COPIED, VIEW, DATA, AT] = [0, 1, 2, 3, 4, 5, 6, 7];
/** A text's own local, where an array has `VIEW`. */
const FLAT = 5;
const TO_INTEGER: NeutralInstr = { op: "i32.trunc_sat_f64_u" };

/** `body` for each index `AT` of the bytes in `DATA`. */
const eachByte = (body: NeutralInstr[]): NeutralInstr[] => [
  ...[localGet(COPIED), localSet(AT)],
  ...whileAbove0(AT, [...increment(AT, -1), ...body]),
];
/** The bytes from `place`, the carrier of a view and the first one's place in its buffer, into `DATA`. */
const fromSharedBytes = ({ read }: SharedMemoryAccess, place: NeutralInstr[], type: number): NeutralInstr[] =>
  eachByte([
    ...[localGet(DATA), localGet(AT), ...place, localGet(AT), { op: "i32.add" } as const, i32Const(1)],
    ...[{ op: "call", funcIdx: read } as const, { op: "i32.wrap_i64" } as const, { op: "sequence.set", type } as const],
  ]);
/** The opposite of {@link fromSharedBytes}. */
const toSharedBytes = ({ write }: SharedMemoryAccess, place: NeutralInstr[], type: number): NeutralInstr[] =>
  eachByte([
    ...[...place, localGet(AT), { op: "i32.add" } as const, i32Const(1)],
    ...[localGet(DATA), localGet(AT), { op: "sequence.get_unsigned", type } as const],
    ...[{ op: "i64.extend_i32_u" } as const, { op: "call", funcIdx: write } as const],
  ]);

/** How many of `length` elements a copy has, from `FROM` on: not more than `COUNT`, and none below 0. */
const copiedCount = (length: NeutralInstr[]): NeutralInstr[] => [
  ...length,
  { op: "f64.convert_i32_u" },
  ...[localGet(FROM), f64Const(0), { op: "f64.max" } as const, { op: "f64.sub" } as const],
  localGet(COUNT),
  { op: "f64.min" },
  TO_INTEGER,
  localTee(COPIED),
];
const ANSWER: NeutralInstr[] = [localGet(COPIED), { op: "f64.convert_i32_u" }];

/**
 * (#9485) Finds an array's data, for the function `copy` that the finished command gives its body. That one tests no
 * bounds, and what the library takes for the array's length may come from the program, so the count is limited here.
 * (#10122) The bytes of an array on memory that programs share go through data of this program.
 */
const byteCopyRow = (copy: ByteCopy, params: ValType[]): NativeSourceObjectRow => ({
  signature: { params, results: [F64] },
  own: [
    {
      name: SHARED_MEMORY_COPIES[copy],
      signature: ({ buffers }) => ({
        params: [{ kind: "ref_null", typeIdx: buffers!.bytes.typeIndex }, I32, I32, I32],
        results: [],
      }),
      body: () => ({ locals: [], body: [] }),
    },
  ],
  body: ({ buffers }, _tx, _helpers, [copied]) => {
    const carrier = realmBufferCarrier(buffers!);
    const view = carrierOf(carrier, ARRAY);
    const start: NeutralInstr[] = [
      ...view,
      slotOf(carrier, "byteOffset"),
      localGet(FROM),
      TO_INTEGER,
      { op: "i32.add" },
    ];
    const address = [localGet(ADDRESS), TO_INTEGER];
    const count = copiedCount(liveElementCount(carrier, view));
    const call: NeutralInstr = { op: "call", funcIdx: copied! };
    const ownBytes = [...view, slotOf(carrier, "data"), ...start, ...address, ...count, call];
    const type = buffers!.bytes.typeIndex;
    const place: NeutralInstr[] = [localGet(VIEW), ...start];
    const sharedBytes = (access: SharedMemoryAccess): NeutralInstr[] => [
      ...[...count, { op: "sequence.new_default", type } as const, localSet(DATA)],
      ...(copy === "store_bytes" ? fromSharedBytes(access, place, type) : []),
      ...[localGet(DATA), i32Const(0), ...address, localGet(COPIED), call],
      ...(copy === "load_bytes" ? toSharedBytes(access, place, type) : []),
    ];
    return {
      locals: [
        { name: "copied", type: I32 },
        ...(carrier.shared === undefined
          ? []
          : [
              { name: "view", type: { kind: "ref_null" as const, typeIdx: carrier.bufferTypeIdx } },
              { name: "data", type: { kind: "ref_null" as const, typeIdx: type } },
              { name: "at", type: I32 },
            ]),
      ],
      body: [
        ...(carrier.shared === undefined ? [] : [...view, localSet(VIEW)]),
        ...inSharedMemory(carrier, VIEW, { kind: "empty" }, sharedBytes, ownBytes),
        ...ANSWER,
      ],
    };
  },
});

/** (#10728) The same for the units of a text, whose length is limited here too. */
const textCopyRow = (copy: TextCopy, params: ValType[]): NativeSourceObjectRow => ({
  signature: { params, results: [F64] },
  own: [unitsHelper(SHARED_MEMORY_COPIES[copy], [I32, I32, I32])],
  body: (dependencies, tx, _helpers, [copied]) => {
    const { local, unitsAndStart, length } = flatString(dependencies, tx, FLAT);
    return {
      locals: [{ name: "copied", type: I32 }, local],
      body: [
        ...[...unitsAndStart, localGet(FROM), TO_INTEGER, { op: "i32.add" } as const],
        ...[localGet(ADDRESS), TO_INTEGER, ...copiedCount(length), { op: "call", funcIdx: copied! } as const],
        ...ANSWER,
      ],
    };
  },
});

export const SYSTEM_ROWS: Readonly<Record<SystemContract, NativeSourceObjectRow>> = perSystemContract(
  TYPES,
  (name, params) => {
    if (name === "load_bytes" || name === "store_bytes") return byteCopyRow(name, params);
    if (name === "load_text" || name === "store_text") return textCopyRow(name, params);
    return { signature: { params, results: [F64] }, body: () => ({ locals: [], body: [{ op: "unreachable" }] }) };
  },
);
