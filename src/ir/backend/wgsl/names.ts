// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The values of a function as WGSL. An i32 that is a truth value is kept as a `bool` until a number is wanted. */
import type { IrType, IrValueId } from "../../core/nodes.js";

export type WgslType = "i32" | "u32" | "f32" | "bool";

export class UnsupportedOnGpuError extends Error {
  constructor(what: string) {
    super(`WebGPU has no ${what}`);
    this.name = "UnsupportedOnGpuError";
  }
}

/** WGSL has no numbers of 64 bits. One that is an f32 made wider is that f32, until it is made narrow again. */
export function wgslTypeOf(type: IrType): WgslType {
  const kind = type.kind === "val" ? type.val.kind : type.kind;
  if (kind === "i32" || kind === "f32") return kind;
  if (kind === "f64") return "f32";
  throw new UnsupportedOnGpuError(`values of the type ${kind}`);
}

const FROM_BOOL: Readonly<Record<WgslType, (text: string) => string>> = {
  bool: (text) => text,
  i32: (text) => `select(0i, 1i, ${text})`,
  u32: (text) => `select(0u, 1u, ${text})`,
  f32: (text) => `select(0f, 1f, ${text})`,
};

export class Names {
  private readonly known = new Map<IrValueId, { readonly text: string; readonly type: WgslType }>();

  set(id: IrValueId, text: string, type: WgslType): void {
    this.known.set(id, { text, type });
  }

  /** The value as one of a type; between integers and floats its bits stay the same. */
  as(id: IrValueId, wanted: WgslType): string {
    const found = this.known.get(id);
    if (!found) throw new Error(`wgsl: the value ${id} is not known here`);
    const { text, type } = found;
    if (type === wanted) return text;
    if (type === "bool") return FROM_BOOL[wanted](text);
    if (wanted === "bool") return `(${text} != 0)`;
    return `bitcast<${wanted}>(${text})`;
  }

  typeOf(id: IrValueId): WgslType {
    return this.known.get(id)!.type;
  }
}

/** A number as text. WGSL takes no infinity and no NaN as a constant. */
export function numberText(kind: "i32" | "f32", value: number): string {
  if (kind === "i32") return value === -(2 ** 31) ? "i32(-2147483648)" : `(${value}i)`;
  const single = Math.fround(value);
  if (!Number.isFinite(single)) {
    const [bits] = new Uint32Array(Float32Array.of(single).buffer);
    return `bitcast<f32>(no_bits | ${bits}u)`;
  }
  return Object.is(single, -0) ? "(-0f)" : `(${single}f)`;
}
