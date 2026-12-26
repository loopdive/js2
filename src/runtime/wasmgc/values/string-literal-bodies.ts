// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { fnv1a64 } from "../../../shared/contracts/text-digest.js";
import { madeOnceBody } from "./made-once-body.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  type NativeStringLayout,
} from "./string-layouts.js";
import { nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";
export { nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";

/** Exact self-hosted inline WTF-16 literal, independent of primary UTF8 policy. */
export function buildInlineNativeStringLiteral(
  types: { nativeStrDataTypeIdx: number; nativeStrTypeIdx: number },
  value: string,
): NeutralInstr[] {
  const ops: NeutralInstr[] = [
    { op: "i32.const", value: value.length },
    { op: "i32.const", value: 0 },
  ];
  for (let i = 0; i < value.length; i++) {
    ops.push({ op: "i32.const", value: value.charCodeAt(i) });
  }
  ops.push({ op: "sequence.new_fixed", type: types.nativeStrDataTypeIdx, length: value.length });
  ops.push({ op: "record.new", type: types.nativeStrTypeIdx });
  return ops;
}

/** #1588 encoding evidence selected by the backend-neutral IR analysis. */
export type StringEncoding = "ascii" | "utf8-guaranteed" | "wtf16";

/** V8's validated upper bound for one `array.new_fixed` instruction. */
const ARRAY_NEW_FIXED_MAX = 10000;

export type NativeLiteralPlan =
  | { readonly kind: "global"; readonly key: string; readonly refTypeIdx: number; readonly init: NeutralInstr[] }
  | { readonly kind: "callable"; readonly key: string; readonly chunks: readonly string[] };

export type NativeStringLiteralSelection =
  | { readonly kind: "global"; readonly key: string; readonly encoding: "utf8" | "wtf16" }
  | { readonly kind: "callable"; readonly key: string; readonly chunks: readonly string[] };

/** Selection, encoding evidence and oversized fallback shared by both callers. */
export function planNativeStringLiteral(
  layout: NativeStringLayout,
  utf8Storage: boolean,
  value: string,
  encoding?: StringEncoding,
): NativeLiteralPlan {
  const selection = selectNativeStringLiteral(utf8Storage, layout.utf8StrTypeIdx >= 0, value, encoding);
  if (selection.kind === "callable") return selection;
  return {
    kind: "global",
    key: selection.key,
    refTypeIdx: selection.encoding === "utf8" ? layout.utf8StrTypeIdx : layout.nativeStrTypeIdx,
    init:
      selection.encoding === "utf8"
        ? utf8StringLiteralInstrs(layout, value)
        : buildNativeWtf16LiteralInitializer(layout, value),
  };
}

/**
 * The end of a key: the text, or for a long one its beginning and its digest, because a compiled library stores its keys.
 * What is before the text tells the two apart, so no text has the key of another.
 */
const textKey = (value: string): string =>
  value.length <= 80 ? `:${value}` : `-digest:${value.length}:${fnv1a64(value)}:${value.slice(0, 40)}`;

/** The same canonical selection without physical layout coordinates. */
export function selectNativeStringLiteral(
  utf8Storage: boolean,
  utf8Available: boolean,
  value: string,
  encoding?: StringEncoding,
): NativeStringLiteralSelection {
  const utf8 = utf8Storage && utf8Available && (encoding === "ascii" || encoding === "utf8-guaranteed");
  if (utf8 && utf8Encode(value).length <= ARRAY_NEW_FIXED_MAX) {
    return {
      kind: "global",
      key: `u8${textKey(value)}`,
      encoding: "utf8",
    };
  }
  if (value.length > ARRAY_NEW_FIXED_MAX) {
    return {
      kind: "callable",
      key: `__strlit_materialize:u16${textKey(value)}`,
      chunks: splitOversizedNativeLiteral(value),
    };
  }
  return {
    kind: "global",
    key: `u16${textKey(value)}`,
    encoding: "wtf16",
  };
}

/** Raw immutable-global initializer for an i16-backed native literal. */
export function buildNativeWtf16LiteralInitializer(layout: NativeStringLayout, value: string): NeutralInstr[] {
  const instrs: NeutralInstr[] = [
    { op: "i32.const", value: value.length },
    { op: "i32.const", value: 0 },
  ];
  for (let index = 0; index < value.length; index++) {
    instrs.push({ op: "i32.const", value: value.charCodeAt(index) });
  }
  instrs.push(
    { op: "sequence.new_fixed", type: layout.nativeStrDataTypeIdx, length: value.length },
    ...wrapNativeWtf16Literal(layout, value),
  );
  return instrs;
}

/**
 * Wrap `len, off, data` (on the stack) as the literal `value`: the hashed subtype with the compile-time hash when the
 * layout has one, so a keyed read never re-hashes a literal, else a plain flat string.
 */
function wrapNativeWtf16Literal(layout: NativeStringLayout, value: string): NeutralInstr[] {
  return wrapNativeWtf16String(layout, layout.hashedStrTypeIdx < 0 ? 0 : nativeStringLiteralHash(value));
}

/** The first lookup computes a zero hash. The checked slot hint starts empty. */
export function wrapNativeWtf16String(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "hashedStrTypeIdx">,
  hash: number,
): NeutralInstr[] {
  if (layout.hashedStrTypeIdx < 0) return [{ op: "record.new", type: layout.nativeStrTypeIdx }];
  return [
    { op: "i32.const", value: hash },
    { op: "i32.const", value: 0 },
    { op: "object.null" },
    { op: "object.null" },
    { op: "object.null" },
    { op: "record.new", type: layout.hashedStrTypeIdx },
  ];
}

/** The text of the flat string that `flat` pushes, as a string with a place for its hash. */
export function withPlaceForHash(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "hashedStrTypeIdx">,
  flat: readonly NeutralInstr[],
): NeutralInstr[] {
  const type = layout.nativeStrTypeIdx;
  return [
    ...[NATIVE_STR_FIELD_LEN, NATIVE_STR_FIELD_OFF, NATIVE_STR_FIELD_DATA].flatMap((field): NeutralInstr[] => [
      ...flat,
      { op: "record.get", type, field },
    ]),
    ...wrapNativeWtf16String(layout, 0),
  ];
}

/** Raw immutable-global initializer for an i8-backed UTF-8 literal. */
function utf8StringLiteralInstrs(layout: NativeStringLayout, value: string): NeutralInstr[] {
  const bytes = utf8Encode(value);
  const instrs: NeutralInstr[] = [
    { op: "i32.const", value: value.length },
    { op: "i32.const", value: bytes.length },
    { op: "i32.const", value: 0 },
  ];
  for (const byte of bytes) instrs.push({ op: "i32.const", value: byte });
  instrs.push(
    { op: "sequence.new_fixed", type: layout.utf8StrDataTypeIdx, length: bytes.length },
    { op: "record.new", type: layout.utf8StrTypeIdx },
  );
  return instrs;
}

/** Encode well-formed UTF-16 as UTF-8 and reject stale encoding evidence. */
function utf8Encode(value: string): number[] {
  const out: number[] = [];
  for (let index = 0; index < value.length; index++) {
    let codePoint = value.charCodeAt(index);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
      const low = index + 1 < value.length ? value.charCodeAt(index + 1) : -1;
      if (low < 0xdc00 || low > 0xdfff) {
        throw new Error("native string literal has a lone high surrogate despite UTF-8 encoding evidence");
      }
      codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (low - 0xdc00);
      index++;
    } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
      throw new Error("native string literal has a lone low surrogate despite UTF-8 encoding evidence");
    }
    if (codePoint <= 0x7f) {
      out.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      out.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      out.push(0xe0 | (codePoint >> 12), 0x80 | ((codePoint >> 6) & 0x3f), 0x80 | (codePoint & 0x3f));
    } else {
      out.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return out;
}

/** Split into fixed-array-safe i16 leaves; code-point iteration crosses leaf boundaries. */
function splitOversizedNativeLiteral(value: string): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < value.length; offset += ARRAY_NEW_FIXED_MAX) {
    chunks.push(value.slice(offset, offset + ARRAY_NEW_FIXED_MAX));
  }
  return chunks;
}

