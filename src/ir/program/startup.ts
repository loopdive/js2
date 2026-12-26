// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrBindingId, IrClassId, IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrSourceRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { CALL_BACK } from "../../shared/contracts/page-abi.js";
import type { DeclaredGlobalKey } from "../../shared/contracts/provided-global-name.js";

/** (#9298) The export the page calls answers from the start on: `button.click()` in start-up code runs its handler. */
export const opensAtStart = (exportName: string): boolean => exportName === CALL_BACK;

export type IrModuleInitTarget = "host" | "standalone" | "wasi";
/** `called`: startup never runs the init; its call site does, once per call (a literal eval's source, #7363). */
export type IrModuleInitInvocationKind = "none" | "wasm-start" | "deferred-export" | "wasi-start-export" | "called";

export interface IrModuleInitInvocationPolicy {
  readonly target: IrModuleInitTarget;
  readonly kind: IrModuleInitInvocationKind;
  /** False exactly for `called`. */
  readonly exactlyOnce: boolean;
}

/** (#8955) A template home is initialized when its site first runs. */
export type IrModuleBindingDeclarationKind = "var" | "let" | "const" | "template";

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
  /** (#8045, #8718) The keys the startup source declares on the global object, in creation order; absent: none. */
  readonly globalKeys?: readonly DeclaredGlobalKey[];
  /**
   * (#8143) Code may read a key of the global object that its storage lacks: the object escapes, (#7372 slice 3) a
   * sloppy write creates the key, or the source spells one nothing stores. The realm then knows the object's own keys.
   */
  readonly readsUnstoredGlobalKey?: true;
  /**
   * (#9603) On the program's first own source: a call lists the enumerable own keys of a value that may be the global
   * object (`Object.keys(this)`), so the realm walks the object by its key table there.
   */
  readonly enumeratesGlobalObject?: true;
  /**
   * (#8855) The initializer has a prologue, which no statement of the source asks for: it makes the source's function
   * objects, installs the realm's built-in caller or only owns template homes (`startup-prologues.ts`).
   */
  readonly prologue?: true;
  /**
   * (#8679) On the program's first own source: the built-ins the global object stores for the keys the source spells
   * beside it, those of them a bare name reads from the object, since code may write them, and (#8213) the global
   * functions whose property it leaves out or (#9347) does not let code change (`realm/global-function-values.ts`);
   * absent: none.
   */
  readonly globalNames?: {
    readonly stored: readonly string[];
    readonly live: readonly string[];
    readonly unseeded: readonly string[];
    readonly pinned: readonly string[];
  };
  /** (#8862) The source owns a global of the dynamic value, which a module-init sets to `undefined` first (`instantiatingUnit`). */
  readonly storesUndefined?: true;
  /** (#8894) An `import()` may answer the module's namespace object, so its init runs, if only to say that it has. */
  readonly importable?: true;
}

/** The fields `plan` holds: the required ones, then the optional ones it carries. */
export const moduleInitPlanFields = (plan: IrModuleInitPlan): readonly string[] => [
  ...["sourceId", "unitId", "executable", "bindings", "liveSeeds", "evaluations", "exports", "invocation", "gaps"],
  ...[
    "restrictedGlobalConflict",
    "globalKeys",
    "readsUnstoredGlobalKey",
    "enumeratesGlobalObject",
    "globalNames",
    "storesUndefined",
    "importable",
    "prologue",
  ].filter((field) => Object.hasOwn(plan, field)),
];

/** Whether the source instantiates the realm's Script; a literal Function body contributes a declaration-only unit. */
function bindsRealm(plan: IrModuleInitPlan): boolean {
  return (
    plan.invocation.kind !== "none" ||
    plan.executable ||
    plan.bindings.length !== 0 ||
    plan.liveSeeds.length !== 0 ||
    plan.evaluations.length !== 0 ||
    plan.exports.length !== 0 ||
    plan.globalKeys !== undefined ||
    plan.readsUnstoredGlobalKey === true
  );
}

/**
 * The Script whose names are the global object's: the only source of the program's own the realm starts with. A called
 * eval binds its names at the call. An empty eval text (#8739) and a literal Function body's source, a declaration-only
 * unit (#8143), bind nothing of the realm. A realm library (#8373) adds its properties by itself, before the Script runs.
 */
export function globalObjectOwner(
  startup: readonly IrModuleInitPlan[],
  sources: readonly IrSourceRecord[],
): IrModuleInitPlan | undefined {
  const scripts = startup.filter(
    (plan, index) => plan.invocation.kind !== "called" && sources[index]!.kind !== "realm-library" && bindsRealm(plan),
  );
  return scripts.length === 1 ? scripts[0] : undefined;
}

/** Whether the program's startup adapter runs this source's init; a called init runs at its call site instead. */
export function runsAtStartup(plan: IrModuleInitPlan): boolean {
  return plan.executable && plan.invocation.kind !== "called";
}

/**
 * (#8016) The host calls start-up as an export and nothing of ours stands between, so the module must keep "start-up
 * once, then exports" itself. WASI start-up is such an export whatever the deferral.
 */
export function moduleEnforcesStartup(policy: IrModuleInitInvocationPolicy): boolean {
  return policy.target !== "host" && (policy.kind === "deferred-export" || policy.kind === "wasi-start-export");
}

/**
 * GlobalDeclarationInstantiation can throw even when there are no initializers, and (#8862) a dynamic binding without
 * one is `undefined` only once the init has stored that.
 */
export function hasStartupWork(
  plan: Pick<
    IrModuleInitPlan,
    "evaluations" | "liveSeeds" | "restrictedGlobalConflict" | "storesUndefined" | "importable" | "prologue"
  >,
): boolean {
  return (
    plan.evaluations.length > 0 ||
    plan.liveSeeds.length > 0 ||
    plan.restrictedGlobalConflict === true ||
    plan.storesUndefined === true ||
    plan.importable === true ||
    plan.prologue === true
  );
}
