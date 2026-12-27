// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `@loopdive/js2` — an ahead-of-time compiler from JavaScript and TypeScript to
 * WebAssembly GC.
 *
 * This is the package's main entry point. Use {@link compile} to turn source
 * text into a {@link CompileResult} (a Wasm binary plus a `.d.ts`, host import
 * helpers, and diagnostics), or the higher-level {@link compileFiles} /
 * {@link compileProject} for multi-file and on-disk projects. The full option
 * surface — target backend (`gc` / `linear` / `wasi` / `standalone`), native
 * strings, wasm-opt optimization, WIT generation, source maps, and more — is
 * documented on {@link CompileOptions}.
 *
 * @example
 * ```ts
 * import { compile } from "@loopdive/js2";
 *
 * const result = await compile(`
 *   export function add(a: number, b: number): number {
 *     return a + b;
 *   }
 * `);
 * const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
 * console.log((instance.exports.add as (a: number, b: number) => number)(2, 3)); // 5
 * ```
 *
 * @module
 */

import type { RuntimeGroupFingerprint } from "./emit/canonical-recgroup.js";

/**
 * A single host capability an emitted module may need from its import object.
 *
 * The compiler analyzes the source and, for every JS-host operation it cannot
 * lower to pure Wasm (string ops, `console.log`, `Math.*`, boxing/unboxing,
 * `typeof`, extern property get/set, timers, Node builtins, the JSX runtime,
 * …), records an `ImportIntent`. The runtime ({@link buildImports}) reads these
 * to synthesize the matching host functions. Discriminated on the `type` field.
 */
export type ImportIntent =
  | { type: "string_literal"; value: string }
  | { type: "math"; method: string }
  | { type: "console_log"; variant: string }
  | {
      type: "extern_class";
      className: string;
      action: "new" | "method" | "get" | "set";
      member?: string;
      namespacePath?: string[];
    }
  | { type: "string_method"; method: string }
  | { type: "builtin"; name: string }
  | { type: "declared_function"; name: string } // (#6979) an ambient `declare function` the embedder supplies
  // `constructible` marks the #4394 sibling bridge (`__make_callback_ctor`),
  // built for compiled ordinary function definitions so the host object it
  // hands out has [[Construct]] like the source callable does.
  | { type: "callback_maker"; constructible?: boolean }
  | { type: "getter_callback_maker" }
  | { type: "typeof_check"; targetType: string }
  | { type: "box"; targetType: string }
  | { type: "unbox"; targetType: string }
  | { type: "any_to_index" }
  | { type: "extern_get"; rawCallable?: boolean }
  | { type: "extern_call_raw_callable"; arity: number }
  | { type: "extern_set" }
  | { type: "extern_set_strict" } // (#2017) strict-mode [[Set]] — throws on getter-only / non-writable
  | { type: "boundary_callback"; arity: number }
  | { type: "boundary_promise"; operation: "resolve" | "reject" }
  | { type: "caught_exception" }
  | {
      type: "boundary_object";
      operation:
        | "get"
        | "set"
        | "has"
        | "delete"
        | "keys"
        | "call"
        | "apply"
        | "construct"
        | "reflectGet"
        | "reflectSet"
        | "getPrototypeOf"
        | "setPrototypeOf"
        | "getOwnPropertyDescriptor"
        | "definePropertyValue"
        | "definePropertyAccessor"
        | "getOwnPropertyNames"
        | "getOwnPropertySymbols"
        | "ownKeys"
        | "isAdmitted"
        | "callableKind"
        | "preventExtensions"
        | "reflectPreventExtensions"
        | "seal"
        | "freeze"
        | "isExtensible"
        | "isSealed"
        | "isFrozen"
        | "forInKeys";
    }
  | { type: "truthy_check" }
  | { type: "date_new" }
  | { type: "date_method"; method: string }
  | { type: "date_now" }
  | { type: "page_exchange" | "random_bits" | "monotonic_now" | "wake_after" }
  | { type: "declared_global"; name: string }
  | { type: "host_eq" }
  | { type: "host_loose_eq" }
  | { type: "host_add" }
  | { type: "host_bigint_binop" }
  | { type: "host_compare" }
  | { type: "same_value_zero" }
  | { type: "dynamic_import" }
  | { type: "proxy_create" }
  | { type: "node_builtin"; moduleName: string }
  | { type: "node_builtin_fn"; moduleName: string; name: string }
  | { type: "web_storage"; which: "local" | "session" }
  | { type: "timer_set"; mode: "timeout" | "interval" }
  | { type: "timer_clear"; mode: "timeout" | "interval" }
  | { type: "node_dirname" }
  | { type: "node_filename" }
  | { type: "node_import_meta_url" }
  | {
      // (#1540) JSX runtime binding — `_jsx`/`_jsxs`/`_Fragment`/`_jsxDEV` emitted
      // by TypeScript when `jsx: react-jsx` is set. The host binding is a user
      // runtime (`deps.jsxRuntime`) or a built-in React-shaped fallback building
      // `{ $$typeof, type, props, key, ref }` for `React.isValidElement` consumers.
      type: "jsx_runtime";
      method: "jsx" | "jsxs" | "Fragment" | "jsxDEV";
      specifier: string;
    };

/**
 * Describes one import the compiled module declares, so the host runtime can
 * build the matching entry in the Wasm import object.
 */
export interface ImportDescriptor {
  /** Wasm import namespace the entry lives in. */
  module: string;
  /** Import field name within {@link ImportDescriptor.module}. */
  name: string;
  /** Whether the import is a function or a global. */
  kind: "func" | "global";
  /** The host capability this import provides (see {@link ImportIntent}). */
  intent: ImportIntent;
  /**
   * (#4150) Declared parameter count of a `func` import, read off the wasm
   * function type. Undefined for globals.
   *
   * Wasm import call sites are fixed-arity, so this is the exact number of
   * arguments the host wrapper will ever receive — which lets `buildImports`
   * build a fixed-signature wrapper instead of one with a rest parameter that
   * allocates an args array on every crossing. The host function's own
   * `.length` cannot substitute: it excludes rest and defaulted parameters, so
   * a variadic callee under-reports and a wrapper sized from it would silently
   * drop arguments.
   */
  paramCount?: number;
  /**
   * (#7095) Set on a `declared_function` import (a user `declare function`,
   * #6979) when its single wasm result is a reference. The compiled caller then reads a native carrier, so the runtime
   * adapts a JS primitive the embedder returns; a numeric result is left to the
   * JS-API's ToNumber/ToInt32. Absent everywhere else.
   */
  refResult?: true;
}

/** A separately compiled core-Wasm provider used by a project link plan. */
export interface LinkedModuleArtifact {
  /** Deterministic import namespace exported by this provider. */
  namespace: string;
  /** Content-addressed provider Wasm bytes. */
  binary: Uint8Array;
  /** Stable cache identity including source, compiler ABI, and dependencies. */
  cacheKey: string;
  /** Provider namespaces that must be instantiated first. */
  dependencies: string[];
  /** Exported boundary names and their Wasm fields. */
  exports: string[];
  /** Canonical declaration signatures used by the package manifest. */
  exportSignatures?: Readonly<Record<string, string>>;
  /**
   * Boundary kind and Wasm field for every logical package export.  Function
   * exports retain their logical name as the field; values/classes and
   * namespace objects are exposed through deterministic getter functions.
   */
  exportBoundaries?: Readonly<Record<string, { kind: "function" | "getter" | "namespaceGetter"; field: string }>>;
  /** Package name as resolved from node_modules, when available. */
  packageName?: string;
  /** True when the provider bytes came from the content-addressed cache. */
  cacheHit?: boolean;
  /** Provider-owned imported string globals, retained for direct instantiation. */
  stringPool?: string[];
  /** Serializable adapter/import metadata for an isolated provider runtime. */
  providerMetadata?: LinkedProviderMetadata;
  /** Deferred provider initialization export, when present. */
  initExport?: "__module_init";
}

/** Serializable subset of a provider CompileResult used at instantiation. */
export interface LinkedProviderMetadata {
  imports: ImportDescriptor[];
  stringPool: string[];
  targetProfile?: import("./target-profile.js").CompileTargetProfile;
  adapterManifest?: import("./adapter-manifest.js").JavaScriptAdapterManifestV1;
  capabilityRequirements?: import("./capability-registry.js").PlatformCapabilityRequirement[];
  capabilityProviderDiagnostics?: readonly import("./capability-registry.js").CapabilityProviderDiagnostic[];
  exportBoundaryPolicies?: Readonly<Record<string, import("./boundary-policy.js").ExportBoundaryPolicy>>;
}

/** Project-level decision and diagnostics for npm package module linking. */
export interface PackageLinkPlan {
  /** Selected package output: runtime-linked providers, one merged module, or source bundling. */
  mode: "separate" | "merged" | "bundled";
  /** Stable planner version, bumped when the provider ABI changes. */
  version: 1;
  /** Human-readable reason when the planner deliberately bundled the graph. */
  fallbackReason?: string;
  /** Package namespaces in provider-before-consumer order. */
  namespaces: string[];
  /** Number of provider source compilations performed during this call. */
  compiledProviders: number;
  /** Number of providers served from the binary cache during this call. */
  cachedProviders: number;
  /** Requested static linking fell back to separate modules for this explicit reason. */
  mergeFallbackReason?: string;
}

export {
  BUNDLE_MANIFEST_FORMAT_VERSION,
  BUNDLE_MANIFEST_SECTION_NAME,
  bundleArtifactHash,
  decodeBundleManifest,
} from "./bundle-manifest.js";
export type { BundleManifestV1, BundleProviderManifest } from "./bundle-manifest.js";

