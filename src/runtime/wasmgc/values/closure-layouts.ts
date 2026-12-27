// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4241) The closure-struct HEADER layout — the single source of truth for the
 * fields every struct in the funcref-wrapper root hierarchy carries before its
 * captures, and for the predicate that recognises that header.
 *
 * ## Why this is its own module
 * The layout used to be stated in TWO places that could not see each other: the
 * mint-site constants in `funcref-wrapper-types.ts`, and a hand-written
 * `type.fields.length === 2 && fields[0] is funcref && fields[1] is i32`
 * validator inside `program-abi-type-planning.ts`'s IR closure-support check.
 * Adding the `$bag` slot satisfied the constants and silently violated the
 * validator, which does not warn — it THROWS, so all five async functions in
 * `website/playground/examples/js/async.ts` failed IR-first with
 * "non-canonical physical wrapper root" and the `check:ir-only` readiness gate
 * exited 1. Nothing in the type system connected the two statements.
 *
 * `funcref-wrapper-types.ts` cannot host the predicate, because it imports the
 * codegen barrel (`../index.js`) and `program-abi-type-planning.ts` is reachable
 * from that barrel — importing it there would close an initialization cycle
 * around `const` exports. So this module is a LEAF, importing only TYPES, for
 * the same reason and in the same shape as `closure-classifier.ts`: one
 * definition, many consumers, never two divergent copies.
 *
 * ## The layout
 * ```
 *   0  func    funcref     the lifted function reference
 *   1  $arity  i32         (#3673) declared user formal count
 *   2  $bag    externref   (#4241) carrier-intrinsic expando bag, mutable,
 *                          null until the carrier grows its first property
 *   3+ captures / TDZ flag cells / __constructible / subtype-specific fields
 * ```
 * Every capture read/write and TDZ-slot index derives from
 * {@link CLOSURE_CAPTURE_FIELD_BASE}, never a bare literal — and now so does
 * every VALIDATOR of the header.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";

/**
 * Slice 3 / #3214 B0: WasmGC allocation/type info for a closure:
 *   - A signature wrapper (`structTypeIdx`) contains field 0's funcref and is
 *     shared with the legacy `__fn_wrap_*` registry. A no-capture closure
 *     constructs it directly; it is not the cross-module carrier.
 *   - An optional captured subtype extends that signature wrapper with capture
 *     fields and is downcast from root `self` inside the lifted body.
 *
 * `funcTypeIdx` is the exact lifted function signature
 * `(ref $wrapperRoot, ...sig.params) -> sig.returnType`. The root self type,
 * field-0 read, and funcref signature together are independent of per-module
 * signature-wrapper creation order.
 */
export interface IrClosureLowering {
  readonly structTypeIdx: number;
  readonly funcFieldIdx: number;
  /** Field index for capture position `i` (0-based). Valid only for captured-subtype lowerings. */
  capFieldIdx(index: number): number;
  readonly funcTypeIdx: number;
  /**
   * Exact private singleton appended to certified standalone DOM callback
   * carriers. The thunk resolves the live absolute global index so a late
   * import-global insertion cannot stale the allocation operand.
   */
  readonly domCallbackAuthorityGlobalIdx?: () => number;
  /** Stable handle issued by the native realm state owner; called after all captures. */
  readonly realmStateInitializer?: FuncHandle;
}

/** Field 0 — the lifted function reference. */
export const CLOSURE_FUNC_FIELD_IDX = 0;
/** Field 1 — (#3673) the closure's declared user formal count. */
export const CLOSURE_ARITY_FIELD_IDX = 1;
/** Field 2 — (#4241) the carrier-intrinsic expando-bag slot. */
export const CLOSURE_BAG_FIELD_IDX = 2;
/** First capture field. Also the header's field COUNT, by construction. */
export const CLOSURE_CAPTURE_FIELD_BASE = 3;

/** The `$arity` field definition — shared by every closure-struct mint site. */
export function closureArityField(): { name: string; type: { kind: "i32" }; mutable: false } {
  return { name: "$arity", type: { kind: "i32" }, mutable: false };
}

export function closureBagField(): { name: string; type: { kind: "externref" }; mutable: true } {
  return { name: "$bag", type: { kind: "externref" }, mutable: true };
}

export type ClosureAllocationMode = "support" | "ordinary" | "host-one-shot";

export const BFN_ID_FIELD_IDX = 4;

export function createSignatureWrapperShape<P>(name: string, parent: P) {
  const fields = [
    { name: "func", type: { kind: "funcref" as const }, mutable: false },
    closureArityField(),
    closureBagField(),
  ];
  return { kind: "struct" as const, name, fields, parent, role: "js-object" as const };
}

export function createBuiltinFunctionMetadataShape<N, P>(name: N, parent: P) {
  return {
    kind: "struct" as const,
    name,
    fields: [
      // Field 0 must mirror the supertype exactly (same type + mutability) —
      // as must the #3673 $arity slot at index 1.
      { name: "func", type: { kind: "funcref" as const }, mutable: false },
      closureArityField(),
      closureBagField(),
      // Deleted-bits mask: bit 0 = "name" deleted, bit 1 = "length" deleted.
      { name: "bfnstate", type: { kind: "i32" as const }, mutable: true },
      // Metadata identity: per module in the ordinary pipeline, per reservation on
      // the Prepared path (#8703). Structurally-equivalent meta
      // subtypes cannot be distinguished by ref.test alone.
      { name: "bfnid", type: { kind: "i32" as const }, mutable: false },
    ],
    parent,
  };
}
