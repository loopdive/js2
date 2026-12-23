// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";
import { isTopLevelVarList } from "../../shared/var-declaration-lists.js";
import { bindingDeclarationList } from "../bindings/binding-pattern-plan.js";

/**
 * The explicit providers that own an externref module slot: the standalone
 * DOM component (#4576) and the native `ArrayBuffer` surface (#7274).
 */
export type IrModuleExternCapability = "dom" | "native-buffer";

/** Opaque externref whose producer and uses belong to one explicit provider. */
export interface IrModuleCapabilityExternValueKind {
  readonly kind: "capability-extern";
  readonly capability: IrModuleExternCapability;
  readonly className: string;
}

export type IrModuleBindingValueKind =
  | { readonly kind: "f64" }
  | { readonly kind: "i32"; readonly semantic: "boolean" }
  // (#4208 S2 / #5289) A binding whose value is DYNAMIC — an `any`/`unknown`
  // declaration, or one a `++`/`--` retypes. Deliberately ONE kind for both
  // LANES (the `fast` flag, not the target): the source-level fact is "this
  // slot holds a JS value of unproven type", and the physical carrier —
  // `externref` in compatibility, `(ref null $AnyValue)` in fast — is the
  // lane's to pick. Both sides of the boundary pick it from `ctx.fast` alone
  // (`resolveWasmType` allocates the legacy slot, `resolveIrDynamicCarrierType`
  // resolves the IR one), so `resolveModuleBindingGlobal` arbitrates them as a
  // real agreement test rather than reinterpreting either.
  | { readonly kind: "dynamic" }
  | { readonly kind: "extern"; readonly className: string }
  | IrModuleCapabilityExternValueKind
  // (#4461) Host-free lanes lower `Map` to the WasmGC-native `$Map` struct
  // (#1103a), NOT to an externref host handle. That is a different physical
  // carrier — `(ref null $Map)` vs `externref` — so it remains distinct from
  // both ambient and capability-authenticated externref storage.
  | { readonly kind: "native-map"; readonly className: "Map" }
  // (#3523 R4-M1) A `string` module binding. Deliberately ONE kind for both
  // string backends (#679): the source-level fact is "this slot holds a JS
  // string", and the physical carrier — `externref` under host strings,
  // `(ref null $AnyString)` under `nativeStrings` — is the backend's to pick,
  // exactly as `IrType.string` defers to `IrLowerResolver.resolveString`. The
  // legacy slot is resolved against the ACTIVE backend's carrier in
  // `resolveModuleBindingGlobal`, so a lane whose allocation disagrees fails
  // the storage-agreement check there rather than silently reinterpreting it.
  | { readonly kind: "string" }
  // (#7252) A script `var` that only ever holds instances of ONE top-level
  // class: legacy stores it in a `(ref null $Class)` slot (`scriptVarHome`'s
  // `class-instance` home), and the IR reads it as that class's `class` value.
  | { readonly kind: "class-instance"; readonly classDeclaration: ts.ClassDeclaration }
  // (#7292) A script `var` whose one write is a string array literal: legacy
  // stores it in the native-string vec slot (`scriptVarHome`'s `vec` home), and
  // the IR reads it as that vec. A number vec is not admitted: its unproven
  // element read answers `NaN` where JS answers `undefined`.
  | { readonly kind: "vec"; readonly element: "string" }
  // (#7106 lever S2) A script `var` legacy stores in #1914's `exec` match-result
  // slot (`(ref null $__regexp_match_vec)`); the IR reads it as a dynamic value.
  | { readonly kind: "regexp-match" };

export interface IrModuleCapabilityExternCertification {
  readonly capability: IrModuleExternCapability;
  readonly className: string;
}

/**
 * Exact provider-owned module-storage admission. A resolver must prove both
 * the source declaration and, when present, the concrete value written to it.
 * It remains separate from ambient-host admission so an explicit capability
 * cannot reopen generic extern storage.
 */