export type { ExportBoundaryKind, ExportSignature, TypedArrayKind } from "./ir/types.js";
import type { ExternCImportSpec as LinearExternCImportSpec } from "./codegen-linear/c-abi.js";
export type { LinearExternCImportSpec };
export type {
  HostImportInventoryEntry,
  HostImportInventorySummary,
  HostImportPolicy,
  HostImportPolicyClass,
} from "./host-import-policy.js";
export type {
  CapabilityImportRequirement,
  CapabilityProviderDefinition,
  CapabilityProviderDiagnostic,
  CapabilityProviderDiagnosticCode,
  CapabilityProviderId,
  CapabilityProviderImportContract,
  PlatformCapabilityDefinition,
  PlatformCapabilityRequirement,
} from "./capability-registry.js";
export { PLATFORM_CAPABILITY_REGISTRY, validatePlatformCapabilityRequirements } from "./capability-registry.js";
export {
  buildCompileExplanation,
  COMPILE_EXPLANATION_SCHEMA_VERSION,
  formatCompileExplanation,
} from "./compile-explain.js";
export type { CompileExplanationInput, CompileExplanationStatus, CompileExplanationV1 } from "./compile-explain.js";
export { validateExportBoundaryPolicies } from "./boundary-policy.js";
export type { BoundarySlotPolicy, BoundaryValuePolicy, ExportBoundaryPolicy } from "./boundary-policy.js";
export {
  createJavaScriptAdapterManifest,
  JAVASCRIPT_ADAPTER_MANIFEST_SCHEMA_VERSION,
  validateJavaScriptAdapterManifest,
} from "./adapter-manifest.js";
export type { JavaScriptAdapterManifestInput, JavaScriptAdapterManifestV1 } from "./adapter-manifest.js";
export type {
  IrInvariantCode,
  IrObservedOutcome,
  IrOutcomePolicy,
  IrOutcomePolicyVerdict,
  IrUnsupportedCode,
} from "./ir/outcomes.js";
// (#5285) The `<module-init>` row's diagnostic refusal list. Public because the
// census and the `check:ir-only` lane read it off `CompileResult.irOutcomes`.
export type { IrModuleBindingRefusal, IrModuleBindingRefusalArm } from "./ir/modules/module-bindings.js";
// Outcome rows expose these opaque IDs; inventory/ABI construction remains an
// internal IR seam until later R1 commits wire it into compiler ownership.
export type { IrSourceId, IrUnitId } from "./ir/identity.js";
import type { ExportSignature } from "./ir/types.js";
import type { IrObservedOutcome } from "./ir/outcomes.js";
import type { BuildPreference, LaneWidth } from "./shared/contracts/build-preference.js";
import type { LibraryLink, LibraryModule } from "./shared/contracts/library-link.js";

/**
 * The output of a `compile*` call: the compiled Wasm binary plus the artifacts
 * and metadata needed to instantiate, type, and debug it.
 */
export interface CompileResult {
  /** Optional Wasm companion. Instantiate the pair with instantiateLinkedProject. */
  regExpModule?: Uint8Array;
  /** (#9862) The library that a program compiled with `libraryLink: "dynamic"` imports, the same for many programs. */
  libraryModule?: LibraryModule;
  /** Wasm binary with GC proposal */
  binary: Uint8Array;
  /** What the same compile with target "linear" gives, where `besideLinear` asked for it. It can fail on its own. */
  linear?: CompileResult;
  /** WAT text representation (debug) */
  wat: string;
  /** TypeScript declaration file for exports and imports */
  dts: string;
  /** JS module with createImports() helper function */
  importsHelper: string;
  /** true if compilation was successful */
  success: boolean;
  /** Error messages with line numbers */
  errors: CompileError[];
  /** String literal pool (values used in the source) */
  stringPool: string[];
  /** Source map v3 JSON string (only present when sourceMap option is enabled) */
  sourceMap?: string;
  /** Import descriptors for closed import building */
  imports: ImportDescriptor[];
  /**
   * Structural identity of the frozen runtime GC rec group (#2527).
   *
   * Native-string artifacts expose this sidecar so a linker can verify that
   * a separately compiled provider and consumer share the same WasmGC type
   * identity. It is intentionally absent for modules that do not participate
   * in the native-string runtime ABI.
   */
  runtimeRecGroupFingerprint?: RuntimeGroupFingerprint;
  /** Frozen compile policy used for provider and interop decisions (#4396). */
  targetProfile?: import("./target-profile.js").CompileTargetProfile;
  /**
   * Every emitted import classified as platform capability, boundary adapter,
   * lifecycle support, replaceable accelerator, legacy semantics, or unknown
   * (#4401). Successful compiler results always populate this inventory;
   * `unknown` is actionable debt, never implicit approval.
   */
  hostImportInventory?: import("./host-import-policy.js").HostImportInventoryEntry[];
  /** Deterministic inventory counts for explain output and migration ratchets (#4401). */
  hostImportSummary?: import("./host-import-policy.js").HostImportInventorySummary;
  /** Versioned, provider-neutral platform authority requested by this module (#4398). */
  capabilityRequirements?: import("./capability-registry.js").PlatformCapabilityRequirement[];
  /** Fail-loud ABI/provider validation for the selected capability bindings (#4398). */
  capabilityProviderDiagnostics?: readonly import("./capability-registry.js").CapabilityProviderDiagnostic[];
  /** Stable provider/capability/value-boundary explanation derived from the frozen compile plan (#4382/#4398). */
  explanation?: import("./compile-explain.js").CompileExplanationV1;
  /** (#9476) What the compiler could not prove and what that costs, by function. Only from the IR path. */
  performanceReport?: import("./ir/text/performance-report.js").PerformanceReport;
  /** C header file content (only present when abi: "c") */
  cHeader?: string;
  /** WIT interface definition (only present when wit option is enabled) */
  wit?: string;
  /** Whether the source declares an exported main() function */
  hasMain: boolean;
  /** Whether the source has top-level executable statements (module init code) */
  hasTopLevelStatements: boolean;
  /** (#9024) Whether the top-level code ran to its end while compiling, so that instantiating only restores its state. */
  startedWhileCompiling?: boolean;
  /**
   * Per-export boundary classifications (#1700/#4399). Surfaced so
   * {@link wrapExports} can marshal typed arrays and native strings across the
   * JS↔Wasm boundary. The Wasm signature alone does not retain every
   * source-level boundary distinction, so codegen exposes it as metadata.
   *
   * Only present (and even then, possibly an empty object) when at least
   * one exported function has a classified param or return. Forward the
   * value to `wrapExports(instance, { signatures: result.exportSignatures })`.
   */
  exportSignatures?: Record<string, ExportSignature>;
  /** Frozen copy/live/opaque policy for every classified export value (#4399). */
  exportBoundaryPolicies?: Readonly<Record<string, import("./boundary-policy.js").ExportBoundaryPolicy>>;
  /** Frozen v1 plan consumed by the generated JavaScript value/capability adapter (#4399). */
  adapterManifest?: import("./adapter-manifest.js").JavaScriptAdapterManifestV1;
  /**
   * Ready-to-pass JS-host import object for default/JS-host mode (#1667).
   *
   * In default mode the compiled binary needs host imports (`env.*`,
   * `wasm:js-string`, `string_constants`), so `WebAssembly.instantiate(binary,
   * {})` throws. This getter wires the runtime helpers from {@link buildImports}
   * into a single object the caller passes directly:
   *
   * ```js
   * const r = await compile(src);
   * const { instance } = await WebAssembly.instantiate(r.binary, r.importObject);
   * r.importObject.__setInstance?.(instance);
   * ```
   *
   * `__setInstance(instance)` is what establishes the data-struct authority the
   * boundary needs to decode a returned object. (#6438) The legacy
   * `__setExports(instance.exports)` wiring does not: after it, passing the raw
   * exports record to `wrapExports` makes any struct-returning export throw
   * rather than answer `{}`. Pass the instance to both.
   *
   * Standalone / `wasi` mode is the zero-import portable default and needs no
   * import object; for those targets this is an empty object. Computed lazily —
   * accessing it builds the runtime once and caches the result.
   *
   * Always present on results from the public `compile*` entry points; the
   * low-level `compile*Source` helpers in compiler.ts do not attach it.
   */
  readonly importObject?: WebAssembly.Imports;
  /** Separate npm provider artifacts, when package linking was selected. */
  linkedModules?: LinkedModuleArtifact[];
  /** Authoritative metadata embedded in a statically merged package bundle. */
  bundleManifest?: import("./bundle-manifest.js").BundleManifestV1;
  /** SHA-256 identity of the finalized merged bytes, including the bundle manifest. */
  bundleCacheKey?: string;
  /** Explicit package-linking decision and cache telemetry. */
  linkPlan?: PackageLinkPlan;
  /**
   * #2089 — silent-fallback telemetry counters captured during codegen
   * (per class → per site → count). Only populated when the
   * `trackSilentFallbacks` option is set (the gate
   * `scripts/check-codegen-fallbacks.ts` sets it); `undefined` otherwise so
   * normal compiles pay nothing.
   */
  fallbackCounts?: import("./codegen/fallback-telemetry.js").FallbackCounts;
  /**
   * #1923 — IR post-claim demotions. When the IR selector *claims* a function
   * but it then fails during build/verify/lower/backend-legality, it demotes to
   * the legacy path through the warning channel (`codegen/index.ts`) and is
   * counted by no selector-level metric (`IrFallbackReason` covers only
   * selector-level rejections). Always collected on the WasmGC path (cheap,
   * mirrors `fallbackCounts`); empty/absent for the linear backend (no IR path).
   * Each entry carries the `IrIntegrationError.kind` (build/verify/lower/
   * backend-legality) and the function/message so the ratchet gate
   * `scripts/check-ir-fallbacks.ts` can bucket by kind + normalized message
   * class.
   */
  irPostClaimErrors?: { kind: string; func: string; message: string }[];
  /**
   * (#3000) Names of functions/class-members whose slots were actually patched
   * with an IR-lowered body (the integration pass's `report.compiled`). A mere
   * selector claim does NOT imply emission — a claimed class member whose class
   * has no `IrClassShape` is skipped in Phase B and stays byte-inert on legacy.
   * This is the durable genuine-emission (non-vacuity) signal: a member is truly
   * IR-emitted iff it appears here. Always collected on the WasmGC path.
   */
  irCompiledFuncs?: readonly string[];
  /**
   * (#2138) IR-first compile-once inversion telemetry. Present when IR-first
   * was active for this compile (the DEFAULT as of #3143; disable with the
   * `JS2WASM_IR_FIRST=0` escape hatch): lists the top-level functions whose
   * legacy body emission was skipped because the IR path owned the slot
   * (compiled once instead of twice). `undefined` when IR-first is off —
   * that pipeline is byte-identical to the pre-#2138 behavior and pays zero
   * cost for this field.
   */
  irFirstSkipped?: readonly string[];
  /**
   * #3519 — typed terminal outcome for every attempted source IR unit.
   * Present only when `trackIrOutcomes` is enabled, including on failed
   * results once codegen has begun.
   */
  irOutcomes?: readonly IrObservedOutcome[];
  /** Physical direct-AST body entries and exhaustive source-unit disposition census. */
  irBodyRouteAudit?: import("./codegen/legacy-body-audit.js").IrBodyRouteAudit;
}

