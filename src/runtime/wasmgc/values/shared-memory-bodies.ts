// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10122) The bodies of a realm whose shared buffers lie in a memory with other programs (`shared-bytes.ts`). Such a
 * buffer has an empty byte array, and its [[ByteOffset]] slot holds the address of its block, which is never 0. So a view
 * with an element is on such a buffer where its byte array is empty ({@link inSharedMemory}).
 */
import type { SharedBytesFunction } from "../../../shared/contracts/shared-bytes.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  MAX_BYTE_LENGTH,
  type SharedBufferContract,
  type SharedBufferResizeContract,
  type SharedMemoryContract,
} from "../../contracts/realm-buffer-family.js";
import {
  i32Const as i32,
  i32If,
  i32Local,
  i64Const as i64,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localTee as tee,
  whileLoopInstrs,
} from "./emit-idioms.js";
import {
  allocate,
  carrierLocal,
  carrierOf,
  elementSize,
  modularBits,
  rangeErrorAbove,
  rangeErrorWhere,
  REALM_BUFFER_LITERALS,
  resizable,
  slotOf,
  viewedBuffer,
  type CarrierOperands,
  type Definition,
  type RealmBufferOperands,
  type SharedMemoryAccess,
} from "./realm-buffer-bodies.js";
import { REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import { elementStart, holdsBigInts } from "./realm-typed-array-bodies.js";

/** The functions of the memory, which the finished program imports. */
export type SharedMemoryHost = Readonly<Record<SharedBytesFunction, FuncHandle>>;

export type SharedMemoryOperands = RealmBufferOperands & {
  readonly shared: SharedMemoryAccess;
  readonly host: SharedMemoryHost;
  readonly unboxNumber: FuncHandle;
  /** The low 64 bits of a BigInt carrier, where the realm holds the BigInt arrays. */
  readonly lowBits?: FuncHandle;
};

const I64 = { kind: "i64" } as const;
const empty = { kind: "empty" } as const;
const call = (funcIdx: FuncHandle): NeutralInstr => ({ op: "call", funcIdx });
const add: NeutralInstr = { op: "i32.add" };

/** The address of the block behind the buffer or view in the carrier local `carrier`, 0 where the realm has the bytes. */
const blockOf = (d: CarrierOperands, carrier: number): NeutralInstr[] => [
  get(carrier),
  slotOf(d, "buffer"),
  { op: "object.is_null" },
  i32If([get(carrier), slotOf(d, "byteOffset")], [...viewedBuffer(d, [get(carrier)]), slotOf(d, "byteOffset")]),
];

/** `while (local) body`, where `body` counts it down. */
export const whileAbove0 = (local: number, body: NeutralInstr[]): NeutralInstr[] =>
  whileLoopInstrs<NeutralInstr>([get(local), { op: "i32.eqz" }, { op: "br_if", depth: 1 }, ...body]);

/** The i64 shift of the byte at the i32 local `at`. */
const shiftOf = (at: number): NeutralInstr[] => [get(at), i32(3), { op: "i32.shl" }, { op: "i64.extend_i32_u" }];

/** `(carrier, start, size) -> bits`: the `size` bytes from `start`, the lowest first. */
export function buildSharedReadDefinition(d: SharedMemoryOperands): Definition {
  const [carrier, start, size, block, bits] = [0, 1, 2, 3, 4];
  return {
    locals: [i32Local("block"), { name: "bits", type: I64 }],
    body: [
      ...blockOf(d, carrier),
      tee(block),
      ifEmpty<NeutralInstr>([get(block), get(start), add, get(size), call(d.host.read), { op: "return" }]),
      ...whileAbove0(size, [
        ...increment(size, -1),
        get(bits),
        ...[get(carrier), slotOf(d, "data"), get(start), get(size), add],
        { op: "sequence.get_unsigned", type: d.bytesTypeIdx },
        { op: "i64.extend_i32_u" },
        ...shiftOf(size),
        { op: "i64.shl" },
        { op: "i64.or" },
        set(bits),
      ]),
      get(bits),
    ],
  };
}

/** `(carrier, start, size, bits)`, the opposite of {@link buildSharedReadDefinition}. */
export function buildSharedWriteDefinition(d: SharedMemoryOperands): Definition {
  const [carrier, start, size, bits, block] = [0, 1, 2, 3, 4];
  return {
    locals: [i32Local("block")],
    body: [
      ...blockOf(d, carrier),
      tee(block),
      ifEmpty<NeutralInstr>([get(block), get(start), add, get(size), get(bits), call(d.host.write), { op: "return" }]),
      ...whileAbove0(size, [
        ...increment(size, -1),
        ...[get(carrier), slotOf(d, "data"), get(start), get(size), add],
        get(bits),
        ...shiftOf(size),
        { op: "i64.shr_u" },
        { op: "i32.wrap_i64" },
        { op: "sequence.set", type: d.bytesTypeIdx },
      ]),
    ],
  };
}

/** `(to, toStart, from, fromStart, count)`: the bytes as they were before, where the two ranges overlap. */
export function buildSharedCopyDefinition(d: SharedMemoryOperands): Definition {
  const [to, toStart, from, fromStart, count, at, isUp] = [0, 1, 2, 3, 4, 5, 6];
  const ownBytes: NeutralInstr[] = [
    ...[get(to), slotOf(d, "data"), get(toStart), get(from), slotOf(d, "data"), get(fromStart), get(count)],
    { op: "sequence.copy", to: d.bytesTypeIdx, from: d.bytesTypeIdx },
    { op: "return" },
  ];
  const place = (start: number): NeutralInstr[] => [get(start), get(at), add];
  return {
    locals: [i32Local("at"), i32Local("isUp")],
    body: [
      ...blockOf(d, to),
      ...blockOf(d, from),
      { op: "i32.or" },
      { op: "i32.eqz" },
      ifEmpty(ownBytes),
      // From the end where the target lies behind the source, whichever memory each of them is in.
      ...[get(toStart), get(fromStart), { op: "i32.le_u" } as const, tee(isUp), { op: "i32.eqz" } as const],
      ifEmpty<NeutralInstr>([get(count), i32(1), { op: "i32.sub" }, set(at)]),
      ...whileAbove0(count, [
        ...increment(count, -1),
        ...[
          get(to),
          ...place(toStart),
          i32(1),
          get(from),
          ...place(fromStart),
          i32(1),
          call(d.shared.read),
          call(d.shared.write),
        ],
        ...[get(at), i32(1), i32(-1), get(isUp), { op: "select" } as const, add, set(at)],
      ]),
    ],
  };
}

/** `(buffer) -> byteLength`, which another program may just have changed. */
export const buildSharedByteLengthDefinition = (d: SharedMemoryOperands): Definition => ({
  locals: [],
  body: [
    ...[get(0), slotOf(d, "byteOffset")],
    i32If([get(0), slotOf(d, "byteOffset"), call(d.host.byteLength)], [get(0), slotOf(d, "byteLength")]),
  ],
});

/** A fresh SharedArrayBuffer on the block that `block` pushes, growable where `growable` pushes 1. */
const bufferOnBlock = (d: RealmBufferOperands, block: NeutralInstr[], growable: NeutralInstr[]): NeutralInstr[] =>
  allocate(
    d,
    [{ op: "global.get", index: d.prototypes.sharedArrayBuffer! }],
    REALM_BRAND.sharedArrayBuffer,
    [i32(0), { op: "sequence.new_default", type: d.bytesTypeIdx }, { op: "value.null" }, ...block, i32(0)],
    growable,
  );

/** The block for the lengths in the f64 locals into the i32 local `block`, or the RangeError. */
const allocateBlock = (d: SharedMemoryOperands, byteLength: number, maximum: number, block: number): NeutralInstr[] => [
  ...[byteLength, maximum].flatMap((local): NeutralInstr[] => [get(local), { op: "i32.trunc_sat_f64_s" }]),
  call(d.host.allocate),
  set(block),
  ...rangeErrorWhere(d, [get(block), { op: "i32.eqz" }], REALM_BUFFER_LITERALS.allocation),
];

/** `js.object.create-shared-array-buffer` there. */
const buildSharedBlockCreateDefinition = (d: SharedMemoryOperands): Definition => ({
  locals: [i32Local("block")],
  body: [
    ...rangeErrorAbove(d, 0, [i32(MAX_BYTE_LENGTH)], REALM_BUFFER_LITERALS.allocation),
    ...allocateBlock(d, 0, 0, 1),
    ...bufferOnBlock(d, [get(1)], [i32(0)]),
  ],
});

/** `js.object.create-growable-shared-array-buffer` there. */
function buildGrowableBlockCreateDefinition(d: SharedMemoryOperands): Definition {
  const [byteLength, maximum, block, growable] = [0, 1, 2, 3];
  return {
    locals: [i32Local("block"), i32Local("growable")],
    body: [
      ...[get(maximum), get(maximum), { op: "f64.eq" } as const, tee(growable), { op: "i32.eqz" } as const],
      ifEmpty<NeutralInstr>([get(byteLength), set(maximum)]),
      ...rangeErrorAbove(d, maximum, [i32(MAX_BYTE_LENGTH)], REALM_BUFFER_LITERALS.allocation),
      ...allocateBlock(d, byteLength, maximum, block),
      ...bufferOnBlock(d, [get(block)], [get(growable)]),
    ],
  };
}

/** `js.object.grow-shared-array-buffer` there. */
const buildBlockGrowDefinition = (d: SharedMemoryOperands): Definition => ({
  locals: [],
  body: [
    ...rangeErrorAbove(d, 1, [i32(MAX_BYTE_LENGTH)], REALM_BUFFER_LITERALS.allocation),
    ...rangeErrorWhere(
      d,
      [
        ...[...carrierOf(d, 0), slotOf(d, "byteOffset"), get(1), { op: "i32.trunc_sat_f64_s" } as const],
        call(d.host.grow),
        { op: "i32.eqz" },
      ],
      REALM_BUFFER_LITERALS.allocation,
    ),
  ],
});

/** `js.object.shared-buffer-name(buffer) -> name`: the address of its block, with the lowest bit set if it can grow. */
const buildSharedBufferNameDefinition = (d: SharedMemoryOperands): Definition => ({
  locals: [],
  body: [
    ...[...carrierOf(d, 0), slotOf(d, "byteOffset"), ...resizable(d, carrierOf(d, 0)), { op: "i32.or" } as const],
    { op: "f64.convert_i32_u" },
  ],
});

/** `js.object.shared-buffer-named(name) -> buffer`: another buffer on the same block. */
const buildSharedBufferNamedDefinition = (d: SharedMemoryOperands): Definition => {
  const part = (mask: number): NeutralInstr[] => [get(0), { op: "i32.trunc_sat_f64_u" }, i32(mask), { op: "i32.and" }];
  return { locals: [], body: bufferOnBlock(d, part(-8), part(1)) };
};

/** The element at the f64 parameter 1 of the TypedArray parameter 0: its size and its first byte, into i32 locals. */
function elementPlace(d: SharedMemoryOperands, view: number, size: number, start: number): NeutralInstr[] {
  return [
    ...[...carrierOf(d, 0), set(view)],
    ...[...elementSize(d, [get(view), slotOf(d, "element")]), set(size)],
    ...[...elementStart(d, [get(view)], [get(1)], get(size)), set(start)],
  ];
}

/** The bits that the element would hold for the converted value (an externref) in the local `value`. */
function elementBits(d: SharedMemoryOperands, view: number, size: number, value: number, number: number) {
  const ofNumber: NeutralInstr[] = [get(value), call(d.unboxNumber), set(number), ...modularBits(number)];
  const bits: NeutralInstr[] =
    d.lowBits === undefined
      ? ofNumber
      : [
          ...holdsBigInts(d, [get(view)]),
          { op: "if", blockType: { kind: "val", type: I64 }, then: [get(value), call(d.lowBits)], else: ofNumber },
        ];
  const unused: NeutralInstr[] = [i32(64), get(size), i32(3), { op: "i32.shl" }, { op: "i32.sub" }];
  return [...bits, i64(-1n), ...unused, { op: "i64.extend_i32_u" }, { op: "i64.shr_u" }, { op: "i64.and" }] as const;
}

/**
 * `js.object.shared-element-replace(typedArray, index, expected, replacement) -> replaced`: the write of the element where
 * it holds the bits of `expected`, with nobody in between. Both values are converted already.
 */
function buildSharedReplaceDefinition(d: SharedMemoryOperands): Definition {
  const [expected, replacement, view, size, start, block, bits, number] = [2, 3, 4, 5, 6, 7, 8, 9];
  const place: NeutralInstr[] = [get(view), get(start), get(size)];
  const newBits = elementBits(d, view, size, replacement, number);
  return {
    locals: [
      carrierLocal(d, "view"),
      ...["size", "start", "block"].map(i32Local),
      { name: "bits", type: I64 },
      { name: "number", type: { kind: "f64" } },
    ],
    body: [
      ...elementPlace(d, view, size, start),
      ...[...elementBits(d, view, size, expected, number), set(bits)],
      ...[...blockOf(d, view), tee(block)],
      i32If(
        [
          ...[get(block), get(start), add, get(size), get(bits), ...newBits, call(d.host.exchange)],
          ...[get(bits), { op: "i64.eq" } as const],
        ],
        [
          ...[...place, call(d.shared.read), get(bits), { op: "i64.eq" } as const, tee(block)],
          ...[get(block), ifEmpty<NeutralInstr>([...place, ...newBits, call(d.shared.write)])],
        ],
      ),
    ],
  };
}

/** `js.object.shared-element-wait(typedArray, index, expected) -> waiter`: 0 where the element is another value. */
function buildSharedWaitDefinition(d: SharedMemoryOperands): Definition {
  const [expected, view, size, start, number] = [2, 3, 4, 5, 6];
  return {
    locals: [carrierLocal(d, "view"), ...["size", "start"].map(i32Local), { name: "number", type: { kind: "f64" } }],
    body: [
      ...elementPlace(d, view, size, start),
      ...[...blockOf(d, view), get(start), add, get(size), ...elementBits(d, view, size, expected, number)],
      ...[call(d.host.enlist), { op: "f64.convert_i32_u" } as const],
    ],
  };
}

/** `js.object.shared-element-notify(typedArray, index, most) -> woken`: nobody waits for a buffer that is not shared. */
function buildSharedNotifyDefinition(d: SharedMemoryOperands): Definition {
  const [most, view, size, start, block] = [2, 3, 4, 5, 6];
  return {
    locals: [carrierLocal(d, "view"), ...["size", "start", "block"].map(i32Local)],
    body: [
      ...elementPlace(d, view, size, start),
      ...[...blockOf(d, view), tee(block)],
      i32If([get(block), get(start), add, get(most), call(d.host.notify)], [i32(0)]),
      { op: "f64.convert_i32_u" },
    ],
  };
}

const asked = (d: SharedMemoryOperands, name: SharedBytesFunction): Definition => ({
  locals: [],
  body: [get(0), { op: "i32.trunc_sat_f64_u" }, call(d.host[name])],
});

/** The bodies of the contracts, and of those that any realm has but one with such a memory has otherwise. */
export const SHARED_MEMORY_BODIES: Readonly<
  Record<
    SharedMemoryContract | SharedBufferContract | SharedBufferResizeContract,
    (d: SharedMemoryOperands) => Definition
  >
> = {
  "js.object.create-shared-array-buffer": buildSharedBlockCreateDefinition,
  "js.object.create-growable-shared-array-buffer": buildGrowableBlockCreateDefinition,
  "js.object.grow-shared-array-buffer": buildBlockGrowDefinition,
  "js.object.shared-buffer-name": buildSharedBufferNameDefinition,
  "js.object.shared-buffer-named": buildSharedBufferNamedDefinition,
  "js.object.shared-element-replace": buildSharedReplaceDefinition,
  "js.object.shared-element-wait": buildSharedWaitDefinition,
  "js.object.shared-element-notify": buildSharedNotifyDefinition,
  "js.object.shared-waiter-woken": (d) => asked(d, "isWoken"),
  "js.object.shared-waiter-leave": (d) => asked(d, "leave"),
  "js.object.shared-mail": (d) => ({ locals: [], body: [call(d.host.mail), { op: "f64.convert_i32_u" }] }),
  "js.object.shared-mail-wait": (d) => ({
    locals: [],
    body: [get(0), { op: "i32.trunc_sat_f64_u" }, get(1), call(d.host.sleep)],
  }),
};

/** One element written over all of a range of a shared block, `size` bytes at a time. */
export const buildSharedFillLoop = (
  { read, write }: SharedMemoryAccess,
  at: { readonly view: number; readonly size: number; readonly start: number; readonly total: number },
): NeutralInstr[] => {
  const element: NeutralInstr[] = [get(at.view), get(at.start), get(at.size), call(read)];
  const next: NeutralInstr[] = [get(at.start), get(at.total), add, get(at.size), { op: "i32.sub" }];
  // `total` counts the bytes down to those of the element itself.
  return whileLoopInstrs<NeutralInstr>([
    ...[get(at.total), get(at.size), { op: "i32.le_s" } as const, { op: "br_if", depth: 1 } as const],
    ...[get(at.view), ...next, get(at.size), ...element, call(write)],
    ...[get(at.total), get(at.size), { op: "i32.sub" } as const, set(at.total)],
  ]);
};
