// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FieldDef, TypeDef, ValType } from "../ir/types.js";
import type { WasmEncoder } from "./encoder.js";
import { heapTypeImmediate } from "./index-resolution.js";
import { valCtx, vHeapType, vIdx } from "./index-validation.js";
import { TYPE } from "./opcodes.js";

export function encodeTypeDef(t: TypeDef, enc: WasmEncoder): void {
  switch (t.kind) {
    case "func":
      enc.byte(TYPE.func);
      enc.vector(t.params, (p, e) => encodeValType(p, e));
      enc.vector(t.results, (r, e) => encodeValType(r, e));
      break;
    case "struct":
      if (t.superTypeIdx !== undefined) {
        // Wrap in sub-type encoding for class inheritance
        enc.byte(t.final ? TYPE.sub_final : TYPE.sub);
        if (t.superTypeIdx >= 0) {
          // superTypeIdx < 0 is the "root of hierarchy" sentinel — only a
          // concrete (non-negative) supertype reference is range-checked.
          if (valCtx) vIdx("supertype", t.superTypeIdx, valCtx.numTypes);
          enc.u32(1); // 1 supertype
          enc.u32(t.superTypeIdx);
        } else {
          enc.u32(0); // 0 supertypes (root of hierarchy, non-final)
        }
        enc.byte(TYPE.struct);
        enc.vector(t.fields, (f, e) => encodeFieldDef(f, e));
      } else {
        enc.byte(TYPE.struct);
        enc.vector(t.fields, (f, e) => encodeFieldDef(f, e));
      }
      break;
    case "array":
      enc.byte(TYPE.array);
      encodeStorageType(t.element, enc);
      enc.byte(t.mutable ? TYPE.mut_field : TYPE.const_field);
      break;
    case "rec":
      enc.byte(TYPE.rec);
      enc.u32(t.types.length);
      for (const sub of t.types) encodeTypeDef(sub, enc);
      break;
    case "sub":
      if (t.superType !== null) {
        if (valCtx) vIdx("supertype", t.superType, valCtx.numTypes);
        enc.byte(t.final ? TYPE.sub_final : TYPE.sub);
        enc.u32(1); // 1 supertype
        enc.u32(t.superType);
      } else if (!t.final) {
        enc.byte(TYPE.sub);
        enc.u32(0); // 0 supertypes
      }
      // else: final with no super → just encode inner type
      if (t.superType !== null || !t.final) {
        encodeTypeDef(t.type, enc);
      } else {
        encodeTypeDef(t.type, enc);
      }
      break;
  }
}

export function encodeFieldDef(f: FieldDef, enc: WasmEncoder): void {
  encodeStorageType(f.type, enc);
  enc.byte(f.mutable ? TYPE.mut_field : TYPE.const_field);
}

export function encodeStorageType(t: ValType, enc: WasmEncoder): void {
  // Packed storage types (i8, i16) are only valid in struct fields and array elements
  if (t.kind === "i8") {
    enc.byte(TYPE.i8);
    return;
  }
  if (t.kind === "i16") {
    enc.byte(TYPE.i16);
    return;
  }
  encodeValType(t, enc);
}

export function encodeValType(t: ValType, enc: WasmEncoder): void {
  switch (t.kind) {
    case "i32":
      enc.byte(TYPE.i32);
      break;
    case "i64":
      enc.byte(TYPE.i64);
      break;
    case "f32":
      enc.byte(TYPE.f32);
      break;
    case "f64":
      enc.byte(TYPE.f64);
      break;
    case "v128":
      enc.byte(TYPE.v128);
      break;
    case "funcref":
      enc.byte(TYPE.funcref);
      break;
    case "externref":
      enc.byte(TYPE.externref);
      break;
    case "ref_extern":
      enc.byte(TYPE.ref);
      enc.byte(TYPE.externref); // extern abstract heap type (-17 as s33)
      break;
    case "ref":
      if (valCtx) vHeapType(t.typeIdx);
      enc.byte(TYPE.ref);
      heapTypeImmediate(enc, t.typeIdx);
      break;
    case "ref_null":
      if (valCtx) vHeapType(t.typeIdx);
      enc.byte(TYPE.ref_null);
      heapTypeImmediate(enc, t.typeIdx);
      break;
    case "eqref":
      enc.byte(TYPE.ref_null);
      enc.byte(TYPE.eq);
      break;
    case "anyref":
      enc.byte(TYPE.ref_null);
      enc.byte(TYPE.any);
      break;
    case "i8":
    case "i16":
      // #1939 — i8/i16 are *packed storage* types, valid only inside struct
      // fields and array elements (encoded by the dedicated path at the top of
      // this function / the field encoder). Reaching them here means a packed
      // type leaked into a value position (param/result/local/global) where
      // Wasm has no such type; silently encoding it as i32 produced a binary
      // whose declared type disagreed with the values flowing through it — a
      // downstream validation error far from the leak. Fail loud instead.
      throw new Error(
        `encodeValType: packed storage type "${t.kind}" is not valid in a value position ` +
          `(only struct fields / array elements) — a packed type leaked into a param/result/local/global`,
      );
  }
}

export interface LocalGroup {
  count: number;
  type: ValType;
}

export function groupLocals(locals: { type: ValType }[]): LocalGroup[] {
  const groups: LocalGroup[] = [];
  for (const local of locals) {
    const last = groups[groups.length - 1];
    if (last && valTypeEq(last.type, local.type)) {
      last.count++;
    } else {
      groups.push({ count: 1, type: local.type });
    }
  }
  return groups;
}

function valTypeEq(a: ValType, b: ValType): boolean {
  if (a.kind !== b.kind) return false;
  if ((a.kind === "ref" || a.kind === "ref_null") && (b.kind === "ref" || b.kind === "ref_null")) {
    return a.typeIdx === b.typeIdx;
  }
  return true;
}
