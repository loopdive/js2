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
type Storage = keyof typeof ACCESS;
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

const WORD = { align: 2, read: "i32.load", write: "i32.store" } as const;
const ACCESS = {
  i8: { align: 0, read: "i32.load8_u", write: "i32.store8" },
  i16: { align: 1, read: "i32.load16_u", write: "i32.store16" },
  i32: WORD,
  i64: { align: 3, read: "i64.load", write: "i64.store" },
  f32: { align: 2, read: "f32.load", write: "f32.store" },
  f64: { align: 3, read: "f64.load", write: "f64.store" },
  "string-length": {
    ...WORD,
    decode: () => [i32(JS_STRING_LENGTH_MASK), op("i32.and")],
    encode: () => [i32(JS_STRING_WIDE), op("i32.or")],
  },
  "string-start": { ...WORD, decode: () => [i32(1), op("i32.shr_u")], encode: () => [i32(1), op("i32.shl")] },
  identity: { ...WORD, decode: () => [op("i64.extend_i32_u")], encode: () => [op("i32.wrap_i64")] },
} as const;
const width = (storage: Storage) => 1 << ACCESS[storage].align;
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
    const elementSize = width(storage);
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
      .fields.flatMap(({ type }, index) =>
        fields[index]!.storage !== "identity" && this.#types.isReference(type) ? [{ type, at: fields[index]! }] : [],
      );
  }

  #plan(type: number): RecordLayout {
    const role = this.#types.role(type);
    // Every string starts with its length, which is its only field of unknown form.
    if (role === "string") return { size: JS_STRING.length + 4, fields: [STRING_LENGTH], words: [] };
    const parentType = this.#types.parent(type);
    const parent = parentType === undefined ? undefined : this.record(parentType);
    const placement = role && PLACEMENTS[role];
    const fields: FieldLayout[] = [...(parent?.fields ?? [])];
    const declared = this.#types.record(type).fields;
    if (fields.some((f, i) => f.storage === "identity" && declared[i]?.type.kind !== "eqref"))
      throw new Error("linear backend: incompatible inherited identity");
    const own = declared.slice(fields.length);
    const missing = Object.keys(placement?.at ?? {}).filter((name) => own.every((field) => field.name !== name));
    if (missing.length) throw new Error(`linear backend: a ${role} has no field ${missing.join(" and no field ")}`);
    let size = placement?.end ?? parent?.size ?? 0;
    const identity = this.#types.identityField(type);
    for (const field of own) {
      const storage = fields.length === identity ? "identity" : this.#storage(field.type);
      const offset = align(size, width(storage));
      const placed = placement?.at[field.name];
      if (!placed) size = offset + width(storage);
      fields.push(placed ?? { offset, storage });
    }
    const plan = { fields, words: placement?.words ?? parent?.words ?? [] };
    if (role !== "cache") return { ...plan, size };
    const offset = align(size, width("i32"));
    return { ...plan, size: offset + width("i32"), link: { offset, storage: "i32" } };
  }
}

/** `[address] -> [value]`. A negative offset addresses the block header. */
export function load({ storage, offset }: FieldLayout): Instr[] {
  if (offset < 0) return [i32(-offset), op("i32.sub"), ...load({ storage, offset: 0 })];
  const access = ACCESS[storage];
  const value = { op: access.read, align: access.align, offset };
  return "decode" in access ? [value, ...access.decode()] : [value];
}

/** `[address, value] -> []`, not for the block header. */
export function store({ storage, offset }: FieldLayout): Instr[] {
  const access = ACCESS[storage];
  const save = { op: access.write, align: access.align, offset };
  return "encode" in access ? [...access.encode(), save] : [save];
}

/**
 * Traps unless `[start, start + count)` lies in the sequence. Null needs no test of its own: its length is zero, which
 * only an empty range at zero passes, or lies outside of memory.
 */
export function checkRange(
  sequence: number,
  start: number,
  count: number | { constant: number },
  layout: SequenceLayout,
): Instr[] {
  const wide = op("i64.extend_i32_u");
  return [
    get(start),
    wide,
    typeof count === "number" ? get(count) : i32(count.constant),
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
