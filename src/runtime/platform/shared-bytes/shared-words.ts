// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10122) What the shared memory begins with, and how a thread takes a part of it that nobody else has. */
import { THREAD_PLACES } from "../../../shared/contracts/thread-host.js";
import { get, i32, op, set, when } from "../../../wasm/model/instruction-builders.js";
import type { AtomicOp, Instr, ValType } from "../../../wasm/model/instructions.js";

/** The words of the memory's first bytes. A fresh memory, all zeroes, is a valid one. */
export const WORD = {
  /** 1 while a thread changes the words below or the list of waiters. */
  lock: 0,
  /** By how much the used part goes beyond {@link FIRST}. */
  used: 4,
  /** The first and the last waiter in the list, and the first record that is free again. */
  first: 8,
  last: 12,
  free: 16,
  /** For each n below 32 the first released block with room for 2 ** n bytes and its header. */
  released: 64,
} as const;
/** The first address that is handed out. */
const FIRST = WORD.released + 4 * 32;

/** The address of the record ({@link THREAD_PLACES}) of the thread that this instance belongs to; 0 until it needs one. */
export const THREAD: { readonly get: Instr; readonly set: Instr } = {
  get: { op: "global.get", index: 0 },
  set: { op: "global.set", index: 0 },
};

/** In front of the bytes of a block. */
export const HEADER = { byteLength: 0, maxByteLength: 4, size: 8 } as const;

/** A function: its locals behind the parameters, and its code. */
export interface Body {
  readonly locals?: readonly ValType[];
  readonly body: Instr[];
}

export interface Place {
  readonly base: readonly Instr[];
  readonly offset: number;
}
export const at = (offset: number): Place => ({ base: [], offset });

const ALIGN: Readonly<Partial<Record<string, number>>> = { "8": 0, "16": 1 };
/** An atomic operation has the alignment of what it touches. */
function alignmentOf(name: AtomicOp): number {
  const part = /(?:load|store|rmw)(8|16)/.exec(name)?.[1];
  return part === undefined ? (name.startsWith("i64") ? 3 : 2) : ALIGN[part]!;
}

export function atomic(name: AtomicOp, { base, offset }: Place, ...operands: (readonly Instr[])[]): Instr[] {
  // An offset in the instruction cannot be negative.
  const address = base.length ? [...base, ...(offset < 0 ? [i32(offset), op("i32.add")] : [])] : [i32(0)];
  return [...address, ...operands.flat(), { op: name, align: alignmentOf(name), offset: offset < 0 ? 0 : offset }];
}
export const load = (place: Place): Instr[] => atomic("i32.atomic.load", place);
export const store = (place: Place, value: readonly Instr[]): Instr[] => atomic("i32.atomic.store", place, value);

const unlock: Instr[] = store(at(WORD.lock), [i32(0)]);

/**
 * `body`, which leaves nothing on the stack and does not return, while no other thread is in such a part. Those are short,
 * and a web page's own thread must not sleep, so a thread that has to wait asks again and again. Nothing in it may trap: the
 * others would ask for ever. A thread that was stopped, but still runs, ends here: only in such a part could it leave
 * the lock taken when its host ends it.
 */
export const guarded = (body: Instr[]): Instr[] => [
  {
    op: "loop",
    blockType: { kind: "empty" },
    body: [...atomic("i32.atomic.rmw.cmpxchg", at(WORD.lock), [i32(0)], [i32(1)]), { op: "br_if", depth: 0 }],
  },
  THREAD.get,
  when([...load({ base: [THREAD.get], offset: THREAD_PLACES.stopped }), when([...unlock, op("unreachable")])]),
  ...body,
  ...unlock,
];

const PAGE_BITS = 16;

/** `local` = the address, a multiple of 8, of `size` fresh bytes; 0 where the memory cannot have so many. Only `guarded`. */
export function allocateWords(size: readonly Instr[], local: number): Instr[] {
  const end: Instr[] = [
    ...load(at(WORD.used)),
    op("i64.extend_i32_u"),
    ...size,
    op("i64.extend_i32_u"),
    op("i64.add"),
    { op: "i64.const", value: BigInt(FIRST + 7) },
    op("i64.add"),
  ];
  const missingPages: Instr[] = [
    ...end,
    { op: "i64.const", value: BigInt(2 ** PAGE_BITS - 1) },
    op("i64.add"),
    { op: "i64.const", value: BigInt(PAGE_BITS) },
    op("i64.shr_u"),
    op("i32.wrap_i64"),
    op("memory.size"),
    op("i32.sub"),
  ];
  const fails: Instr[] = [get(local), op("memory.grow"), i32(-1), op("i32.eq")];
  return [
    ...assign(local, missingPages),
    ...[get(local), i32(0), op("i32.gt_s")],
    when(fails, [i32(0)], { kind: "i32" }),
    when(assign(local, [i32(0)]), [
      ...assign(local, [...load(at(WORD.used)), i32(FIRST), op("i32.add")]),
      // What is used stays a multiple of 8.
      ...store(at(WORD.used), [
        ...end,
        { op: "i64.const", value: BigInt(FIRST) },
        op("i64.sub"),
        op("i32.wrap_i64"),
        i32(-8),
        op("i32.and"),
      ]),
    ]),
  ];
}

/** `local = value`. */
export const assign = (local: number, value: readonly Instr[]): Instr[] => [...value, set(local)];
export const field = (local: number, offset: number): Place => ({ base: [get(local)], offset });