function checkOversizedChunks(chunks: readonly string[], globals: readonly number[]): void {
  if (chunks.length < 2 || chunks.length !== globals.length) throw new Error("invalid native literal chunks");
}

/**
 * The Prepared materializer of an oversized literal: the first call copies the chunks into one array, wraps it as the
 * literal and stores it in `flatGlobal` (a nullable flat string, initially null); every call returns that string, so a
 * reader never flattens a rope.
 */
export function buildOversizedNativeStringFlat(
  layout: NativeStringLayout,
  chunks: readonly string[],
  globals: readonly number[],
  flatGlobal: number,
): NeutralFunction {
  checkOversizedChunks(chunks, globals);
  const data = layout.nativeStrDataTypeIdx;
  let length = 0;
  const copies: NeutralInstr[] = [];
  chunks.forEach((chunk, index) => {
    copies.push(
      { op: "local.get", index: 0 },
      { op: "i32.const", value: length },
      { op: "global.get", index: globals[index]! },
      { op: "record.get", type: layout.nativeStrTypeIdx, field: NATIVE_STR_FIELD_DATA },
      { op: "i32.const", value: 0 },
      { op: "i32.const", value: chunk.length },
      { op: "sequence.copy", to: data, from: data },
    );
    length += chunk.length;
  });
  const build: NeutralInstr[] = [
    { op: "i32.const", value: length },
    { op: "sequence.new_default", type: data },
    { op: "local.set", index: 0 },
    ...copies,
    { op: "i32.const", value: length },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: 0 },
    ...wrapNativeWtf16Literal(layout, chunks.join("")),
  ];
  return madeOnceBody(flatGlobal, [{ name: "data", type: { kind: "ref", typeIdx: data } }], build);
}

/**
 * The legacy materializer of an oversized literal: a fresh rope of the chunks per call. It stays so JS-environment
 * output is byte-identical, and goes with the legacy caller.
 */
export function buildOversizedNativeStringRope(
  layout: NativeStringLayout,
  chunks: readonly string[],
  globals: readonly number[],
): NeutralFunction {
  checkOversizedChunks(chunks, globals);
  const strRef: ValType = { kind: "ref", typeIdx: layout.anyStrTypeIdx };
  const body: NeutralInstr[] = [
    { op: "global.get", index: globals[0]! },
    { op: "local.set", index: 0 },
  ];
  let cumulativeLength = chunks[0]!.length;
  for (let index = 1; index < chunks.length; index++) {
    cumulativeLength += chunks[index]!.length;
    body.push(
      { op: "i32.const", value: cumulativeLength },
      { op: "local.get", index: 0 },
      { op: "global.get", index: globals[index]! },
      { op: "record.new", type: layout.consStrTypeIdx },
      { op: "local.set", index: 0 },
    );
  }
  body.push({ op: "local.get", index: 0 });

  return { locals: [{ name: "value", type: strRef }], body };
}
