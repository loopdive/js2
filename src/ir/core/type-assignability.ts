// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { asVal, irTypeEquals, type IrType } from "./types.js";

/**
 * (#2856 C4) Wasm-level assignability for direct-call arguments. Exact
 * IrType equality, plus sound widenings: a tag-refined dynamic carrier into
 * an unrefined dynamic parameter, and the vec-literal-as-argument shape's
 * NON-NULL `(ref $T)` value into `(ref null $T)`. The reverse directions stay
 * rejected.
 */
export function irTypeAssignable(actual: IrType, expected: IrType): boolean {
  if (irTypeEquals(actual, expected)) return true;
  if (actual.kind === "dynamic" && expected.kind === "dynamic" && expected.tag === undefined) return true;
  if (
    actual.kind === "vec" &&
    expected.kind === "vec" &&
    !actual.nullable &&
    expected.nullable &&
    irTypeEquals(actual.elementType, expected.elementType)
  ) {
    return true;
  }
  const a = asVal(actual);
  const e = asVal(expected);
  if (
    a !== null &&
    e !== null &&
    a.kind === "ref" &&
    e.kind === "ref_null" &&
    (a as { typeIdx: number }).typeIdx === (e as { typeIdx: number }).typeIdx
  ) {
    return true;
  }
  // (#3144) class<Sub> flows into a class<Parent> param when Parent is on
  // Sub's projected parent chain: legacy registers the subclass struct as a
  // declared WasmGC subtype of the parent struct (#3000-E — `(ref $Sub)`
  // already flows into `(ref $Parent)` for `super(...)`), so the raw call
  // typechecks with no coercion. `shape.parent` is present exactly for the
  // single-level local subclasses whose parent projected — the sound set.
  if (actual.kind === "class" && expected.kind === "class") {
    for (let s = actual.shape.parent; s; s = s.parent) {
      if (s.classId === expected.shape.classId) return true;
    }
  }
  return false;
}