export type IrModuleCapabilityExternResolver = (
  declaration: ts.VariableDeclaration,
  writeValue?: ts.Expression,
) => IrModuleCapabilityExternCertification | undefined;

/** (#7274) A script var certified as native-`ArrayBuffer` storage. */
export function isIrModuleNativeBufferValueKind(valueKind: IrModuleBindingValueKind): boolean {
  return valueKind.kind === "capability-extern" && valueKind.capability === "native-buffer";
}

/**
 * The capability a binding's global is ABI-pinned to: only the DOM
 * provider's slots are required capability globals (#4576); a native-buffer
 * slot is ordinary module storage.
 */
export function abiPinnedCapability(valueKind: IrModuleBindingValueKind): "dom" | undefined {
  return valueKind.kind === "capability-extern" && valueKind.capability === "dom" ? "dom" : undefined;
}

/** A provider that owns externref module slots (the DOM plan, the native-buffer plan). */
export interface IrModuleCapabilityProvider {
  readonly moduleBinding: IrModuleCapabilityExternResolver;
  /** True when a read of one of its vars hands the handle to the provider's own operation. */
  readonly consumesHandle?: (node: ts.Identifier) => boolean;
}

/**
 * (#7274) The module-binding resolver options for every provider present.
 * The first provider that certifies a declaration answers; both planning
 * sites (selection, lowering) build their options here so they agree.
 */
export function capabilityExternBindingOptions(...providers: readonly (IrModuleCapabilityProvider | undefined)[]): {
  readonly resolveCapabilityExternBinding?: IrModuleCapabilityExternResolver;
  readonly consumesCapabilityHandle?: (node: ts.Identifier) => boolean;
} {
  const present = providers.filter((p): p is IrModuleCapabilityProvider => p !== undefined);
  if (present.length === 0) return {};
  return {
    resolveCapabilityExternBinding: (declaration, writeValue) => {
      for (const provider of present) {
        const certified = provider.moduleBinding(declaration, writeValue);
        if (certified) return certified;
      }
      return undefined;
    },
    consumesCapabilityHandle: (node) => present.some((provider) => provider.consumesHandle?.(node) === true),
  };
}

/** True for either carrier of a builtin `Map` module binding (#4461). */
export function isIrModuleMapValueKind(valueKind: IrModuleBindingValueKind): boolean {
  return valueKind.kind === "native-map" || (valueKind.kind === "extern" && valueKind.className === "Map");
}

/**
 * A typed struct handle — (#7252) a class instance or (#7292) a vec: its uses
 * are the class or vec arms', neither scalar nor extern-like.
 */
export function isIrModuleStructValueKind(valueKind: IrModuleBindingValueKind): boolean {
  return valueKind.kind === "class-instance" || valueKind.kind === "vec";
}

/**
 * True when a binding exposes a reference carrier whose consumers need the
 * conservative extern discipline: ambient/capability externref, native Map, or
 * (#3523 R4-M1) a string.
 *
 * A string module binding joins this set because BOTH of its carriers are
 * reference-shaped and opaque to a shape-only selector — `externref` on the
 * host lane, `(ref null $AnyString)` on the native one. Admitting it as a
 * "scalar" instead would let the f64/boolean expression arms claim shapes
 * (unboxed `throw`, numeric method dispatch) whose string lowering was never
 * proven. A site that later earns a proven string lowering should test
 * `valueKind.kind === "string"` at that site rather than widen this predicate.
 * (#7346) The selector's `moduleExternBinding` is such a site: a read
 * `module-binding-string.ts` proves an ordinary string value is not opaque.
 *
 * (#5289) `dynamic` is deliberately NOT a member, even though both of ITS
 * carriers are reference-shaped too. The hazard this predicate exists to stop
 * — a scalar arm claiming a shape whose lowering was never proven — is already
 * stopped for `dynamic` at the site that matters: `moduleScalarExpressionFamily`
 * (`src/legacy/ir-bridge/selection/select.ts`) returns `undefined` for a dynamic binding rather than
 * falling through to the initializer's static family. That is the "test the
 * kind at the site" discipline this comment asks for, already applied. Widening
 * here instead would change every existing #4208 retype binding's consumer
 * discipline, which this issue did not measure.
 */
