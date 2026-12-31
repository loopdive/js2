// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Binary floating-point fields. Round directly from binary64 to avoid double rounding through f32. */
import { raise } from "../errors.js";
import type { Node } from "../../syntax.js";

function halfBits(x: number): number {
  const sign = x < 0 || Object.is(x, -0) ? 0x8000 : 0;
  if (Number.isNaN(x)) return 0x7e00;
  const n = Math.abs(x);
  if (n >= 65520) return sign + 0x7c00;
  // A normal has an implicit leading one. Subnormals all share the same spacing.
  let exp = -14;
  while (n >= 2 ** (exp + 1)) exp++;
  const scaled = n * 2 ** (10 - exp);
  const down = Math.floor(scaled);
  const fraction = scaled - down;
  const rounded = down + Number(fraction > 0.5 || (fraction === 0.5 && down % 2 === 1));
  return sign + (exp + 14) * 1024 + rounded;
}

function halfValue(bits: number): number {
  const sign = bits >= 0x8000 ? -1 : 1;
  const exp = (bits >> 10) & 31;
  const fraction = bits & 1023;
  if (exp === 31) return fraction ? NaN : sign * Infinity;
  return sign * (exp ? (1024 + fraction) * 2 ** (exp - 25) : fraction * 2 ** -24);
}

export function packFloat(x: number, width: number, little: boolean, at: Node): string {
  const data = new DataView(new ArrayBuffer(width));
  if (width === 2) data.setUint16(0, halfBits(x), little);
  else if (width === 4) data.setFloat32(0, x, little);
  else data.setFloat64(0, x, little);
  if (
    Number.isFinite(x) &&
    ((width === 2 && Math.abs(x) >= 65520) || (width === 4 && !Number.isFinite(data.getFloat32(0, little))))
  )
    return raise("OverflowError", `float too large to pack with ${width === 2 ? "e" : "f"} format`, at);
  let result = "";
  for (let i = 0; i < width; i++) result += String.fromCharCode(data.getUint8(i));
  return result;
}

export function unpackFloat(data: string, little: boolean): number {
  const view = new DataView(new ArrayBuffer(data.length));
  for (let i = 0; i < data.length; i++) view.setUint8(i, data.charCodeAt(i));
  if (data.length === 2) return halfValue(view.getUint16(0, little));
  return data.length === 4 ? view.getFloat32(0, little) : view.getFloat64(0, little);
}
