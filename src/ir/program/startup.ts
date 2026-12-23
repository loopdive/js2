// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrBindingId, IrClassId, IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";

export type IrModuleInitTarget = "host" | "standalone" | "wasi";
/**
 * `called`: startup never runs the init; its call site does, once per call (a literal eval's source, #7363; a module
 * only an `import()` evaluates, #8844).
 */
export type IrModuleInitInvocationKind = "none" | "wasm-start" | "deferred-export" | "wasi-start-export" | "called";

export interface IrModuleInitInvocationPolicy {
  readonly target: IrModuleInitTarget;
  readonly kind: IrModuleInitInvocationKind;
  /** False exactly for `called`. */
  readonly exactlyOnce: boolean;
}

/** A block-function home is initialized when its block starts. */
export type IrModuleBindingDeclarationKind = "var" | "let" | "const" | "block-function";

export interface IrModuleInitBindingIntent {
  readonly declarationOrdinal: number;
  readonly names: readonly string[];
  readonly declarationKind: IrModuleBindingDeclarationKind;
  readonly mutable: boolean;
  readonly initialization: "undefined-at-instantiation" | "tdz";
  /** A realm property with no ABI global. Script properties are seeded at startup. The called eval creates its configurable property at invocation. */
  readonly objectProperty?: true | "eval";
  readonly globalBindingId: IrBindingId | null;
  readonly tdzBindingId: IrBindingId | null;
  readonly start: number;
  readonly end: number;
}

export interface IrModuleInitLiveSeedIntent {
  readonly name: string;
  readonly unitId: IrUnitId;
  readonly callableBindingId: IrBindingId;
  readonly liveGlobalBindingId: IrBindingId;
  readonly declarationOrdinal: number;
  readonly legacyKey: string;
}

export type IrModuleInitEvaluationKind =
  | "statement"
  | "variable-initializer"
  | "export-assignment"
  | "class-static-field"
  | "class-static-block";

export interface IrModuleInitEvaluationEntry {
  readonly key: string;
  readonly kind: IrModuleInitEvaluationKind;
  readonly sourceOrdinal: number;
  readonly statementOrdinal: number;
  readonly nestedOrdinal: number;
  readonly start: number;
  readonly end: number;
  readonly classId: IrClassId | null;
  readonly bindingIds: readonly IrBindingId[];
  /** Exact legacy queue identity used only by the migration parity observer. */
  readonly legacyKey: string;
}

export interface IrModuleInitExportIntent {
  readonly externalName: string;
  readonly localName: string | null;
  readonly targetBindingId: IrBindingId | null;
  readonly start: number;
  readonly end: number;
}

export type IrModuleInitPlanGapCode =
  | "missing-module-init-unit"
  | "destructuring-binding-abi"
  | "unresolved-export-target";

export interface IrModuleInitPlanGap {
  readonly code: IrModuleInitPlanGapCode;
  readonly detail: string;
  readonly start: number;
  readonly end: number;
}

/** Immutable, backend-neutral semantic inventory for one source module. */
export interface IrModuleInitPlan {
  readonly sourceId: IrSourceId;
  readonly unitId: IrUnitId | null;
  readonly executable: boolean;
  readonly restrictedGlobalConflict?: true;
  readonly bindings: readonly IrModuleInitBindingIntent[];
  readonly liveSeeds: readonly IrModuleInitLiveSeedIntent[];
  readonly evaluations: readonly IrModuleInitEvaluationEntry[];
  readonly exports: readonly IrModuleInitExportIntent[];
  readonly invocation: IrModuleInitInvocationPolicy;
  readonly gaps: readonly IrModuleInitPlanGap[];
  /**
   * (#7372 slice 3) The own properties of the single startup Script realm's global object that only a sloppy write
   * of an undeclared name creates: absent at instantiation, no ABI global.
   */
  readonly createdProperties?: readonly string[];
  /**
   * (#8045) The startup Script's global object keys GlobalDeclarationInstantiation creates (its function and `var`
   * names), in creation order: every property the Script declares, whether a binding is stored there or not.
   */
  readonly declaredProperties?: readonly string[];
  /**
   * (#8143) Code may read a key of the startup Script's global object that its storage lacks (the object escapes, or
   * the source spells such a key): the realm describes the object's enumeration, which proves an own miss or, (#8414)
   * for a declared function's or a realm global's name, answers the presence test.
   */
  readonly readsUnstoredKeys?: true;
  /** (#8844) An `import()` may evaluate the module: its init holds the evaluation's state, whatever its statements. */
  readonly evaluatedByImport?: true;
}

/** The fields `plan` holds: the required ones, then the optional ones it carries. */
export const moduleInitPlanFields = (plan: IrModuleInitPlan): readonly string[] => [
  ...["sourceId", "unitId", "executable", "bindings", "liveSeeds", "evaluations", "exports", "invocation", "gaps"],
  ...[
    "restrictedGlobalConflict",
    "createdProperties",
    "declaredProperties",
    "readsUnstoredKeys",
    "evaluatedByImport",
  ].filter((field) => Object.hasOwn(plan, field)),
];

/**
 * Whether the source instantiates the realm's Script; a literal Function body contributes a declaration-only unit, and
 * (#8844) a module that only an `import()` evaluates binds nothing of the realm's.
 */
export function bindsRealm(plan: IrModuleInitPlan): boolean {
  if (plan.evaluatedByImport && !runsAtStartup(plan)) return false;
  return (
    plan.invocation.kind !== "none" ||
    plan.executable ||
    plan.bindings.length !== 0 ||
    plan.liveSeeds.length !== 0 ||
    plan.evaluations.length !== 0 ||
    plan.exports.length !== 0 ||
    plan.createdProperties !== undefined ||
    plan.declaredProperties !== undefined
  );
}

/**
 * The Scripts the realm starts with. A called eval binds its names at the call. An empty eval text and a literal
 * Function body's source, a declaration-only unit (#8143), bind nothing of the realm.
 */
export function startupScripts(startup: readonly IrModuleInitPlan[]): readonly IrModuleInitPlan[] {
  return startup.filter((plan) => plan.invocation.kind !== "called" && bindsRealm(plan));
}

/** Whether the program's startup adapter runs this source's init; a called init runs at its call site instead. */
export function runsAtStartup(plan: IrModuleInitPlan): boolean {
  return plan.executable && plan.invocation.kind !== "called";
}

/** GlobalDeclarationInstantiation can throw even when there are no initializers. */
export function hasStartupWork(
  plan: Pick<IrModuleInitPlan, "evaluations" | "liveSeeds" | "restrictedGlobalConflict" | "evaluatedByImport">,
): boolean {
  return (
    plan.evaluations.length > 0 ||
    plan.liveSeeds.length > 0 ||
    plan.restrictedGlobalConflict === true ||
    plan.evaluatedByImport === true
  );
}