export function isIrModuleReferenceValueKind(valueKind: IrModuleBindingValueKind): boolean {
  return (
    valueKind.kind === "extern" ||
    valueKind.kind === "capability-extern" ||
    valueKind.kind === "native-map" ||
    valueKind.kind === "string"
  );
}

/**
 * The carrier codegen allocated as a SCRIPT `var`'s sole-home `__mod_<name>`
 * slot (`scriptVarHome`, `src/codegen/index.ts`). The resolver's value kind
 * follows from this carrier together with the checker type:
 *   - `dynamic`: `externref` off fast mode, exactly `resolveIrDynamicCarrierType`;
 *   - `string`: `(ref null $AnyString)`, the native-string carrier;
 *   - `typed`: an `f64` or `i32` slot; only a `number` / `boolean` checker type
 *     binds (an `i32` slot also holds a `Symbol`, which stays refused);
 *   - (#7252) `class-instance`: a `(ref null $Class)` slot of a user class
 *     struct; only a binding every write of which constructs that class binds;
 *   - (#7292) `vec`: the native-string vec slot; only a binding whose one write
 *     is a string array literal binds;
 *   - (#7106 lever S2) `regexp-match`: #1914's `exec` match-result slot, bound
 *     only when the IR's one write is the declaration's `.exec(…)` initializer.
 * Any other slot (another vector, an object struct, `$Map`, `externref` in
 * fast mode) is no home: no value kind's storage is exactly that carrier.
 */
export type IrScriptVarHome = "dynamic" | "string" | "typed" | "class-instance" | "vec" | "regexp-match";

/**
 * (#7106 lever L2) The home a script `var` keeps given where it is declared. A
 * declaration nested in a branch, loop body, `switch` case or `catch` may never
 * run, so its slot can be read unwritten. Only the dynamic carrier (`undefined`)
 * and a typed scalar (its zero, legacy's own answer) read that as legacy does;
 * every other home (string, class instance, regexp match, …) reads as a written
 * value, so it needs a top-level declaration. Every home goes through here.
 */
export function reachableScriptVarHome(
  declaration: ts.VariableDeclaration | ts.BindingElement,
  home: IrScriptVarHome | undefined,
): IrScriptVarHome | undefined {
  if (home === undefined || home === "dynamic" || home === "typed") return home;
  return isTopLevelVarList(bindingDeclarationList(declaration)) ? home : undefined;
}

export function isCapabilityExternKind(
  valueKind: IrModuleBindingValueKind,
): valueKind is IrModuleCapabilityExternValueKind {
  return valueKind.kind === "capability-extern";
}

/** Convert one exact provider certification into the persistent storage kind. */
export function resolveCapabilityExternKind(
  resolver: IrModuleCapabilityExternResolver | undefined,
  declaration: ts.VariableDeclaration,
  writeValue?: ts.Expression,
): IrModuleCapabilityExternValueKind | undefined {
  const certified = resolver?.(declaration, writeValue);
  return certified
    ? {
        kind: "capability-extern",
        capability: certified.capability,
        className: certified.className,
      }
    : undefined;
}

/** Re-certify every write against the declaration's frozen provider kind. */
export function capabilityExternWriteMatches(
  resolver: IrModuleCapabilityExternResolver | undefined,
  declaration: ts.VariableDeclaration,
  value: ts.Expression,
  target: IrModuleCapabilityExternValueKind,
): boolean {
  const certified = resolver?.(declaration, value);
  return certified?.capability === target.capability && certified.className === target.className;
}

/** Project only externref-backed binding kinds to their declared class. */
export function externBoundaryClassName(valueKind: IrModuleBindingValueKind): string | undefined {
  return valueKind.kind === "extern" || valueKind.kind === "capability-extern" ? valueKind.className : undefined;
}
