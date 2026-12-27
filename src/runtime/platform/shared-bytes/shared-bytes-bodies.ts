// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10122) The functions of `shared-bytes.ts`, with blocks here and waiters in `waiter-list.ts`. */
import type { SharedBytesFunction } from "../../../shared/contracts/shared-bytes.js";
import { get, i32, I32, op, set, tee, when } from "../../../wasm/model/instruction-builders.js";
import type { AtomicOp, Instr, ValType } from "../../../wasm/model/instructions.js";
import { listBodies } from "./waiter-list.js";
import { allocateWords, atomic, type Body, guarded, HEADER, type Place } from "./shared-words.js";

/** How the elements of each size are read, written and exchanged. */
const ELEMENTS: readonly (readonly [size: number, load: AtomicOp, store: AtomicOp, exchange: AtomicOp])[] = [
  [1, "i32.atomic.load8_u", "i32.atomic.store8", "i32.atomic.rmw8.cmpxchg_u"],
  [2, "i32.atomic.load16_u", "i32.atomic.store16", "i32.atomic.rmw16.cmpxchg_u"],
  [4, "i32.atomic.load", "i32.atomic.store", "i32.atomic.rmw.cmpxchg"],
  [8, "i64.atomic.load", "i64.atomic.store", "i64.atomic.rmw.cmpxchg"],
];

/** The operation of a row for the size in the local 1, and its operands and result as i64. */
function bySize(which: 1 | 2 | 3, operands: readonly number[], result?: ValType): Instr[] {
  const arms = ELEMENTS.map((row): Instr[] => {
    const [size, name] = [row[0], row[which]];
    const narrow = size < 8;
    const place: Place = { base: [get(0)], offset: 0 };
    return [
      ...atomic(name, place, ...operands.map((local) => [get(local), ...(narrow ? [op("i32.wrap_i64")] : [])])),
      ...(narrow && result ? [op("i64.extend_i32_u")] : []),
    ];
  });
  return arms.reduceRight((otherwise, arm, at) => [
    get(1),
    i32(ELEMENTS[at]![0]),
    op("i32.eq"),
    when(arm, otherwise, result),
  ]);
}

const lengthOf: Place = { base: [get(0)], offset: -HEADER.size + HEADER.byteLength };
const maximumOf: Place = { base: [get(0)], offset: -HEADER.size + HEADER.maxByteLength };

const BLOCKS = {
  allocate: {
    locals: [I32],
    body: [
      ...guarded(allocateWords([get(1), i32(HEADER.size), op("i32.add")], 2)),
      get(2),
      op("i32.eqz"),
      when([i32(0), op("return")]),
      ...[get(2), i32(HEADER.size), op("i32.add"), set(2)],
      ...atomic("i32.atomic.store", { base: [get(2)], offset: lengthOf.offset }, [get(0)]),
      ...atomic("i32.atomic.store", { base: [get(2)], offset: maximumOf.offset }, [get(1)]),
      get(2),
    ],
  },
  byteLength: { body: atomic("i32.atomic.load", lengthOf) },
  maxByteLength: { body: atomic("i32.atomic.load", maximumOf) },
  grow: {
    locals: [I32],
    body: guarded([
      ...[...atomic("i32.atomic.load", lengthOf), get(1), op("i32.le_u")],
      ...[get(1), ...atomic("i32.atomic.load", maximumOf), op("i32.le_u"), op("i32.and"), tee(2)],
      when(atomic("i32.atomic.store", lengthOf, [get(1)])),
    ]).concat(get(2)),
  },
  read: { body: bySize(1, [], { kind: "i64" }) },
  write: { body: bySize(2, [2]) },
  copy: { body: [get(0), get(1), get(2), op("memory.copy")] },
  exchange: { body: bySize(3, [2, 3], { kind: "i64" }) },
} satisfies Partial<Record<SharedBytesFunction, Body>>;

/** All of them; `own` calls one of them. */
export const sharedBytesBodies = (
  own: (name: SharedBytesFunction) => Instr,
): Readonly<Record<SharedBytesFunction, Body>> => ({
  ...BLOCKS,
  ...listBodies(own),
});
