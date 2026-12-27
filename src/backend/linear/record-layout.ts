// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) Where the fields of a record and the elements of a sequence lie. Every block starts with QuickJS's
// eight-byte header, whose first word holds the type's number. Strings have the places of quickjs-ng's `JSString`;
// any other record is laid out field by field, a subtype behind its parent.

import { NATIVE_STRING_MAX_LENGTH } from "../../shared/contracts/longest-string.js";
import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { RecordRole } from "../../wasm/model/record-roles.js";
import {
  BLOCK_HEADER,
  JS_STRING,
  JS_STRING_KIND_SLICE,
  JS_STRING_LENGTH_MASK,
  JS_STRING_ROPE,
  JS_STRING_SLICE,
  JS_STRING_WIDE,
} from "../../shared/contracts/quickjs-layout.js";
import type { DeclaredTypes } from "./declared-types.js";
import { get, i32, op, trapIf } from "./emit.js";

/**
 * `string-length` is the length of a `JSString`, whose top bit says that the characters are 16 bits wide.
 * `string-start` is the start of a slice: a number of characters in the program, of bytes in memory.
 */
type Storage = "i8" | "i16" | "i32" | "i64" | "f32" | "f64" | "string-length" | "string-start";
export interface FieldLayout {
  readonly offset: number;
  readonly storage: Storage;
}
/** A word every record of the type has and no field holds. */
interface ConstantWord {
  readonly offset: number;
  readonly value: number;
}
export interface RecordLayout {
  readonly size: number;
  readonly fields: readonly FieldLayout[];
  readonly words: readonly ConstantWord[];
  /** A cache has room for the next one in a list (`weak-records.ts`). */
  readonly link?: FieldLayout;
}
export interface SequenceLayout {
  /** The first element; element `n` lies `n * elementSize` behind it. */
  readonly elements: FieldLayout;
  readonly elementSize: number;
  readonly length: FieldLayout;
  /** The most elements. A longer text than on WasmGC stops the program here too. */
  readonly longest: number;
}

/** The most bytes of elements: `__alloc` takes less than 2 GiB. */
const MAX_ELEMENT_BYTES = 0x7ffffff8;

const SIZES: Readonly<Record<Storage, number>> = {
  i8: 1,
  i16: 2,
  i32: 4,
  i64: 8,
  f32: 4,
  f64: 8,
  "string-length": 4,
  "string-start": 4,
};
export const align = (offset: number, size: number): number => (offset + size - 1) & -size;

/** The words of the block header, seen from the payload a reference addresses. */
export const HEADER_TYPE: FieldLayout = { offset: BLOCK_HEADER.blockIndex - BLOCK_HEADER.size, storage: "i32" };
/** The reference count of a record; the length of a sequence that is not string data. */
export const HEADER_COUNT: FieldLayout = { offset: BLOCK_HEADER.refCount - BLOCK_HEADER.size, storage: "i32" };
const STRING_LENGTH: FieldLayout = { offset: JS_STRING.length, storage: "string-length" };

/** The fixed places of a role's own fields, by field name, the constant words, and where further fields start. */
interface Placement {
  readonly at: Readonly<Record<string, FieldLayout>>;
  readonly words: readonly ConstantWord[];
  readonly end: number;
}
const PLACEMENTS: Readonly<Partial<Record<RecordRole, Placement>>> = {
  "flat-string": {
    at: {
      off: { offset: JS_STRING_SLICE.start, storage: "string-start" },
      data: { offset: JS_STRING_SLICE.parent, storage: "i32" },
    },
    words: [{ offset: JS_STRING.kind, value: JS_STRING_KIND_SLICE }],
    end: JS_STRING_SLICE.size,
  },
  "string-rope": {
    at: {
      left: { offset: JS_STRING_ROPE.left, storage: "i64" },
      right: { offset: JS_STRING_ROPE.right, storage: "i64" },
    },
    words: [{ offset: JS_STRING_ROPE.isWide, value: 1 }],
    end: JS_STRING_ROPE.size,
  },
};

export class Layouts {
  readonly #types: DeclaredTypes;
  readonly #records = new Map<number, RecordLayout>();

  constructor(types: DeclaredTypes) {
    this.#types = types;
  }

  #storage(type: ValType): Storage {
    return type.kind === "i8" || type.kind === "i16" ? type.kind : (this.#types.carrier(type).kind as Storage);
  }

  sequence(type: number): SequenceLayout {
    const storage = this.#storage(this.#types.sequence(type).element);
    const elementSize = SIZES[storage];
    const characters = this.#types.role(type) === "string-data";
    return {
      elements: { storage, offset: characters ? JS_STRING.size : 0 },
      elementSize,
      length: characters ? STRING_LENGTH : HEADER_COUNT,
      longest: characters ? NATIVE_STRING_MAX_LENGTH : Math.floor(MAX_ELEMENT_BYTES / elementSize),
    };
  }

