// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Layouts of the native RegExp engine's WasmGC types: the `$NativeRegExp`
 * carrier and the backtrack frame the VM stacks. The i32 array both refer to is
 * the module's ordinary `array (mut i32)`, so it arrives as an index; the
 * constant arrays a carrier holds are built by {@link regExpI32ArrayInstrs}.
 */
import { REGEXP_I32_ARRAY_CHUNK } from "../../contracts/regexp-bytecode.js";
import type { TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { ArrayTypeDef, StructTypeDef } from "../../../wasm/model/module-records.js";

export const NATIVE_REGEXP_STRUCT_NAME = "__StandaloneRegExp";
export const REGEXP_FRAME_STRUCT_NAME = "__ReFrame";
export const REGEXP_FRAME_ARRAY_NAME = "__ReFrameArr";

/**
 * The `$NativeRegExp` struct (#1539). Holds the flags bitfield, the
 * capture-group count, the compiled bytecode program, the class table, and the
 * source pattern string. Field order is load-bearing — codegen reads by
 * `fieldIdx`.
 *
 * NOTE: field[1] must NOT be a ref-to-array. `getArrTypeIdxFromVec` (in
 * registry/types.ts) is a *structural* heuristic that classifies any struct
 * whose field[1] is a ref-to-array as a "vec struct", which makes
 * `coerceType` ref→externref attach `__make_iterable` (a JS host import). With
 * the array fields at slots 0/1 that misfires and breaks standalone purity
 * (#682's struct dodged this by having `flags:i32` at field[1]); putting the
 * i32 scalars first keeps the struct off that heuristic.
 */
export const RE_FIELD_FLAGS = 0;
export const RE_FIELD_NGROUPS = 1;
export const RE_FIELD_PROG = 2;
export const RE_FIELD_CLASS_TABLE = 3;
export const RE_FIELD_SOURCE = 4;
export const RE_FIELD_NSCRATCH = 5; // #1959 — scratch slots for PROGRESS guards
// (#4439) Exported for the reflective `String.prototype.match` body, which must
// resolve the `g` flag and reset `lastIndex` at RUNTIME — the borrowed form has
// no regex EXPRESSION for `staticRegExpFlags` to read.
export const RE_FIELD_LASTINDEX = 6;
// Keep the legacy f64 slot for the common numeric fast path, but preserve a
// non-numeric assignment opaquely until g/y exec applies ToLength. This mirrors
// the host lane's deferred-lastIndex contract without widening every existing
// numeric reflection site.
export const RE_FIELD_LASTINDEX_RAW = 7;
export const RE_FIELD_LASTINDEX_RAW_PRESENT = 8;
// (#6651 B6) [[Writable]] of the own `lastIndex` data property, inverted so a
// fresh carrier's default `0` is the spec's `writable: true` (§22.2.3.3). Set
// only by `Object.defineProperty(re, "lastIndex", {writable: false})`; read by
// the runtime `[[Set]]` arms in `regexp-lastindex-carrier.ts`. `$`-prefixed so
// the closed-struct ladders never expose it as a property.
export const RE_FIELD_LASTINDEX_NONWRITABLE = 9;

/**
 * @param i32ArrayTypeIdx `array (mut i32)`: the program and the class table.
 * @param anyStringTypeIdx the string carrier `source` is stored as.
 */
function nativeRegExpShape<Ref>(i32Array: Ref, source: Ref) {
  return {
    kind: "struct" as const,
    name: NATIVE_REGEXP_STRUCT_NAME,
    // (#5142) The pattern fields are MUTABLE: Annex B §B.2.4.1
    // `RegExp.prototype.compile` recompiles a regexp IN PLACE, so the receiver's
    // program / flags / source have to be replaceable on an existing struct.
    // There is exactly one `$NativeRegExp` heap type and nothing reads it through
    // a subtype, so widening mutability is additive.
    fields: [
      { name: "flags", type: { kind: "i32" as const }, mutable: true },
      { name: "nGroups", type: { kind: "i32" as const }, mutable: true },
      { name: "prog", type: i32Array, mutable: true },
      { name: "classTable", type: i32Array, mutable: true },
      { name: "source", type: source, mutable: true },
      // Scratch capture-slot count for PROGRESS empty-loop guards (#1959). The VM
      // caps array is sized `2*nGroups + nScratch`; scratch slots are never
      // reported as captures. Field added after source to keep lastIndex last.
      { name: "nScratch", type: { kind: "i32" as const }, mutable: true },
      // [[LastIndex]] (§22.2.7.1) — keep the numeric slot for the hot path, and
      // pair it with an opaque raw value/presence bit for deferred ToLength of
      // object assignments (`re.lastIndex = {valueOf(){...}}`).
      { name: "lastIndex", type: { kind: "f64" as const }, mutable: true },
      { name: "lastIndexRaw", type: { kind: "externref" as const }, mutable: true },
      { name: "lastIndexRawPresent", type: { kind: "i32" as const }, mutable: true },
      { name: "$lastIndexNonWritable", type: { kind: "i32" as const }, mutable: true },
    ],
  };
}

export function buildNativeRegExpType(i32ArrayTypeIdx: TypeHandle, anyStringTypeIdx: TypeHandle): StructTypeDef {
  return nativeRegExpShape(
    { kind: "ref" as const, typeIdx: i32ArrayTypeIdx },
    { kind: "ref" as const, typeIdx: anyStringTypeIdx },
  );
}

export const REGEXP_PREPARED_NAMES_FIELD = 10;
export const REGEXP_ORIGINAL_SOURCE_FIELD = 11;

export function declareNativeRegExpType(i32ArrayTypeKey: string, anyStringTypeKey: string) {
  const words = { kind: "ref" as const, typeKey: i32ArrayTypeKey };
  const text = { kind: "ref" as const, typeKey: anyStringTypeKey };
  const shape = nativeRegExpShape(words, text);
  return {
    ...shape,
    role: "js-object" as const,
    fields: [
      ...shape.fields,
      { name: "captureNames", type: words, mutable: false },
      { name: "[[OriginalSource]]", type: text, mutable: false },
    ],
  };
}

/** Leave a new matcher on the stack. The caller owns the source string and program arrays. */
export function emitNativeRegExpCreation(
  typeIdx: TypeHandle,
  compiled: { readonly flags: number; readonly nGroups: number; readonly nScratch: number },
  output: {
    emit(...instructions: NeutralInstr[]): void;
    words(field: "prog" | "class_table"): void;
    source(): boolean;
    preparedFields?(): readonly NeutralInstr[];
  },
): boolean {
  output.emit({ op: "i32.const", value: compiled.flags }, { op: "i32.const", value: compiled.nGroups });
  output.words("prog");
  output.words("class_table");
  if (!output.source()) return false;
  output.emit(
    { op: "i32.const", value: compiled.nScratch },
    { op: "f64.const", value: 0 },
    { op: "value.null" },
    { op: "i32.const", value: 0 },
    { op: "i32.const", value: 0 },
    ...(output.preparedFields?.() ?? []),
    { op: "record.new", type: typeIdx },
  );
  return true;
}

/** One backtrack alternative `{ pc, sp, caps }`, exactly like the reference VM's frame. */
function regExpFrameShape<Ref>(caps: Ref) {
  return {
    kind: "struct" as const,
    name: REGEXP_FRAME_STRUCT_NAME,
    fields: [
      { name: "pc", type: { kind: "i32" as const }, mutable: true },
      { name: "sp", type: { kind: "i32" as const }, mutable: true },
      { name: "caps", type: caps, mutable: true },
    ],
  };
}

export function buildRegExpFrameType(i32ArrayTypeIdx: TypeHandle): StructTypeDef {
  return regExpFrameShape({ kind: "ref" as const, typeIdx: i32ArrayTypeIdx });
}

export function declareRegExpFrameType(i32ArrayTypeKey: string) {
  const shape = regExpFrameShape({ kind: "ref" as const, typeKey: i32ArrayTypeKey });
  return { ...shape, fields: [...shape.fields, { name: "first", type: { kind: "i32" as const }, mutable: true }] };
}

/** The backtrack stack is nullable so a grown stack's tail can stay unallocated. */
function regExpFrameArrayShape<Ref>(element: Ref) {
  return { kind: "array" as const, name: REGEXP_FRAME_ARRAY_NAME, element, mutable: true };
}

export function buildRegExpFrameArrayType(frameTypeIdx: TypeHandle): ArrayTypeDef {
  return regExpFrameArrayShape({ kind: "ref_null" as const, typeIdx: frameTypeIdx });
}

export function declareRegExpFrameArrayType(frameTypeKey: string) {
  return regExpFrameArrayShape({ kind: "ref_null" as const, typeKey: frameTypeKey });
}

/** Values per `array.new_fixed`: V8 refuses one with more than 10,000 operands. */
export const NATIVE_REGEXP_WORD_ARRAY = Object.freeze({
  kind: "array",
  name: "__re_words",
  element: Object.freeze({ kind: "i32" }),
  mutable: true,
} as const);

/**
 * Leave one non-null i32 array holding `values` on the stack: a program, a
 * class table or a names table. Large Unicode string properties produce
 * programs past the `array.new_fixed` limit, so with a `scratchLocal` an array
 * over {@link REGEXP_I32_ARRAY_CHUNK} values is assembled in that local from bounded fixed
 * chunks; the local is requested only then. Without one, the array is always
 * a single `array.new_fixed`.
 *
 * The callers without a local hold short arrays only: dyn-ops' `/_/g` program is
 * a constant, and a global's initializer, a constant expression, is written for
 * at most one chunk (`native-regexp-literals.ts`). The direct-AST path's names
 * table is the exception: group names of about 8,000 code units pass the limit.
 */
export function regExpI32ArrayInstrs(
  i32ArrayTypeIdx: TypeHandle,
  values: readonly number[],
  scratchLocal?: () => number,
): NeutralInstr[] {
  // `array.new_fixed` needs at least one operand.
  if (values.length === 0)
    return [
      { op: "i32.const", value: 0 },
      { op: "sequence.new_default", type: i32ArrayTypeIdx },
    ];
  if (values.length <= REGEXP_I32_ARRAY_CHUNK || scratchLocal === undefined)
    return fixedI32Array(i32ArrayTypeIdx, values);
  const local = scratchLocal();
  const instrs: NeutralInstr[] = [
    { op: "i32.const", value: values.length },
    { op: "sequence.new_default", type: i32ArrayTypeIdx },
    { op: "local.set", index: local },
  ];
  for (let offset = 0; offset < values.length; offset += REGEXP_I32_ARRAY_CHUNK) {
    const chunk = values.slice(offset, offset + REGEXP_I32_ARRAY_CHUNK);
    instrs.push(
      { op: "local.get", index: local },
      { op: "i32.const", value: offset },
      ...fixedI32Array(i32ArrayTypeIdx, chunk),
      { op: "i32.const", value: 0 },
      { op: "i32.const", value: chunk.length },
      { op: "sequence.copy", to: i32ArrayTypeIdx, from: i32ArrayTypeIdx },
    );
  }
  instrs.push({ op: "local.get", index: local });
  return instrs;
}

function fixedI32Array(i32ArrayTypeIdx: TypeHandle, values: readonly number[]): NeutralInstr[] {
  const instrs: NeutralInstr[] = values.map((value) => ({ op: "i32.const", value: value | 0 }));
  instrs.push({ op: "sequence.new_fixed", type: i32ArrayTypeIdx, length: values.length });
  return instrs;
}
