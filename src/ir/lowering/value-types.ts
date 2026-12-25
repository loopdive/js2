// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Maps an `IrType` to the Wasm value type that carries it, and describes shapes for error messages.
 */
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import { type IrObjectShape, type IrType, asVal } from "../nodes.js";
import type { ValType } from "../types.js";

/**
 * Lower an IrType to the Wasm ValType carried in function signatures / locals.
 *
 * For `val` IrTypes this is identity. For `union` / `boxed` IrTypes we ask
 * the resolver for the corresponding WasmGC struct type and wrap as a `ref`
 * to that struct. Throws if the resolver cannot lower the type — callers must
 * reject such IR before reaching this function.
 */
/**
 * #1926 — unwrap a `union` member / `boxed`-`refcell` inner IrType to the
 * concrete backend ValType the legacy union / ref-cell registries key on.
 *
 * V1 unions admit only scalar (`f64`/`i32`) members and ref cells only box
 * primitives, so every member / inner here is a `val`-kind IrType. We assert
 * that explicitly: a non-`val` member means an upstream pass admitted a
 * symbolic kind into a union/box the backend registries can't key on, which
 * is a selector bug — failing loud here is correct (and matches the existing
 * "resolver cannot lower …" throws).
 */
export function memberValType(t: IrType, funcName: string): ValType {
  const v = asVal(t);
  if (!v) {
    throw new Error(`ir/lower: union/boxed member must be a val-kind IrType, got ${t.kind} (${funcName})`);
  }
  return v;
}

export function lowerIrTypeToValType(t: IrType, resolver: IrLowerResolver, funcName: string): ValType {
  if (t.kind === "support-ref") {
    const typeIdx = resolver.resolveType(t.ref);
    if (!Number.isSafeInteger(typeIdx) || typeIdx < 0)
      throw new Error(`ir/lower: resolver cannot lower support-ref (${funcName})`);
    return { kind: t.nullable ? "ref_null" : "ref", typeIdx };
  }
  if (t.kind === "val") {
    if (!t.typeRef) return t.val;
    if (t.val.kind !== "ref" && t.val.kind !== "ref_null") {
      throw new Error(`ir/lower: symbolic physical type ref is attached to non-reference ${t.val.kind} (${funcName})`);
    }
    return { kind: t.val.kind, typeIdx: resolver.resolveType(t.typeRef) };
  }
  // #3214 B0 — source-level callable boundaries use the same externref ABI as
  // legacy callbacks. The signature remains in IrType for exact unpack/call
  // lowering; it has no distinct Wasm parameter representation.
  if (t.kind === "callable") return { kind: "externref" };
  if (t.kind === "string") {
    const sty = resolver.resolveString?.();
    if (!sty) {
      throw new Error(`ir/lower: resolver cannot lower string IrType (${funcName})`);
    }
    return sty;
  }
  if (t.kind === "vec") {
    const elementValType = lowerIrTypeToValType(t.elementType, resolver, funcName);
    if (t.layout) {
      return {
        kind: t.nullable ? "ref_null" : "ref",
        typeIdx: resolver.resolveType(t.layout.carrierType),
      };
    }
    const vec = resolver.resolveVecForElement?.(elementValType);
    if (!vec) throw new Error(`ir/lower: resolver cannot lower vec IrType (${funcName})`);
    return vec.valueType ?? { kind: t.nullable ? "ref_null" : "ref", typeIdx: vec.vecStructTypeIdx };
  }
  if (t.kind === "object") {
    // Object IrTypes always lower to a (ref $struct) — mutability of the
    // backing reference is decided by the caller (locals/params get a
    // non-null ref since `object.new` produces a definite struct; field
    // slots get a ref_null in the struct definition itself, see
    // `ObjectStructRegistry.resolve`).
    const obj = resolver.resolveObject?.(t.shape);
    if (!obj) {
      throw new Error(`ir/lower: resolver cannot lower object<${describeShape(t.shape)}> (${funcName})`);
    }
    return { kind: "ref", typeIdx: obj.typeIdx };
  }
  if (t.kind === "closure") {
    // Slice 3 / #3214 B0: allocation still resolves the per-signature wrapper,
    // but closure SSA values and lifted `__self` use the canonical root. The
    // same signature can be the root in one separately compiled module and a
    // child in another, so its allocation wrapper is not an ABI-stable carrier.
    const cl = resolver.resolveClosure?.(t.signature);
    if (!cl) {
      throw new Error(`ir/lower: resolver cannot lower closure (${funcName})`);
    }
    const rootTypeIdx = resolver.resolveClosureRoot?.() ?? null;
    if (rootTypeIdx === null) {
      throw new Error(`ir/lower: resolver cannot lower closure wrapper root (${funcName})`);
    }
    return { kind: "ref", typeIdx: rootTypeIdx };
  }
  if (t.kind === "class") {
    // Slice 4 (#1169d): class instances lower to a non-null `(ref
    // $ClassStruct)`. The struct is registered by the legacy
    // `collectClassDeclaration` pass — the resolver looks it up by
    // `shape.className`.
    const record = resolver.resolveClassRecord?.(t.shape);
    if (record) return { kind: "ref", typeIdx: record.typeIdx };
    const cl = resolver.resolveClass?.(t.shape);
    if (!cl) {
      throw new Error(`ir/lower: resolver cannot lower class ${t.shape.className} (${funcName})`);
    }
    return { kind: "ref", typeIdx: cl.structTypeIdx };
  }
  if (t.kind === "extern") {
    // Slice 10 (#1169i): extern-class values are opaque host references
    // — always externref at the Wasm level. The IR carries the
    // className for static dispatch, but it has no Wasm-level analogue.
    return { kind: "externref" };
  }
  if (t.kind === "union") {
    // #1926 — unwrap each member IrType to its backend ValType for the
    // legacy union registry.
    const members = t.members.map((m) => memberValType(m, funcName));
    const union = resolver.resolveUnion?.(members);
    if (!union) {
      throw new Error(`ir/lower: resolver cannot lower union<${members.map((m) => m.kind).join(",")}> (${funcName})`);
    }
    return { kind: "ref", typeIdx: union.typeIdx };
  }
  if (t.kind === "dynamic") {
    // #2949 slice 1 — the dynamic leaf lowers to the module's canonical
    // boxed-any carrier (see `IrLowerResolver.resolveDynamic` for the #1852
    // contract). The optional JsTag refinement is compile-time knowledge
    // only and never changes the carrier ValType.
    const dyn = resolver.resolveDynamic?.();
    if (!dyn) {
      throw new Error(`ir/lower: resolver cannot lower dynamic IrType (resolveDynamic missing) (${funcName})`);
    }
    return dyn;
  }
  if (t.kind === "fnctor") {
    const lowering = resolver.resolveFnctor?.(t.shape);
    if (!lowering || lowering.resultIsExternref || lowering.instanceCarrierType.kind === "externref") {
      throw new Error(`ir/lower: fnctor ${t.shape.constructorName} has no exact struct ABI resolver (${funcName})`);
    }
    return lowering.instanceCarrierType;
  }
  // boxed (refcell)
  // Slice 3 (#1169c): the resolver delegates to the legacy ref-cell
  // registry so legacy and IR ref cells share one WasmGC struct.
  // #1926 — unwrap the inner IrType to its backend ValType.
  const innerVal = memberValType(t.inner, funcName);
  if (resolver.resolveRefCell) {
    const cell = resolver.resolveRefCell(innerVal);
    if (cell) {
      return { kind: "ref", typeIdx: cell.typeIdx };
    }
  }
  const box = resolver.resolveBoxed?.(innerVal);
  if (!box) {
    throw new Error(`ir/lower: resolver cannot lower boxed<${innerVal.kind}> (${funcName})`);
  }
  return { kind: "ref", typeIdx: box.typeIdx };
}