/** A single compile diagnostic (error or warning) with its source position. */
export interface CompileError {
  /** Human-readable diagnostic message. */
  message: string;
  /** 1-based line number in the source. */
  line: number;
  /** 1-based column number in the source. */
  column: number;
  /** Whether the diagnostic is fatal (`"error"`) or advisory (`"warning"`). */
  severity: "error" | "warning";
  /** TS diagnostic code (number), or a compiler-owned string code: `"invalid-module"` /
   *  `"validation-skipped"` (see {@link CompileOptions.validate}), `"host-import-leak"` / `"missing-node-module"` (the
   *  module imports something, or a part of Node, that only a JavaScript embedder can provide). */
  code?: number | string;
  /**
   * Source file the diagnostic originated in (#1929). Populated from
   * `diag.file.fileName` for TypeScript diagnostics; absent for diagnostics
   * with no associated file (global/options errors). Essential for the
   * multi-file / files APIs where `line`/`column` alone can't say *which*
   * file. Additive — existing single-file callers can ignore it.
   */
  file?: string;
}

/** Restricts DOM access of compiled code to a subtree (safe-mode containment). */
export interface DomContainmentOptions {
  /** Root element or shadow root that scopes all DOM access. */
  domRoot: Element | ShadowRoot;
}

/**
 * Policy controlling which host imports a module is allowed to use
 * (see {@link checkPolicy}).
 */
export interface ImportPolicy {
  /** Set of import names that are disallowed. */
  blocked: Set<string>;
}

export {
  collectPropertyReadProfile,
  type PropertyReadProfile,
} from "./backend/wasmgc/program/property-read-profile.js";

import type { PreparedProfileOptions } from "./compiler/ir-program-presentation.js";
export type { TruthinessProfile, TruthinessProfiling } from "./backend/wasmgc/program/truthiness-profile.js";
export type { CallTargetProfile } from "./backend/wasmgc/program/call-target-profile.js";
export type { ColdRegionProfile } from "./backend/wasmgc/program/outline-cold-regions.js";
export type { FieldOrderProfile } from "./backend/wasmgc/program/profiled-field-order.js";
export type { WasmBranchProfile } from "./emit/branch-hints.js";

/**
 * Options controlling a compile: target backend, string representation, optimization, diagnostics, host/platform
 * surface, and output artifacts. Every field is optional; the default is a standalone WasmGC module.
 */
