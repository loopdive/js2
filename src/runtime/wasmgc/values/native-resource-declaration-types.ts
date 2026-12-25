// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FieldDef } from "../../../wasm/model/module-records.js";
import type { RecordRole } from "../../../wasm/model/record-roles.js";

export type NativeDeclaredValType =
  | Exclude<ValType, { kind: "ref" | "ref_null" }>
  | { readonly kind: "ref" | "ref_null"; readonly typeKey: string };
// A struct field may use its own declaration key only for a plain final struct
// or an explicit extensible root (parent: { kind: "root" }, final: false).
// Other references (including parents) still require prior keys; a self field
// never authorizes a self-parent or a mutually recursive declaration population.
export interface NativeDeclaredSignature {
  readonly params: readonly NativeDeclaredValType[];
  readonly results: readonly NativeDeclaredValType[];
}
export type NativeDeclaredName =
  | string
  | { readonly kind: "array-ref-index" | "builtin-function-metadata-index"; readonly typeKey: string };
export type NativeDeclaredType =
  | {
      readonly kind: "struct";
      readonly name: NativeDeclaredName;
      readonly fields: readonly (Omit<FieldDef, "type"> & { readonly type: NativeDeclaredValType })[];
      readonly parent?: { readonly kind: "root" } | { readonly kind: "resource"; readonly typeKey: string };
      readonly final?: boolean;
      readonly role?: RecordRole;
    }
  | {
      readonly kind: "array";
      readonly name: NativeDeclaredName;
      readonly element: NativeDeclaredValType;
      readonly mutable: boolean;
      readonly role?: RecordRole;
    };
export type NativeStringValueDeclaration = {
  readonly key: string;
  readonly role: readonly string[];
  /** (#8710) `ResourceOwner`: the key holds content of the program's text, so a library need not have it. */
  readonly owner?: "program";
} & (
  | { readonly space: "type"; readonly shape: NativeDeclaredType }
  | {
      readonly space: "global";
      readonly name: string;
      readonly valueType: NativeDeclaredValType;
      readonly mutable: boolean;
    }
  | { readonly space: "function"; readonly name: string; readonly signature: NativeDeclaredSignature }
);
export type NativeStringValueReservationStep = { readonly phase: "string-types" | "resources" } & (
  | { readonly kind: "reserve"; readonly resourceKey: string }
  | {
      readonly kind: "intern-signature";
      readonly signature: NativeDeclaredSignature;
      readonly key?: string;
      readonly name?: string;
    }
);
export interface NativeResourceRecipe {
  readonly declarations: readonly NativeStringValueDeclaration[];
  readonly reservationSteps: readonly NativeStringValueReservationStep[];
}
