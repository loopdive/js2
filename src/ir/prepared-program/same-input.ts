// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { IR_CLASS_SHAPE_CELL } from "../core/types.js";

// The optimizer takes only plain compiler-owned records. Compare all fields, including
// the class shape brand and recursive layouts. NaNs with different payloads can be
// distinguished by a later store. Object.is already distinguishes the two zeros.
export function sameInput(left: unknown, right: unknown): boolean {
  let remaining = 1_000_000;
  const compared = new Map<object, object>();
  const bits = new DataView(new ArrayBuffer(16));
  function equal(a: unknown, b: unknown, depth: number): boolean {
    if (--remaining < 0) return false;
    if (Object.is(a, b)) {
      if (typeof a !== "number" || !Number.isNaN(a)) return true;
      bits.setFloat64(0, a);
      bits.setFloat64(8, b as number);
      return bits.getBigUint64(0) === bits.getBigUint64(8);
    }
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || depth > 96) return false;
    const proto = Object.getPrototypeOf(a);
    if (proto !== Object.getPrototypeOf(b)) return false;
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!equal(a[i], b[i], depth + 1)) return false;
      return true;
    }
    if (proto !== null && proto !== Object.prototype) return false;
    if (IR_CLASS_SHAPE_CELL in a) {
      if (compared.has(a)) return compared.get(a) === b;
      compared.set(a, b);
    }
    const keys = Reflect.ownKeys(a);
    const others = Reflect.ownKeys(b);
    if (keys.length !== others.length) return false;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      if (k !== others[i] || !equal(Reflect.get(a, k), Reflect.get(b, k), depth + 1)) return false;
    }
    return true;
  }
  return equal(left, right, 0);
}