export interface CompileOptions extends PreparedProfileOptions {
  /** (#8920) Makes an IR program a WASI command, as `target: "wasi"` does. The ordinary pipeline refuses it. */
  environment?: "wasi";
  /**
   * (#9529) The host of an IR command answers the calls of `navigator.gpu`, as a native program does that was built with
   * wgpu-native. Without it `navigator.gpu` is something the program asks for and the host does not have.
   */
  webgpu?: boolean;
  /** Emit WAT debug output (default: true) */
  emitWat?: boolean;
  /**
   * Validate the emitted binary by default (#4420, #6776). Invalid modules
   * return `success: false`, an `invalid-module` error with the engine's
   * diagnostic and the binary for inspection. Hosts without WebAssembly
   * return a `validation-skipped` warning and preserve compilation success.
   *
   * Set `validate: false` to skip the extra decode when benchmarking,
   * validating separately or inspecting intentionally invalid binaries.
   */
  validate?: boolean;
  /**
   * Debug-only: when set, WAT emission only formats functions whose Wasm
   * name is in this set (plus types/imports/globals for context), skipping
   * the rest. Full-module `emitWat` can throw "Invalid string length" on
   * very large graphs (multi-thousand-function compileProject outputs);
   * this lets a caller recover just the function(s) it actually needs to
   * inspect (e.g. the one named in a WebAssembly.Module() validation
   * error) without paying for or risking the full-module string build.
   */
  emitWatOnlyFunctions?: string[];
  /** Module name (for debugging) */
  moduleName?: string;
  /** Generate source map (default: false) */
  sourceMap?: boolean;
  /** Set `false` to leave out {@link CompileResult.performanceReport}. */
  performanceReport?: boolean;
  /** Preserve the Wasm name section through optimization for profiling. */
  preserveDebugNames?: boolean;
  /** Source map URL to embed in the wasm binary (default: "module.wasm.map") */
  sourceMapUrl?: string;
  /** Compilation target: "standalone" (default since #8089; pure WasmGC, no JS
   *  host and no WASI runtime — #1470), "wasi" (WASI-compatible GC) or "linear"
   *  (linear memory). Standalone implies `nativeStrings: true` and refuses any
   *  JS-host string imports. "gc" (the JS host mode) left main with #8057 and is
   *  a compile error naming branch `js-host-mode` (#8110). */
  target?: "gc" | "linear" | "wasi" | "standalone";
  /**
   * (#9824) Compile for linear memory as well: {@link CompileResult.linear}. The two share all work up to the target's
   * own steps where the program is the same for both, which it is not if it exports functions to JavaScript. Only on the
   * IR path, with target "standalone".
   */
  besideLinear?: boolean;
  /**
   * (#8980) Which compiler to use. `false` is the legacy one, anything else the IR path (#9177). What a program needs and
   * the IR path lacks, such as WIT or the page's `document`, is an error that names it. With `true` only an
   * option is: the program compiles without what it lacks, with a warning, and that code throws an Error with the
   * reason when it is reached. See docs/cli.md for what the IR path does not do yet.
   */
  ir?: boolean;
  /**
   * (#9314) On the IR path with target `standalone`: copy each string that JavaScript passes or gets in one call, through
   * the engine's `wasm:js-string` functions (default: false). It pays for long strings. The module then runs only in an
   * engine that has them, instantiated with `{ builtins: ["js-string"] }` as the third argument; `instantiateWasm` passes
   * it. With `ir: false` the option does nothing.
   */
  jsStringBuiltins?: boolean;
  /**
   * Import the canonical realm-global object for a linked standalone runtime.
   *
   * Standalone modules normally allocate a private native `globalThis`
   * singleton. Embedders that instantiate several independently compiled
   * modules in one realm can instead provide a zero-argument getter returning
   * the shared object. The provider namespace must also be listed in `link` so
   * the import is treated as an intentional Wasm-to-Wasm edge.
   *
   * An optional `call` import provides `(callable, receiver, args) -> result`
   * for values owned by that realm. Module-local closure shapes still use the
   * normal direct dispatcher; only its terminal miss crosses this bridge.
   * An optional `exceptionTag` names the provider's `(externref)` exception
   * tag export. Consumers import that same tag so exceptions thrown by linked
   * realm callables match their native try/catch and Promise rejection handlers.
   * Omitting it preserves the existing module-local exception tag.
   * Optional paired `owns` and `get` imports delegate property reads to the
   * proven owner before inspecting consumer-local property tables. The owner
   * must distinguish its own objects from references it merely roots for
   * another graph. Getter exceptions use the shared exceptionTag when set.
   *
   * This option is valid only with `target: "standalone"`. It is deliberately
   * explicit and has no default, preserving host-free standalone output for
   * all existing callers.
   */
  standaloneGlobalThisImport?: {
    module: string;
    name: string;
    call?: string;
    exceptionTag?: string;
    /** Ownership predicate (externref) -> i32, paired with get below. */
    owns?: string;
    /** Owner's Get(object, key, receiver) -> externref, preserving reference identity. */
    get?: string;
  };
  /** Experimental Context-owned Script var storage. Requires standalone,
   * scriptGoal and an ownership-aware shared realm provider/exception tag.
   * Typed private slots are refused
   * until cross-Script mutation is incorporated into their planning. */
  standaloneScriptVarBindings?: boolean;
  /** Opt-in allocation provenance predicate (externref) -> i32. Adds one hidden
   * owner-token field to GC structs; all linked graph artifacts must opt in. */
  standaloneAllocationOwnerExport?: string;
  /** Optional native-host notification `() -> void` after each Wasm-owned
   * microtask enqueue. The host can combine notifications from multiple
   * graphs with its native queue and call `__drain_one_microtask` in order.
   * Requires standalone and an explicitly linked import namespace.
   */
  standaloneMicrotaskNotifyImport?: { module: string; name: string };
  /**
   * Dynamic direct-eval lowering. `"legacy"` is the default and the only lowering
   * on main; `"reified-host"` (caller locals promoted to cells handed to a JS-host
   * evaluator) is a compile error since the JS host mode left main (#8057).
   */
  directEval?: "legacy" | "reified-host";
  /** Standalone only (#6676). `false`: no `js2wasm:runtime-eval` provider will be linked, so a
   *  non-constant `Function(src)` throws EvalError in-module instead of importing the interpreter. */
  runtimeEvalProvider?: boolean;
  /**
   * (#743) Declaration source text for the entry module's shipped sibling
   * `.d.ts` (e.g. acorn's `dist/acorn.d.ts` when compiling `dist/acorn.mjs`).
   * Only consulted while `JS2WASM_DTS_ENTRYPOINT_SEEDS` is enabled (**ON by
   * default since 2026-08-08**; `=0` disables): exported functions
   * with implicit-`any` parameters take their declared `string`/`number`
   * parameter types as inference SEEDS (claims joined against internal
   * call-site evidence, guarded at the export boundary — see
   * `src/checker/dts-entrypoint-seeds.ts`). When unset, an on-disk sibling of
   * `fileName` is probed instead. Flag off → byte-identical output.
   */
  entryDeclarations?: string;
  /**
   * (#4035) Host-bridge export policy — whether the module exposes the
   * inspection/interop surface a **JavaScript** host uses to reach inside
   * WasmGC values: `__vec_*`, `__sget_*`/`__sset_*`, `__call_fn*`,
   * `__is_*`, `__struct_field_names`, `__exn_render_*`, `__stdout_*`, and
   * the `js2_*_host_bridge` marker table/global.
   *
   * These are two different things wearing one name:
   *
   * - **js-host mode — a calling convention, not debug info.**
   *   `src/runtime.ts` materializes arrays through `__vec_len`/`__vec_get`,
   *   serves `.push` via `__vec_push`, and reads compiled-struct fields via
   *   `__sget_<key>` (a plain `result[field]` on a WasmGC struct yields
   *   `undefined`). Removing them breaks interop, so the default stays on.
   * - **standalone/WASI — inspection.** The target is a JS-free host; a
   *   deployed module needs its own exports plus `_start`. The real
   *   consumers are harness-side: `__exn_render_*` (#2962) so test262 can
   *   render a natively-thrown GC payload, `__stdout_*` (#3469) for the
   *   host-free completion marker. Every production binary was paying for
   *   them — and because exports are GC roots, `-O3` could strip none of it.
   *
   * `"auto"` (default) therefore resolves per target: `"always"` for js-host,
   * `"off"` for standalone/WASI. For standalone it also adds what
   * `wrapExports` needs to copy strings, arrays and objects through the
   * exports whose signatures use them (#8932); `"off"` leaves that out.
   * A JS-side caller that DOES inspect a standalone module (the test262
   * runner, any tooling) must ask for `"always"` explicitly. Every consumer already guards each access with a
   * `typeof exports.__x === "function"` check, so absence is safe.
   */
  hostBridge?: "auto" | "always" | "off";
  /**
   * Semantic implementation policy, independent of the execution environment,
   * platform capabilities, and the JS value bridge (#4397).
   *
   * `"native-first"` — the default and, since #6979, the only accepted
   * spelling — lowers with the Wasm-native semantic core even when
   * JavaScript instantiates the module; JS boundary wrappers remain enabled
   * according to `hostBridge`, and explicit platform APIs remain available.
   * The removed `"host-assisted"` / `"auto"` spellings, and `nativeStrings:
   * false` on every WasmGC target, are compile errors.
   */
  semanticProviders?: import("./target-profile.js").SemanticProviderSelection;
  /** (#6978) Families that used the JS host's provider; a compile error since the JS host mode left main (#8110). */
  hostAccelerators?: readonly import("./target-profile.js").HostAcceleratorFamily[];
  /**
   * (#86) NOT a real option — declared `never` so `compile(src, { standalone:
   * true })` is a TypeScript excess-property error. The standalone codegen
   * regime is selected via `target: "standalone"`; a `standalone` boolean was
   * silently ignored (it never reached codegen), producing vacuous standalone
   * coverage. `buildCodegenOptions` also throws at runtime for widened
   * (`Record`-typed) callers. Use `target: "standalone"`.
   */
  standalone?: never;
  /**
   * (#86) NOT a real option — see `standalone`. The WASI regime is
   * `target: "wasi"`; a `wasi` boolean was silently ignored.
   */
  wasi?: never;
  /** Enable fast mode — i32 default numbers, performance optimizations */
  fast?: boolean;
  /**
   * (#2119) Whether to infer ES-module strictness (module code is always strict,
   * ECMA-262 11.2.2) from a genuine top-level `import`/`export`. Drives the
   * unmapped `arguments` object for module functions. Defaults to `true` — the
   * product compiles real module input, so this is the spec-correct behaviour.
   *
   * The test262 harness sets this to `false` for *script* tests: its `wrapTest`
   * injects a synthetic `export function test()` entry point that makes
   * TypeScript flag *every* wrapped source as a module
   * (`externalModuleIndicator`). Inferring module-strictness from that synthetic
   * export wrongly unmaps `arguments` for sloppy (`noStrict`) tests asserting
   * mapped behaviour. The harness passes `false` for non-module-goal tests and
   * leaves it `true` (default) for genuine module tests, so the compiler sees
   * the source's *true* strictness rather than the wrapper artifact. An explicit
   * `"use strict"` prologue and class context still force strict regardless.
   *
   * (#6937) `false` is the Script-goal switch for a single-file source whose
   * top-level `export` is a synthetic entry point: function code is sloppy and
   * top-level `this` is the global object. On the standalone and WASI targets,
   * top-level `var`/function declarations are also published as global-object
   * properties; the JS-host (gc) target does not publish them onto the host
   * global object yet (known limitation). Use it for benchmark drivers and
   * test wrappers; never for real module input.
   */
  inferModuleStrictArguments?: boolean;
  /**
   * (#6491 round 3) The compilation unit is explicitly **Script** goal.
   *
   * The positive counterpart of `inferModuleStrictArguments`, and it has to be
   * its own flag rather than its negation: `inferModuleStrictArguments === false`
   * is ALSO what every ordinary product compile leaves behind (the option is
   * simply absent), and a product `.ts` file legitimately contains `export` and
   * `import`. So "not module goal" cannot be read as "Script goal" — doing that
   * would reject valid code with a SyntaxError.
   *
   * Only a caller that KNOWS the goal may set it. Today that is exactly the
   * test262 runner, which reads it off the test's own `flags: [module]`
   * metadata. It gates the three Script-goal rules — `import`/`export`
   * declarations (§16.1.1) and `import.meta` (§13.3.12.1) are ModuleItems and
   * are SyntaxErrors in a Script — and nothing else.
   */
  scriptGoal?: boolean;
  /**
   * (#6474) Let the MULTI-FILE codegen path derive the entry's source goal from
   * the entry file itself instead of forcing the module goal.
   *
   * `generateMultiModule` sets `ctx.sourceIsModule = true` unconditionally
   * ("multi-file compilation is linked through import/export module records").
   * For an ordinary package graph that is right. For the linked test262 harness
   * lane it is not: the entry is a test262 **script**, and the module goal
   * changes observable semantics — a top-level `var` becomes module-scoped
   * instead of a global-object property (so a closure created before the
   * declaration sees `undefined`, and a `with`-introduced `var` never reaches
   * the global), top-level `this` becomes `undefined`, and an undeclared
   * assignment stops creating a global.
   *
   * When `true`, `ctx.sourceIsModule` follows the entry file's own
   * `externalModuleIndicator` — a genuine `import`/`export` in the entry still
   * yields the module goal. Sibling files are unaffected; they keep their own
   * per-file binding scoping.
   *
   * Opt-in and OFF by default, so every other `compileMulti` / `compileProject`
   * caller is byte-identical. Today the only caller that sets it is
   * `compileHarnessLinkedBody`.
   */
  entryScriptGoal?: boolean;
  /** WasmGC-native strings (array i16), the only string representation on the
   *  WasmGC backend: `false` is a compile error there (#6979, #8057) and a no-op
   *  on the linear backend. */
  nativeStrings?: boolean;
  /**
   * (#2141 S1) Honest generic `any` boxing — Stage-B regime flag of the tag-5
   * ABI retirement. When true, boxing an externref-carried dynamic value into
   * `$AnyValue` runtime-classifies it to its true `JsTag` (undefined/number/
   * boolean/string/object) instead of the historical blanket tag-5 "string"
   * (#1888 box-the-externref ABI). Default false (legacy, byte-identical).
   * Standalone/wasi only — host (gc) mode dynamic values stay host-owned.
   * Do not enable in production until slice S4 of #2141 flips the default.
   */
  honestAnyBoxing?: boolean;
  /**
   * (#745) Known-union `$AnyValue` representation — heterogeneous primitive
   * unions (`number | string`, …) resolve to the universal `$AnyValue` tagged
   * carrier instead of externref, so narrowed reads become tag-checked
   * `struct.get`s with no box/unbox helper round-trip. **Default ON** on every
   * WasmGC target, all of which run native strings since #8057 (the #745 S4.5
   * lane default was ON for every native-string lane). Setting this option
   * explicitly overrides the default; the env kill-switch
   * `JS2WASM_UNION_ANYREP=0` forces the legacy externref regime for A/B control.
   */
  unionAnyRep?: boolean;
  /**
   * (#684) Usage-based `any`-local type inference. When on (default), a
   * function-local `any`/`unknown` identifier binding whose every use is
   * ToNumber-invariant (strictly-numeric operators) is lowered to an unboxed
   * `f64` slot instead of the boxed carrier, eliminating the per-read
   * `__box_number`/`__unbox_number` round-trip. Set false to force the legacy
   * boxed representation. See `src/checker/usage-inference.ts`.
   */
  useUsageInfer?: boolean;
  /**
   * (#4218) Which backend answers `ctx.oracle` type queries. `"checker"`
   * (default) is the TS5 `ts.TypeChecker`; `"inhouse"` is the checker-free
   * binder + annotation-propagation backend; `"differential"` answers from the
   * checker while recording where the in-house backend disagrees. Unset falls
   * back to the `JS2WASM_ORACLE_BACKEND` env var, then `"checker"`.
   */
  oracleBackend?: import("./checker/oracle-backend.js").OracleBackend;
  /**
   * (#2141 S2/S3, #2626) Tag-5 boxed-VALUE equality classifier — the
   * three-way true-class dispatch inside the both-tags-5 arm of
   * `__any_eq`/`__any_strict_eq`: Number×Number → `f64.eq` (#2040),
   * String×String → content eq (landed #1888), Object×Object → `ref.eq`
   * identity (#2585), else legacy `0`. Default TRUE since the #2040 A1 flip
   * (2026-07-16): the #3032 lazy-generator waves (W3/#3302/W4) removed the
   * eager-buffer vacuity that previously made the classifier's honest
   * answers unmask latent dstr failures (the −162 merge_group eject). The
   * emit site remains standalone/wasi-gated — host mode is unaffected. Set
   * `JS2WASM_TAG5_CLASSIFIER=0` (or pass `false` here) to force the legacy
   * always-`0` non-string tag-5 arm, which is also fake-NaN self-unequal —
   * the comparator vacuity described in #2141 S2.
   */
  tag5ValueEqClassifier?: boolean;
  /**
   * (#4173) Fast tag-pair dispatch in the standalone dynamic-eq helpers.
   * When true, `__extern_strict_eq`'s identity-miss path classifies both
   * operands by ref.test (number/i31, string, boolean, bigint, `$AnyValue`)
   * and answers directly — `f64.eq` / `__str_equals` / normalized bool eq /
   * `i64.eq`, or fast-false for identity-only pairs — instead of allocating
   * two `$AnyValue` boxes via `__any_from_extern` and calling
   * `__any_strict_eq`. `$AnyValue`-carrying operands keep the full legacy
   * path (cross-representation identity, #2175). Also dedupes the second
   * `any.convert_extern` in `__is_truthy`. Standalone/WASI only; host lane
   * byte-identical. Default TRUE (A/B-validated, #4173 Results). Set
   * `JS2WASM_FAST_STRICT_EQ=0` (or pass `false`) to force the legacy bodies.
   */
  fastStrictEq?: boolean;
  /**
   * (#2106 S1) Standalone `$undefined` tag-1 singleton regime. When true (and
   * targeting standalone/nativeStrings), `undefined` is represented by the
   * S1.0 immutable tag-1 `$AnyValue` global (extern-wrapped at the externref
   * plane), DISTINCT from `null` (`ref.null.extern`): `null !== undefined`,
   * `typeof null === "object"`, ToNumber(null)=0 vs ToNumber(undefined)=NaN.
   * All undefined producers (emitUndefined, `__extern_get`/`__extern_get_idx`
   * miss, literal stores, boxToAny) and undefined-specific consumers
   * (`__extern_is_undefined`, typeof cluster, strict-eq) flip in lockstep
   * under this flag; nullish-intent consumers widen to `is_null ∨
   * is-singleton`. Default TRUE (#2106 default-flip): the singleton is the
   * standalone/nativeStrings `undefined` representation. Host (gc) mode is
   * unaffected — it has a real host `undefined` via `__get_undefined`, and
   * `undefinedSingletonActive` also gates on standalone||nativeStrings. Set
   * `JS2WASM_UNDEF_SINGLETON=0` to force the legacy (undefined ≡ null ≡
   * ref.null.extern, byte-identical) regime for A/B control / rollback.
   */
  undefinedSingleton?: boolean;
  /** #1588 PR-B: dual i8/i16 string storage. When true, string allocation
   *  sites the encoding analysis proves `ascii`/`utf8-guaranteed` are stored
   *  as i8-backed `Utf8String`; all others stay i16. Default false →
   *  byte-identical output. Implies `nativeStrings` on the WasmGC backend. */
  utf8Storage?: boolean;
  /** (#8853) Leave the source text of functions out of the module: `Function.prototype.toString` and a function's
   *  conversion to a string then answer `function () { [native code] }` for every function (§20.2.3.5 allows it).
   *  Default false: a module keeps the texts wherever it holds code that can read one. Prepared programs only. */
  omitFunctionSource?: boolean;
  /** (#9190) `object[key]` finds only what the program stored: with a key that the source does not spell, never
   *  `__proto__`, `constructor`, `prototype` or a member of a built-in, but `undefined`. A store under such a key makes
   *  an ordinary property, `"__proto__"` included. So data cannot reach what all code of the program shares. A program
   *  that picks a built-in by name (`Math[name]`, `list[method]()`) stops working. IR path only. Default false. */
  guardKeys?: boolean;
  /** (#9262) Freeze the built-ins before the program's own code runs: no code can change what all code shares, such as
   *  `Array.prototype`, `Object.prototype`, `Math` or `Promise`. A write fails as on any frozen object, but an object may
   *  still have its own `toString`. A program that extends a built-in (a polyfill) stops working. New globals can be
   *  added. IR path only. Default false. */
  freezeBuiltIns?: boolean;
  /** Test-only: emit `__test_str_from_externref` and `__test_str_to_externref`
   *  exports so test code can pass JS strings to/from native-string params (#1187).
   *  Has no effect unless `nativeStrings` is also true. Production builds should
   *  leave this unset — when off, the helpers are absent from the module entirely. */
  testRuntime?: boolean;
  /** Enable SIMD-accelerated string/array helpers (requires engine SIMD support) */
  simd?: boolean;
  /** Enable safe mode — reject unsafe TypeScript patterns at compile time */
  safe?: boolean;
  /** Globals allowed in safe mode (e.g. ["document"]) */
  allowedGlobals?: string[];
  /** Extern class members allowed in safe mode (e.g. { Element: ["textContent"] }) */
  allowedExternMembers?: Record<string, string[]>;
  /** Allow JavaScript source files as input (auto-detected for .js fileName) */
  allowJs?: boolean;
  /**
   * Treat every JavaScript root in a multi-file compile as syntax-test input:
   * retain all-root diagnostics and stop on TypeScript grammar errors. By
   * default, `allowJs` keeps its package-oriented diagnostic leniency. Opt-in
   * so ordinary JavaScript product compiles stay unchanged.
   */
  strictJsSyntax?: boolean;
  /**
   * Run the compiler's ECMAScript early-error pass even when `allowJs` is set.
   * Intended for callers that own the complete JavaScript input graph; package
   * dependency compiles retain the historical early-error skip by default.
   */
  enforceJsEarlyErrors?: boolean;
  /** Virtual file name for the source (controls language: use ".js" for JS input) */
  fileName?: string;
  /** Module resolution options for npm packages */
  resolve?: {
    /** Directories to search for modules (default: ["node_modules"]) */
    modules?: string[];
    /** File extensions to try during resolution (default: [".ts", ".tsx", ".d.ts"]) */
    extensions?: string[];
    /**
     * Opt in to consumer-driven expansion of declaration-free barrel modules.
     *
     * When a module contains only imports and re-exports, named consumers only
     * pull the re-export providers for the names they request. Namespace
     * imports are narrowed only when every use is a static property read;
     * dynamic namespace uses and side-effect imports retain the complete
     * graph. This is intended for
     * source trees generated for bundlers (for example TypeScript's
     * `_namespaces/ts.ts`) where unused import/re-export targets and unreachable
     * declaration bodies are declared side-effect-free by the caller. Default
     * false preserves exact ESM module evaluation semantics and the historical
     * graph.
     */
    consumerDrivenBarrels?: boolean;
  };
  /** Packages to keep as host imports (not resolved/bundled) */
  externals?: string[];
  // NOTE: there is no `treeshake` compile option. The standalone `treeshake()`
  // helper (exported below) is used directly by callers/tests; no compile path
  // ever read a `CompileOptions.treeshake` flag, so the dead option was removed
  // (#1931) rather than left as documented-but-inert API surface.
  /** ABI for exported functions: "default" (normal) or "c" (C-compatible calling conventions).
   *  C ABI is only supported with target: "linear". Strings/arrays become (ptr, len) pairs. */
  abi?: "default" | "c";
  /** Enable hardened mode: reject eval, Function constructor, with, __proto__ at compile time */
  hardened?: boolean;
  /** Skip semantic diagnostics for faster compilation (checker still available for type queries) */
  skipSemanticDiagnostics?: boolean;
  /**
   * #4452 — how `compileFiles` picks the TypeScript `compilerOptions` it
   * type-checks the project under. Unset (default) searches upward from the
   * entry file for the nearest `tsconfig.json` and uses its options, so
   * js2wasm agrees with `tsc` about the project it is compiling; a string
   * names a specific config file; `false` forces the legacy hardcoded option
   * set. Only the on-disk `compileFiles` path reads this — the in-memory
   * `compileMulti`/`compile` paths have no project on disk.
   */
  tsconfig?: string | false;
  /** Generate a WIT (WebAssembly Interface Types) file from exported functions.
   *  When set, the result will include a `wit` field with the WIT interface definition.
   *  Value can be true (derive package name from fileName/moduleName) or an object with
   *  packageName/worldName options. */
  wit?: boolean | { packageName?: string; worldName?: string };
  /** Run Binaryen wasm-opt post-processing on the output binary (default: false).
   *  Needs a `wasm-opt`: the native one npm installs with js2, one on PATH, or the 'binaryen' npm package.
   *  Set to true for -O3 defaults, or pass a number (1-4) for a specific level. */
  optimize?: boolean | 1 | 2 | 3 | 4;
  /**
   * (#9027) What to prefer where speed costs size (default: a balance). `"fast"` copies more small functions into their
   * callers. `"compact"` runs `wasm-opt -Oz` in place of the `optimize` level, without loops that run four iterations at
   * once. Both turn `optimize` on, unless that is `false`. (#9354) `"quick-build"` runs no optimizer. None changes a result.
   */
  prefer?: BuildPreference;
  /**
   * (#9862) How the program gets js2's own libraries, such as `console` and `URL` (default: `"whole-program"`, compiled
   * and optimized with it). `"static"` puts a library that was compiled before into the module, which builds faster and
   * gives a larger, slower program. `"dynamic"` leaves it beside the program, as {@link CompileResult.libraryModule}: one
   * file for all programs. A program that needs no such library, or more than one has, is compiled whole.
   */
  libraryLink?: LibraryLink;
  /**
   * (#8495) How wide the vectors are in which independent iterations of a loop run side by side (default: 128 bits, as
   * Wasm has them, where the target is linear memory). `"open"` leaves the loops as they are for a compiler behind this
   * one, whose vectors may be wider; `js2 --native` chooses it. Neither changes a result.
   */
  laneWidth?: LaneWidth;
  /**
   * (#9566) On the IR path with target `linear`: let several threads run the iterations of long loops that are independent
   * (default: false). They help once the host has lent them, with `startHelpers` from `@loopdive/js2/threads`; without
   * them the program runs alone. The module then has a shared memory, which its engine has to support. No result changes.
   */
  threads?: boolean;
  /**
   * Experimental: route a narrow set of functions through the middle-end IR
   * (see `src/ir/`). Defaults to **on** since #1131 (the driver passes
   * `experimentalIR !== false`); pass `false` to force the legacy
   * direct-emission path (bit-by-bit divergence tests or emergency revert).
   */
  experimentalIR?: boolean;
  /**
   * #3519 — collect the typed per-unit IR terminal ledger. This does not
   * change hybrid routing or enable IR-only compilation.
   */
  trackIrOutcomes?: boolean;
  /**
   * (#2973) Opt this compile out of the `JS2WASM_IR_FIRST` compile-once
   * inversion, regardless of the ambient env flag. Semantics-critical
   * in-process sub-compiles — the `eval` / `new Function` host shims — MUST
   * set this: they are a proven fast path, not an IR-first *measurement*
   * target, and an IR-first post-claim hard error there is swallowed by the
   * shim's fallback `catch` arms and silently degraded to `undefined` (a wrong
   * answer, not a fail-loud error). Only the fail-loud skip-body inversion is
   * disabled; the ordinary IR overlay (`experimentalIR`) is untouched.
   * Default: false.
   */
  disableIrFirst?: boolean;
  /** Compile-time constant definitions. Substitutes identifiers/dotted paths with literal values
   *  before TypeScript parsing. Example: `{ "process.env.NODE_ENV": '"production"' }`.
   *  Values must be valid JS expression literals (strings need inner quotes).
   *  Also supports shorthand: `"production"` mode sets process.env.NODE_ENV and typeof guards. */
  define?: Record<string, string>;
  /** (#1491) Allowed `node:fs` (`readFileSync`, `writeFileSync`) as JS host imports. `true`
   *  is a compile error since the JS host mode left main (#8110); WASI builds reach the
   *  file system through `--target wasi`. */
  allowFs?: boolean;
  /**
   * (#4238 slice 1) INTERNAL provider-build option. When true, a `declare
   * function` extern's parameter and return types are resolved through the
   * native-type annotations (`type i32 = number`, `nativeTypeFromTypeNode`)
   * BEFORE falling back to the default `mapTsTypeToWasm` mapping — so
   * `declare function qjs_eval(ctx: i32, src: i32, len: i32): i32` emits a real
   * `(i32,i32,i32) -> i32` import that binds DIRECTLY to a peer wasm module's
   * export with no JS wrapper closure in between.
   *
   * Default off, and deliberately not a CLI flag: user externs must keep the
   * historical f64 mapping (`number` → f64) or every existing host binding
   * would change signature. Only `QUICKJS_ADAPTER_COMPILE_OPTIONS` in
   * `scripts/quickjs-eval-provider.mjs` sets it.
   */
  externNativeTypes?: boolean;
  /**
   * (#4238 slice 1) INTERNAL provider-build option. Import module for
   * `declare function` externs, instead of the default `"env"` JS-host module.
   * Used by the QuickJS eval adapter so its `qjs_*` externs are declared in the
   * `js2wasm:qjs` namespace (a wasm-to-wasm provider namespace, satisfied by
   * `libquickjs.wasm`'s exports — not a JS host surface). Default `undefined`
   * → `"env"`, byte-identical.
   */
  externImportModule?: string;
  /**
   * (#4238 slice 1) INTERNAL provider-build option. Import the module's linear
   * memory from `{ module }.memory` instead of defining one, mirroring the
   * proven `--link node:fs` topology (`src/codegen/wasi.ts`): the PEER module
   * owns and exports the memory, this module imports it at memory index 0, so
   * the `wasm:memory` accessors (`store8`/`load8`/`store32`/`load32`) address
   * the peer's heap directly. A memory import does not perturb the function
   * index space. Default `undefined` → unchanged.
   */
  importMemory?: { module: string; min?: number };
  /**
   * (#2796) Run top-level code from an exported `__module_init` instead of the
   * Wasm `start` section, so the host calls it after instantiation, once the
   * instance is wired (`setInstance`; the differential-test harness,
   * `scripts/diff-test.ts`, needs this for its host lane). Default `false`:
   * top-level code runs in the `start` section.
   *
   * The host's contract (#8016): call `__module_init` once, then the exports.
   * A standalone module of the Prepared whole-program path keeps it itself: an
   * export called before `__module_init` has finished traps; a second
   * `__module_init` returns without running top-level code again; after one
   * that threw or trapped, every exported function of the program and every
   * further `__module_init` trap. Exported variables stay readable, the
   * runtime's own exports (`__stdout_*`) callable. The Linear backend and the
   * legacy path do not enforce it: a second call runs top-level code again.
   */
  deferTopLevelInit?: boolean;
  /**
   * (#7453) Harness opt-in, like `hostBridge: "always"`; always on with
   * `ir: true` (#9181). Also export `__exn_render_kind(payload, slot) -> i32`:
   * a text of the thrown payload (its slots: `thrown-value-abi.ts`), written to
   * the buffer `__exn_render_char` reads, or -1 when that slot has no string
   * answer. The test262 runner's runtime-negative verdict reads it. Default
   * false → byte-identical output.
   */
  exceptionKindExport?: boolean;
  /**
   * #2783 — general `--link <namespace>` dynamic-linking axis (the ONLY
   * link-vs-inline control; the old `linkNodeShims` boolean was removed). Each
   * listed namespace is left as a **link-time import** (satisfied at
   * instantiation by a preloaded provider module, e.g.
   * `wasmtime --preload node:fs=node-fs.wasm`) instead of being inline-lowered to
   * a self-contained module. "Leave-as-import" is the universal capability (any
   * external namespace can be a wasm import); "inline-lower" is the special
   * capability the compiler only has for a known few (`node:fs` fd IO). So for an
   * arbitrary namespace `link: ["acme:telemetry"]` simply permits its imports
   * past the strict `--no-host-imports` / WASI gate; for `node:fs` it
   * additionally selects the import-and-link std-IO path (the user module imports
   * `readSync`/`writeSync` + its linear memory from `node:fs` and carries no
   * `wasi_snapshot_preview1` import for stream IO; console.log /
   * process.std*.write lower to `writeSync(1|2, …)`, stdin is `readSync(0, …)`).
   * The compiler-owned `js2wasm:runtime` namespace leaves native-string
   * number-format helpers as imports, satisfied by
   * `scripts/build-runtime-provider.mjs`.
   *
   * Target-neutral: any target may retain a declared provider namespace as an
   * explicit link-time import. The special `node:fs` std-IO rewrite remains
   * WASI-only. Default empty — every namespace stays on its existing
   * standalone / inline-lowered path. CLI: `--link <ns>` (repeatable).
   */
  link?: string[];
  /**
   * Compile bare npm package edges as cached core-Wasm providers when using
   * {@link compileProject}. `true` automatically attempts independent provider
   * modules while retaining the compatibility fallback to a monolithic source
   * compile. `"separate"` also instantiates providers independently, but treats
   * a linked consumer compiler failure as authoritative instead of recompiling
   * cached provider sources. `"merge"` asks Binaryen to statically combine safe
   * direct-function providers and embeds `js2wasm.bundle.v1`. `false` retains
   * monolithic source compilation. Unsupported package boundaries report their
   * explicit fallback through {@link CompileResult.linkPlan}. Defaults to
   * `true` for project compiles.
   */
  packageLinking?: boolean | "separate" | "merge";
  /** Directory for content-addressed npm provider binaries; default: `node_modules/.cache/js2wasm` (#6794). */
  packageCacheDir?: string;
  /** Internal package-link import map populated by compileProject's planner. */
  linkedPackageBindings?: ReadonlyMap<string, { module: string; field: string }>;
  /**
   * Internal provider-build switch for the shared `js2wasm:runtime` artifact
   * (#2527). Not needed for application compilation; the runtime build script
   * uses it to publish compiler-owned formatter exports.
   */
  runtimeProvider?: boolean;
  /** Internal package-linker switch for the frozen cross-module runtime type group. */
  canonicalRuntimeTypes?: boolean;
  /** Internal package-linker switch (#5226): one imported `env.__exn` tag for the whole linked graph. */
  sharedExceptionTag?: boolean;
  /**
   * Internal package-linker switch (#5247): this module's exports are called by
   * ANOTHER WASM MODULE, not the JS host, so the export-boundary throw
   * unwrapping stays off — unwrapping a provider's throw into a JS one would
   * stop the consumer's `catch $__exn` matching it, undoing #5226. Provider
   * builds only; the consumer half is host-facing and stays wrapped.
   */
  exportsConsumedByWasm?: boolean;
  /**
   * Node API emulation (#2603). Opt-in via `--emulate node`. When set, the
   * checker is given an ambient `process` declaration so Node globals js2wasm
   * lowers (process.std{in,out,err}, argv, env, exit) type-check without
   * @types/node — and the "Cannot find name 'process'" warning is suppressed.
   * When NOT set, that warning instead suggests adding `--emulate node`.
   * Type-level only; does not change emitted wasm.
   */
  emulateNode?: boolean;
  /**
   * Host environment scoping the AMBIENT global surface (#2528/#2645), now the
   * unified host axis driven by `--target {web,node,deno}` (#2736). The legacy
   * `--platform` flag is a deprecated alias onto this same field. It selects
   * which globals are in scope at type-check time and whether Node-style
   * emulation is on. The backend-lowering names (`gc`/`linear`/`wasi`/
   * `standalone`) still live on the separate `target` option, so this stays an
   * internal sub-axis even though the user-facing flag is unified.
   *
   *   - `"web"`         → DOM ambient surface (`window`, `document`, DOM types)
   *                       in scope; node-only globals are not. Byte-identical to
   *                       the historical default.
   *   - `"node"`/`"deno"` → DOM-only globals are NOT in scope (so `window.stop`
   *                       in a node/deno host is a clear type error), AND the
   *                       Node-emulation injection path turns on (#2645), so
   *                       `process` & friends type-check without @types/node.
   *                       (Real `@types/node` / Deno-lib loading is a later
   *                       #2698 slice; here `deno` routes through the same
   *                       node-emulation/no-DOM ambient surface as `node`.)
   *
   * `undefined` (unset): the DOM ambient surface is loaded and `emulateNode` is
   * driven solely by its own option / `node:`-import auto-detection. Type-level
   * only, but `"node"` on the IR path brings Node's `Buffer` and `process` (#9816).
   *
   * Precedence vs the backend `target` (e.g. `--target wasi`): the host surface
   * and the backend are independent. When this is unset, a `wasi`/`standalone`
   * target does NOT implicitly drop the DOM ambient surface — that would change
   * today's output; pass `--target node`/`deno` explicitly to scope it.
   */
  platform?: "web" | "node" | "deno";
  /**
   * Enforce dual-mode discipline (#1524): when true, codegen rejects any
   * JS-host `env` import that is not on
   * `src/codegen/host-import-allowlist.ts`. Auto-enabled under
   * `target: "wasi"` unless this option is explicitly set to `false`
   * (the `--allow-host-imports` CLI escape hatch).
   *
   * Compile errors raised by the gate name the offending import and the
   * tracking issue that owns its Wasm-native replacement.
   */
  strictNoHostImports?: boolean;
  /**
   * Linear backend (`target: "linear"`) allocator behaviour (#1856).
   *
   * The linear backend always uses a **bump/arena** allocator — each
   * allocation advances a single heap pointer and nothing is freed until
   * the Wasm instance is dropped (the "allocate-and-exit" model that suits
   * most standalone/WASI short-lived programs; see R10 in
   * `docs/architecture/compiler-design-lessons.md` and ADR-0017). There is
   * deliberately no pluggable GC abstraction.
   *
   * - `"bump"` (default): the plain allocate-and-exit arena, smallest binary.
   * - `"arena-reset"`: same allocator, plus safe between-call reclamation and
   *   the `__arena_reset()` / `__arena_used()` management exports. When every
   *   exported parameter/result and module global is primitive, the compiler
   *   inserts a host-boundary wrapper that rewinds immediately before the next
   *   call. Aggregate boundaries or heap-backed globals conservatively keep
   *   the monotonic arena so returned/escaped pointers remain live; the host
   *   may still use the explicit reset once it knows those lifetimes ended.
   * - `"analysis-stack"`: for single-source functions accepted by the optional
   *   IR path, promote fixed-size owned/non-escaping allocations into a
   *   function-scoped stack region. Direct-backend, multi-module, unsupported,
   *   and escaping allocations keep the ordinary arena fallback.
   *
   * Ignored for non-`linear` targets — the WasmGC backends delegate object
   * lifetime to the host GC and have no linear allocator.
   */
  allocator?: "bump" | "arena-reset" | "analysis-stack";
  /**
   * External C functions the emitted linear module imports (#4539).
   *
   * Linking against a C library — e.g. the pinned engine artifact of ADR-0020
   * — requires the module to declare the functions it calls. Declared before
   * any defined function so indices stay stable; omitting this leaves the
   * emitted binary byte-identical.
   *
   * `linear` target only.
   */
  linearExternImports?: readonly LinearExternCImportSpec[];
  /**
   * Import linear memory from another module instead of defining one (#4539).
   *
   * Required when linking against an artifact that EXPORTS memory: both sides
   * must address one memory and only one may own it. `linear` target only.
   */
  linearImportMemory?: {
    module: string;
    name: string;
    min: number;
    max?: number;
    /**
     * memory64 index type (#4554). The field exists so a 64-bit caller has
     * somewhere to say so; `"i64"` is currently **refused** rather than
     * accepted and ignored, which would emit 32-bit limits for a 64-bit
     * memory.
     */
    indexType?: "i32" | "i64";
  };
  /**
   * Linked-mode heap (#4540) — REQUIRED alongside {@link linearImportMemory}.
   *
   * When the memory belongs to another module, the arena must be carved from
   * that module's allocator instead of owning a fixed address range. Names the
   * `linearExternImports` entry providing `malloc(size: i32) -> ptr: i32`.
   *
   * Compilation is refused if only one of the two is given: a memory-importing
   * module with the standalone arena starts allocating at 1024, which is inside
   * the pinned engine artifact's shadow stack.
   */
  linearLinkedHeap?: {
    mallocImport: string;
    chunkBytes?: number;
  };
  /**
   * Which allocator backs the linear heap (#4557).
   *
   * `"malloc-v1"` emits a real allocator (free lists, coalescing, in-place
   * `realloc`) and exports the five entry points the QuickJS artifact imports
   * for `JS_NewRuntime2`, so the engine allocates through us instead of its own
   * dlmalloc. Defaults to `"bump"` — ADR-0017's monotonic arena, and #4540's
   * shipped fallback.
   */
  linearHeapAllocator?: "bump" | "malloc-v1";
}

