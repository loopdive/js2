// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrType } from "./nodes.js";

type ValLeaf = Extract<IrType, { readonly kind: "val" }>;

/**
 * Short debug string for an IrType, used in error messages (from-ast and the function-object lowering) and, with a
 * more exact `describeVal`, in the IR text (`text/`).
 */
export function describeIrType(t: IrType, describeVal = (leaf: ValLeaf): string => leaf.val.kind): string {
  const describe = (inner: IrType): string => describeIrType(inner, describeVal);
  if (t.kind === "support-ref") return `support-ref<${t.ref.binding.bindingId}>${t.nullable ? "?" : ""}`;
  if (t.kind === "val") return describeVal(t);
  if (t.kind === "string") return "string";
  if (t.kind === "vec") return `vec<${describe(t.elementType)}>${t.nullable ? "?" : ""}`;
  if (t.kind === "object") {
    return `object{${t.shape.fields.map((f) => `${f.name}:${describe(f.type)}`).join(",")}}`;
  }
  if (t.kind === "closure" || t.kind === "callable") {
    const ps = t.signature.params.map(describe).join(",");
    return `${t.kind}(${ps})->${t.signature.returnType === null ? "void" : describe(t.signature.returnType)}`;
  }
  if (t.kind === "class") return `class<${t.shape.className}>`;
  if (t.kind === "extern") return `extern<${t.className}>`;
  if (t.kind === "fnctor") return `fnctor<${t.shape.constructorName}>`;
  // #1926 — union members / boxed inner are IrTypes; recurse.
  if (t.kind === "union") return `union<${t.members.map(describe).join(",")}>`;
  // #2949 — dynamic leaf; render the optional tag refinement when present.
  if (t.kind === "dynamic") return t.tag === undefined ? "dynamic" : `dynamic<tag:${t.tag}>`;
  return `boxed<${describe(t.inner)}>`;
}