  record(type: number): RecordLayout {
    let layout = this.#records.get(type);
    if (!layout) this.#records.set(type, (layout = this.#plan(type)));
    return layout;
  }

  /** The fields of a record that can refer to an object. */
  references(type: number): readonly { readonly type: ValType; readonly at: FieldLayout }[] {
    const { fields } = this.record(type);
    return this.#types
      .record(type)
      .fields.flatMap(({ type }, index) => (this.#types.isReference(type) ? [{ type, at: fields[index]! }] : []));
  }

  #plan(type: number): RecordLayout {
    const role = this.#types.role(type);
    // Every string starts with its length, which is its only field of unknown form.
    if (role === "string") return { size: JS_STRING.length + 4, fields: [STRING_LENGTH], words: [] };
    const parentType = this.#types.parent(type);
    const parent = parentType === undefined ? undefined : this.record(parentType);
    const placement = role && PLACEMENTS[role];
    const fields: FieldLayout[] = [...(parent?.fields ?? [])];
    const own = this.#types.record(type).fields.slice(fields.length);
    const missing = Object.keys(placement?.at ?? {}).filter((name) => own.every((field) => field.name !== name));
    if (missing.length) throw new Error(`linear backend: a ${role} has no field ${missing.join(" and no field ")}`);
    let size = placement?.end ?? parent?.size ?? 0;
    for (const field of own) {
      const storage = this.#storage(field.type);
      const offset = align(size, SIZES[storage]);
      const placed = placement?.at[field.name];
      if (!placed) size = offset + SIZES[storage];
      fields.push(placed ?? { offset, storage });
    }
    const plan = { fields, words: placement?.words ?? parent?.words ?? [] };
    if (role !== "cache") return { ...plan, size };
    const offset = align(size, SIZES.i32);
    return { ...plan, size: offset + SIZES.i32, link: { offset, storage: "i32" } };
  }
}

/** `[address] -> [value]`. A negative offset addresses the block header. */
export function load({ storage, offset }: FieldLayout): Instr[] {
  if (offset < 0) return [i32(-offset), op("i32.sub"), ...load({ storage, offset: 0 })];
  switch (storage) {
    case "i8":
      return [{ op: "i32.load8_u", align: 0, offset }];
    case "i16":
      return [{ op: "i32.load16_u", align: 1, offset }];
    case "i32":
      return [{ op: "i32.load", align: 2, offset }];
    case "f32":
      return [{ op: "f32.load", align: 2, offset }];
    case "i64":
      return [{ op: "i64.load", align: 3, offset }];
    case "f64":
      return [{ op: "f64.load", align: 3, offset }];
    case "string-length":
      return [{ op: "i32.load", align: 2, offset }, i32(JS_STRING_LENGTH_MASK), op("i32.and")];
    case "string-start":
      return [{ op: "i32.load", align: 2, offset }, i32(1), op("i32.shr_u")];
  }
}

/** `[address, value] -> []`, not for the block header. */
export function store({ storage, offset }: FieldLayout): Instr[] {
  switch (storage) {
    case "i8":
      return [{ op: "i32.store8", align: 0, offset }];
    case "i16":
      return [{ op: "i32.store16", align: 1, offset }];
    case "i32":
      return [{ op: "i32.store", align: 2, offset }];
    case "f32":
      return [{ op: "f32.store", align: 2, offset }];
    case "i64":
      return [{ op: "i64.store", align: 3, offset }];
    case "f64":
      return [{ op: "f64.store", align: 3, offset }];
    case "string-length":
      return [i32(JS_STRING_WIDE), op("i32.or"), { op: "i32.store", align: 2, offset }];
    case "string-start":
      return [i32(1), op("i32.shl"), { op: "i32.store", align: 2, offset }];
  }
}

/**
 * Traps unless `[start, start + count)` lies in the sequence. Null needs no test of its own: its length is zero, which
 * only an empty range at zero passes, or lies outside of memory.
 */
export function checkRange(sequence: number, start: number, count: number, layout: SequenceLayout): Instr[] {
  const wide = op("i64.extend_i32_u");
  return [
    get(start),
    wide,
    get(count),
    wide,
    op("i64.add"),
    get(sequence),
    ...load(layout.length),
    wide,
    op("i64.gt_u"),
    trapIf(),
  ];
}
/** `[] -> [address]`. */
export function elementAddress(sequence: number, index: number, { elements, elementSize }: SequenceLayout): Instr[] {
  return [
    get(sequence),
    i32(elements.offset),
    op("i32.add"),
    get(index),
    i32(elementSize),
    op("i32.mul"),
    op("i32.add"),
  ];
}

/** Write a word of the header of the block in `address`. */
export function header(address: number, field: FieldLayout, value: Instr[]): Instr[] {
  return [...headerWord(address, field), ...value, ...store({ ...field, offset: 0 })];
}
/** `[] -> [address]`: where the header field lies, which is before the address of the object. */
export const headerWord = (address: number, { offset }: FieldLayout): Instr[] => [
  get(address),
  i32(-offset),
  op("i32.sub"),
];