import { IncrementalLanguageService, IncrementalProjectLanguageService } from "./checker/index.js";
import { compileFilesSource, compileMultiSource, compileSource, compileToObjectSource } from "./compiler.js";
import { withIrCompileRoute } from "./compiler/ir-cutover-invocation.js";
import { failResult } from "./compiler/output.js";
import { type ResolvedProject, resolveProject } from "./project-resolution.js";
import { buildCompiledImports as buildCompiledImportsRuntime } from "./runtime.js";
import { printConsoleOutput } from "./runtime/console-output.js";
import type { IrPathProgram } from "./ir-option/compile.js";
import { refusedOnDirectPath } from "./compiler/python-modules.js";
import { guardOf, usesIrPath } from "./ir-option/default-path.js";
import { compileLinkedProject } from "./package-linker.js";
import { linkLibrary } from "./runtime/library-link.js";
import { mergePackageProviders } from "./package-bundler.js";
import { instantiateLinkedProviders, instantiateLinkedConsumer } from "./linked-provider-runtime.js";

/**
 * Compile TypeScript source to Wasm GC binary.
 *
 * @example
 * ```ts
 * const result = await compile(`
 *   export function add(a: number, b: number): number {
 *     return a + b;
 *   }
 * `);
 * if (result.success) {
 *   const { instance } = await WebAssembly.instantiate(result.binary, imports);
 *   console.log(instance.exports.add(2, 3)); // 5
 * }
 * ```
 */
