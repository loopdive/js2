// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../wasm/model/instructions.js";
import type { IrValueId } from "../core/nodes.js";
import { asVal, type IrType } from "../core/types.js";

export function describeKind(t: IrType): string {
  const v = asVal(t);
  if (v) return v.kind;
  return t.kind;
}

/** ValType.kind of a value, or null if unknown / not a single `val` IrType. */
export function valKindOf(typeOf: ReadonlyMap<IrValueId, IrType>, v: IrValueId): ValType["kind"] | null {
  const t = typeOf.get(v);
  if (!t) return null;
  const av = asVal(t);
  return av ? av.kind : null;
}