/**
 * Compact debug string for an object shape — used in error messages so a
 * mismatched shape surfaces with its field list rather than just an opaque
 * "object" tag. Field types are rendered shallowly (kind only) to keep
 * messages readable; nested objects show as `object{...}` recursively.
 */
export function describeShape(shape: IrObjectShape): string {
  return shape.fields.map((f) => `${f.name}:${describeIrTypeShallow(f.type)}`).join(",");
}

function describeIrTypeShallow(t: IrType): string {
  if (t.kind === "support-ref") return `support-ref<${t.ref.binding.bindingId}>${t.nullable ? "?" : ""}`;
  if (t.kind === "val") return t.val.kind;
  if (t.kind === "string") return "string";
  if (t.kind === "vec") return `vec<${describeIrTypeShallow(t.elementType)}>${t.nullable ? "?" : ""}`;
  if (t.kind === "object") return `object{${describeShape(t.shape)}}`;
  if (t.kind === "closure") {
    const ps = t.signature.params.map(describeIrTypeShallow).join(",");
    return `closure(${ps})->${t.signature.returnType === null ? "void" : describeIrTypeShallow(t.signature.returnType)}`;
  }
  if (t.kind === "callable") {
    const ps = t.signature.params.map(describeIrTypeShallow).join(",");
    return `callable(${ps})->${t.signature.returnType === null ? "void" : describeIrTypeShallow(t.signature.returnType)}`;
  }
  if (t.kind === "class") return `class<${t.shape.className}>`;
  if (t.kind === "extern") return `extern<${t.className}>`;
  if (t.kind === "fnctor") return `fnctor<${t.shape.constructorName}>`;
  // #1926 — union members / boxed inner are IrTypes; recurse.
  if (t.kind === "union") return `union<${t.members.map(describeIrTypeShallow).join(",")}>`;
  // #2949 — dynamic leaf; render the optional JsTag refinement when present.
  if (t.kind === "dynamic") return t.tag === undefined ? "dynamic" : `dynamic<tag:${t.tag}>`;
  return `boxed<${describeIrTypeShallow(t.inner)}>`;
}