export async function compile(source: string, options?: CompileOptions): Promise<CompileResult> {
  const entry = options?.fileName ?? "input.ts";
  return onChosenPath({ files: { [entry]: source }, entry }, options, () => compileSource(source, options));
}

/** (#9177) The IR path, or `direct` where the caller chose it. */
async function onChosenPath(
  program: IrPathProgram,
  options: CompileOptions | undefined,
  direct: () => CompileResult | Promise<CompileResult>,
): Promise<CompileResult> {
  if (!usesIrPath(options)) return withImportObject(refusedOnDirectPath(program.files) ?? (await direct()));
  const { compileOnIrPath } = await import("./ir-option/compile.js"); // The direct path needs nothing of it.
  const result = await compileOnIrPath(program, options ?? {});
  if (result.linear) withImportObject(result.linear);
  return withImportObject(result);
}

/**
 * Attach a lazily-computed `importObject` getter (#1667) to a compile result.
 *
 * Building the host runtime via {@link buildImports} is deferred until the
 * caller actually reads `result.importObject`, so standalone / `wasi` outputs
 * (which need no host imports) pay nothing, and the result stays cheap to
 * produce. The built object is cached on first access.
 *
 * The returned object is a valid `WebAssembly.Imports`: `{ env, "wasm:js-string",
 * string_constants }`. It targets the polyfill instantiation path
 * (`WebAssembly.instantiate(binary, importObject)` with no extra options),
 * which is what the issue's example uses.
 */
function buildHostImportObject(result: CompileResult): WebAssembly.Imports {
  // Failed compile or genuinely import-free (standalone / wasi) output needs
  // no host runtime — return an empty, harmless import object.
  //
  // (#4029) `result.imports` counts FUNCTION imports only. A module with no
  // host function imports can still declare imported string-constant GLOBALS,
  // built from `result.stringPool`; linked projects additionally need their
  // provider namespaces even when the root has no host function imports.
  if (
    !result.success ||
    (result.imports.length === 0 && result.stringPool.length === 0 && (result.linkedModules?.length ?? 0) === 0)
  ) {
    const imports: WebAssembly.Imports = {};
    defineHook(imports, "__setInstance", (instance: WebAssembly.Instance) => printConsoleOutput(instance.exports));
    return imports;
  }
  const built = buildCompiledImportsRuntime(result);
  const imports = {
    env: built.env,
    "wasm:js-string": built["wasm:js-string"],
    string_constants: built.string_constants,
    string_constants16: built.string_constants16,
  } as unknown as WebAssembly.Imports;
  // (#1712) Without the exports hooks the host runtime's callback state is never wired on this convenience path.
  if (built.setExports) defineHook(imports, "__setExports", built.setExports);
  defineHook(imports, "__setInstance", (instance: WebAssembly.Instance) => {
    built.setInstance?.(instance);
    printConsoleOutput(instance.exports);
  });
  if (built.startImportCounting && built.takeImportCounts) {
    defineHook(imports, "__startImportCounting", built.startImportCounting);
    defineHook(imports, "__takeImportCounts", built.takeImportCounts);
  }
  return imports;
}

/** Non-enumerable, so that `WebAssembly.instantiate` never takes a hook for an import namespace. */
function defineHook(imports: WebAssembly.Imports, name: string, value: Function): void {
  Object.defineProperty(imports, name, { value, enumerable: false, configurable: true });
}

function withImportObject(result: CompileResult): CompileResult {
  let cached: WebAssembly.Imports | undefined;
  Object.defineProperty(result, "importObject", {
    enumerable: true,
    configurable: true,
    get() {
      // A library that a program shares only as code (#9862) keeps the program's changes to built-ins: a new one each time.
      if (cached && !result.libraryModule) return cached;
      cached = buildHostImportObject(result);
      // Package providers are real Wasm modules, not source-cache aliases.
      // Populate their namespaces before returning the object so legacy
      // `WebAssembly.instantiate(result.binary, result.importObject)` callers
      // remain valid for linked projects. `instantiateLinkedProject` below
      // creates fresh provider instances when lifecycle isolation is desired.
      if (result.linkedModules && result.linkedModules.length > 0) {
        instantiateLinkedProviders(result.linkedModules, cached);
      }
      if (result.libraryModule) linkLibrary(result.libraryModule, cached, result.imports);
      return cached;
    },
  });
  return result;
}

/** Instantiate a linked project with fresh provider and consumer instances. */
export async function instantiateLinkedProject(
  result: CompileResult,
  imports?: WebAssembly.Imports,
): Promise<{ instance: WebAssembly.Instance; providers: ReadonlyMap<string, WebAssembly.Exports> }> {
  if (!result.success)
    throw new Error(`Cannot instantiate a failed compile: ${result.errors.map((e) => e.message).join("; ")}`);
  const rootImports: WebAssembly.Imports = imports ? { ...imports } : buildHostImportObject(result);
  return instantiateLinkedConsumer(result, rootImports);
}

/**
 * Compile multiple TypeScript source files into a single Wasm GC binary.
 * Supports cross-file imports: `import { foo } from "./bar"`.
 */
export async function compileMulti(
  files: Record<string, string>,
  entryFile: string,
  options?: CompileOptions,
): Promise<CompileResult> {
  return onChosenPath({ files, entry: entryFile }, options, () => compileMultiSource(files, entryFile, options));
}

/**
 * Compile a TypeScript project from an entry file on disk.
 * Uses ts.createProgram with real filesystem access -- TypeScript resolves
 * all imports (relative and package) automatically via standard module resolution.
 * All resolved source files are compiled into a single Wasm module.
 * Only the entry file's exports become Wasm exports.
 *
 * @param entryPath - Path to the entry .ts file (absolute or relative to cwd)
 * @param options - Compile options
 *
 * @example
 * ```ts
 * // Given: src/main.ts imports from src/utils.ts
 * const result = await compileFiles("src/main.ts");
 * // TypeScript resolves src/utils.ts automatically
 * ```
 */
export async function compileFiles(entryPath: string, options?: CompileOptions): Promise<CompileResult> {
  if (usesIrPath(options)) return compileProject(entryPath, options);
  return withImportObject(await compileFilesSource(entryPath, options));
}

/** Only WAT text (debug) */
export async function compileToWat(source: string): Promise<string> {
  const result = await compileSource(source, { emitWat: true });
  return result.wat;
}

/**
 * Compile TypeScript source to a relocatable Wasm object file (.o).
 * The output contains LLVM-style linking and relocation metadata
 * suitable for use with a Wasm linker.
 */
export function compileToObject(source: string, options?: CompileOptions) {
  const guard = guardOf(options);
  if (guard) throw new Error(`compileToObject does not support the option '${guard}'`);
  return compileToObjectSource(source, options);
}

/**
 * Compile a TypeScript project from an entry file on disk.
 * Resolves npm package imports and relative imports recursively,
 * then compiles all resolved files into a single Wasm module.
 *
 * @param entryFile - Absolute or relative path to the entry .ts file
 * @param options - Compile options including resolve and externals settings
 */
export async function compileProject(entryFile: string, options?: CompileOptions): Promise<CompileResult> {
  const project = resolveProject(entryFile, options);
  if (project.failures.length > 0)
    return withImportObject(failResult(project.failures.map((failure) => ({ ...failure }))));
  return onChosenPath(project.program, project.options, () => compileProjectDirectly(project));
}

/** The direct path's project compile: packages as modules of their own where that works, else one module. */
async function compileProjectDirectly(project: ResolvedProject): Promise<CompileResult> {
  const { fileKeys, resolvedEntry, rootDir, options } = project;
  const { files, entry: entryKey, resolutions: projectResolutions } = project.program;
  const linkedAttempt = await compileLinkedProject({
    allFiles: new Map([...fileKeys].map(([filePath, key]) => [filePath, files[key]!])),
    fileKeys,
    entryKey,
    resolvedEntry,
    rootDir,
    projectResolutions,
    options: withIrCompileRoute(options, "compileProject"),
  });
  if (linkedAttempt.kind === "separate") {
    // A strict separate-module attempt can return the consumer's authoritative
    // compiler diagnostic. Keep its plan visible, but do not attach or
    // instantiate provider artifacts when there is no consumer binary.
    if (!linkedAttempt.result.success) {
      linkedAttempt.result.linkPlan = linkedAttempt.plan;
      return linkedAttempt.result;
    }
    if (options?.packageLinking === "merge") {
      const merged = mergePackageProviders(linkedAttempt.result, linkedAttempt.artifacts, {
        optimize: options.optimize,
        prefer: options.prefer,
      });
      if (merged.kind === "merged") {
        linkedAttempt.result.binary = merged.bundle.binary;
        linkedAttempt.result.wat = merged.bundle.wat;
        linkedAttempt.result.bundleManifest = merged.bundle.manifest;
        linkedAttempt.result.bundleCacheKey = merged.bundle.cacheKey;
        linkedAttempt.result.stringPool = merged.bundle.manifest.hostMetadata.stringPool;
        linkedAttempt.result.runtimeRecGroupFingerprint = undefined;
        linkedAttempt.result.linkPlan = { ...linkedAttempt.plan, mode: "merged" };
        return linkedAttempt.result;
      }
      linkedAttempt.result.linkedModules = linkedAttempt.artifacts;
      linkedAttempt.result.linkPlan = { ...linkedAttempt.plan, mergeFallbackReason: merged.reason };
      return linkedAttempt.result;
    }
    linkedAttempt.result.linkedModules = linkedAttempt.artifacts;
    linkedAttempt.result.linkPlan = linkedAttempt.plan;
    return linkedAttempt.result;
  }
  const bundled = await compileMultiSource(
    files,
    entryKey,
    withIrCompileRoute(options, "compileProject"),
    undefined,
    projectResolutions,
  );
  if (linkedAttempt.kind === "fallback") bundled.linkPlan = linkedAttempt.plan;
  return bundled;
}

/**
 * Create an incremental compiler that reuses a persistent, versioned TypeScript Language Service.
 * Unchanged sources retain their Program, checker, and diagnostic caches; edited sources use
 * incremental snapshots so TypeScript reparses and rechecks only invalidated state. Lib files
 * are parsed once and retained across compilations.
 *
 * Ideal for worker pools or batch compilation scenarios where many source files
 * are compiled sequentially in the same process.
 *
 * @example
 * ```ts
 * const compiler = createIncrementalCompiler();
 * const result1 = await compiler.compile("export function a(): number { return 1; }");
 * const result2 = await compiler.compile("export function b(): number { return 2; }"); // faster
 * const project = await compiler.compileMulti(
 *   { "dep.ts": "export const n = 2", "main.ts": "import { n } from './dep'; export const value = n" },
 *   "main.ts",
 * );
 * compiler.dispose(); // free resources when done
 * ```
 */
export function createIncrementalCompiler(defaultOptions?: CompileOptions): {
  compile: (source: string, options?: CompileOptions) => Promise<CompileResult>;
  compileMulti: (files: Record<string, string>, entryFile: string, options?: CompileOptions) => Promise<CompileResult>;
  dispose: () => void;
} {
  const service = new IncrementalLanguageService();
  let projectService: IncrementalProjectLanguageService | undefined;
  const isGuarded = (options?: CompileOptions) => guardOf({ ...defaultOptions, ...options }) !== undefined;
  return {
    compile(source: string, options?: CompileOptions): Promise<CompileResult> {
      if (isGuarded(options)) return compile(source, { ...defaultOptions, ...options });
      return compileSource(
        source,
        withIrCompileRoute({ ...defaultOptions, ...options }, "incremental.compile"),
        service,
      );
    },
    async compileMulti(
      files: Record<string, string>,
      entryFile: string,
      options?: CompileOptions,
    ): Promise<CompileResult> {
      if (isGuarded(options)) return compileMulti(files, entryFile, { ...defaultOptions, ...options });
      projectService ??= new IncrementalProjectLanguageService();
      return withImportObject(
        await compileMultiSource(
          files,
          entryFile,
          withIrCompileRoute({ ...defaultOptions, ...options }, "incremental.compileMulti"),
          projectService,
        ),
      );
    },
    dispose() {
      service.dispose();
      projectService?.dispose();
    },
  };
}

export { entryHasRelativeImports } from "./compiler.js";
export { getBarePackageName, keyedProjectGraph, ModuleResolver, resolveAllImports } from "./resolve.js";
export { preloadLibFiles } from "./checker/index.js";
export { getEntryExportNames, treeshake } from "./treeshake.js";
export { generateWit } from "./wit-generator.js";
export type { WitGeneratorOptions } from "./wit-generator.js";
// (#4420) The single engine-validation primitive. Exported so scoreboards
// (dogfood harnesses, npm-compat, self-host probes) can ask "is this a module
// the engine accepts?" without growing another private copy of the idiom.
export { validateEmittedBinary } from "./optimize.js";
export type { EmittedBinaryValidation } from "./optimize.js";

// #2527 / #2514 — canonical runtime-type rec-group identity primitive for
// core-wasm module linking (shared store). Pure analysis over a WasmModule's
// type table; the foundation for the runtime.wasm ABI drift gate.
export {
  canonicalHashOfTypeGroup,
  extractRuntimeGroup,
  fingerprintRuntimeGroup,
  RUNTIME_RECGROUP_ABI_VERSION,
  RUNTIME_RECGROUP_TYPE_NAMES,
  verifyRuntimeRecGroupBinary,
} from "./emit/canonical-recgroup.js";
export type {
  RuntimeGroupFingerprint,
  RuntimeGroupMember,
  RuntimeRecGroupBinaryVerification,
} from "./emit/canonical-recgroup.js";

export {
  buildCompiledAdapterImports,
  buildCompiledImports,
  buildImports,
  buildStringConstants,
  buildWasiPolyfill,
  checkPolicy,
  compileAndInstantiate,
  instantiateWasm,
  instantiateWasmStreaming,
  jsString,
  wrapCompiledExports,
  wrapExports,
} from "./runtime.js";
