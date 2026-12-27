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

export type { ExportBoundaryKind, ExportSignature, TypedArrayKind } from "./ir/types.js";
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
// Outcome rows expose these opaque IDs; inventory/ABI construction remains an
// internal IR seam until later R1 commits wire it into compiler ownership.
export type { IrSourceId, IrUnitId } from "./ir/identity.js";
import type { ExportSignature } from "./ir/types.js";
import type { BuildPreference, LaneWidth, ModuleOptimizer } from "./shared/contracts/build-preference.js";
import type { LibraryLink, LibraryModule } from "./shared/contracts/library-link.js";
import type { PackageLink } from "./shared/contracts/package-link.js";

/**
 * The output of a `compile*` call: the compiled Wasm binary plus the artifacts
 * and metadata needed to instantiate, type, and debug it.
 */
export interface CompileResult {
  /** Optional Wasm companion. Pass it to linkRegExpModule() with the instance, before anything else runs. */
  regExpModule?: Uint8Array;
  /** (#9862) The library that a program compiled with `libraryLink: "dynamic"` imports, the same for many programs. */
  libraryModule?: LibraryModule;
  /** @internal (#10129) What `linkParts` joins, where the compile was for one part of a program. */
  programPart?: Uint8Array;
  /** Wasm binary with GC proposal */
  binary: Uint8Array;
  /** What the same compile with target "linear" gives, where `besideLinear` asked for it. It can fail on its own. */
  linear?: CompileResult;
  /** The module that a native program is made of, where `besideNative` asked for it: `buildExecutable` takes it. */
  native?: CompileResult;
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
  /** WIT interface definition (only from the whole-program entry, with its `wit` option) */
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
   *  `"validation-skipped"` (see {@link CompileOptions.validate}), `"optimizer-warning"`. */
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
 *
 * `compile()` refuses `wit`, `link`, `hostBridge: "always"`, `exceptionKindExport`, `hostServices`, `utf8Storage`, `safe`,
 * `hardened`, `strictJsSyntax`, `scriptGoal`, `inferModuleStrictArguments: false`, `sharedExceptionTag` and the
 * `standalone…` options with an error that names them: only the whole-program entry of this repository's own tools
 * takes them. `OPTION_RULES` in `src/ir-option/options.ts` says what happens to each option.
 */
export interface CompileOptions extends PreparedProfileOptions {
  /** (#8920) Makes an IR program a WASI command, as `target: "wasi"` does. The ordinary pipeline refuses it. */
  environment?: "wasi";
  /**
   * (#9529) The host of an IR command answers the calls of `navigator.gpu`, as wgpu-native does for a native program.
   * (#9883) A Python program finds `torch.accelerator`, and asks its embedder for `webgpu-kernels` if it uses that.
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
  /** `false` leaves out {@link CompileResult.performanceReport}; `"unknowns"` adds the causes of slow code (#9864). */
  performanceReport?: boolean | "unknowns";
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
   * own steps where the program is the same for both, which it is not if it exports functions to JavaScript or if linear
   * memory has a faster form of its loops. Only with target "standalone" or, for a command, "wasi".
   */
  besideLinear?: boolean;
  /**
   * (#9915) The same for a command as a native program, {@link CompileResult.native}: what a compile with target "linear",
   * environment "wasi" and laneWidth "open" gives. Only with target "wasi".
   */
  besideNative?: boolean;
  /**
   * (#8980) What to do with a program that needs something js2 lacks, such as the page's `document`. Left out, that is an
   * error that names it. With `true` the program compiles without it, with a warning, and that code throws an Error with
   * the reason when it is reached. `false` asked for the older compiler and is an error (#8896). See docs/cli.md.
   */
  ir?: boolean;
  /**
   * (#9314) On the IR path with target `standalone`: copy each string that JavaScript passes or gets in one call, through
   * the engine's `wasm:js-string` functions (default: false). It pays for long strings. The module then runs only in an
   * engine that has them, instantiated with `{ builtins: ["js-string"] }` as the third argument; `instantiateWasm` passes
   * it.
   */
  jsStringBuiltins?: boolean;
  /** Experimental Context-owned Script var storage. Requires standalone,
   * scriptGoal and an ownership-aware shared realm provider/exception tag.
   * Typed private slots are refused
   * until cross-Script mutation is incorporated into their planning. */
  standaloneScriptVarBindings?: boolean;
  /** Opt-in allocation provenance predicate (externref) -> i32. Adds one hidden
   * owner-token field to GC structs; all linked graph artifacts must opt in. */
  standaloneAllocationOwnerExport?: string;
  /** No effect: a `Function` or `eval` of a text made at run time throws in the module, it never imports an interpreter. */
  runtimeEvalProvider?: boolean;
  /**
   * (#4035) Host-bridge export policy — whether the module exposes the
   * inspection/interop surface a **JavaScript** host uses to reach inside
   * WasmGC values: `__vec_*`, `__sget_*`/`__sset_*`, `__call_fn*`,
   * `__is_*`, `__struct_field_names`, `__exn_render_*`, `__stdout_*`, and
   * the `js2_*_host_bridge` marker table/global.
   *
   * A deployed module needs its own exports plus `_start`, and because exports are GC roots, `-O3` strips nothing of what
   * hangs on them. So `"auto"` (default) adds only what `wrapExports` needs to copy strings, arrays and objects through
   * the exports whose signatures use them (#8932); `"off"` leaves that out too. `"always"` is for the harness, which
   * renders a thrown payload (#2962) and reads the completion marker (#3469): every consumer tests for the export first.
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
  /** WasmGC-native strings (array i16), the only string representation on the
   *  WasmGC backend: `false` is a compile error there (#6979, #8057) and a no-op
   *  on the linear backend. */
  nativeStrings?: boolean;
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
  /** (#10162) The decorators of the TypeScript files are TypeScript's older ones, as with the setting of this name in a
   *  `tsconfig.json`: they get the prototype or the class, the key and the property descriptor, and parameters can have
   *  some. Default false: decorators are the ones of the ECMAScript proposal. IR path only. */
  experimentalDecorators?: boolean;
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
  /** Enable hardened mode: reject eval, Function constructor, with, __proto__ at compile time */
  hardened?: boolean;
  /**
   * (#9870) Report the type errors of TypeScript files, as `tsc` does; one that the compiler grades as an error stops the
   * compile. Without it a type is a hint, and a wrong one behaves as in JavaScript. The legacy compiler always checks.
   */
  checkTypes?: boolean;
  /** Skip semantic diagnostics for faster compilation (checker still available for type queries) */
  skipSemanticDiagnostics?: boolean;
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
   * (#10170) What optimizes the finished module before `wasm-opt` does (default: nothing). `"llvm"` gives its functions to
   * the `clang` of this machine, 18 or newer: often a faster and a larger program, for a longer build. Only for linear
   * memory; the compile fails where no such clang is found. It turns `optimize` on and fails where that is `false`.
   */
  optimizer?: ModuleOptimizer;
  /**
   * (#9862) How the program gets js2's own libraries, such as `console` and `URL` (default: `"whole-program"`, compiled
   * and optimized with it). `"static"` puts a library that was compiled before into the module, which builds faster and
   * gives a larger, slower program. `"dynamic"` leaves it beside the program, as {@link CompileResult.libraryModule}: one
   * file for all programs. A program that needs no such library, or more than one has, is compiled whole.
   */
  libraryLink?: LibraryLink;
  /**
   * (#10129) How the program gets its npm packages (default: `"whole-program"`, compiled and optimized with it).
   * `"static"` compiles each by itself on js2's compiled libraries and joins the finished parts, so a build after an edit
   * compiles only the part that changed. Calls between the parts are not inlined. A program that cannot be cut at its
   * packages is compiled whole, with a warning that says why.
   */
  packageLink?: PackageLink;
  /**
   * (#8495) How wide the vectors are in which independent iterations of a loop run side by side (default: 128 bits, as
   * Wasm has them, where the target is linear memory). `"open"` leaves the loops as they are for a compiler behind this
   * one, whose vectors may be wider; `js2 --native` chooses it. Neither changes a result.
   */
  laneWidth?: LaneWidth;
  /**
   * (#9566) With target `linear`: let several threads run the iterations of long loops that are independent
   * (default: false). They help once the host has lent them, with `startHelpers` from `@loopdive/js2/threads`; without
   * them the program runs alone. The module then has a shared memory, which its engine has to support. No result changes.
   */
  threads?: boolean;
  /** Compile-time constant definitions. Substitutes identifiers/dotted paths with literal values
   *  before TypeScript parsing. Example: `{ "process.env.NODE_ENV": '"production"' }`.
   *  Values must be valid JS expression literals (strings need inner quotes).
   *  Also supports shorthand: `"production"` mode sets process.env.NODE_ENV and typeof guards. */
  define?: Record<string, string>;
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
   *
   * Target-neutral: any target may retain a declared provider namespace as an
   * explicit link-time import. The special `node:fs` std-IO rewrite remains
   * WASI-only. Default empty — every namespace stays on its existing
   * standalone / inline-lowered path. CLI: `--link <ns>` (repeatable).
   */
  link?: string[];
  /** Internal package-linker switch (#5226): one imported `env.__exn` tag for the whole linked graph. */
  sharedExceptionTag?: boolean;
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
   * `undefined` (unset): the DOM ambient surface is loaded and `emulateNode` is driven by its own option / `node:`-import
   * auto-detection. Type-level only, but `"node"` on the IR path brings Node's `Buffer` and `process` (#9816), also by
   * itself where a program needs nothing else that is missing (#10057).
   *
   * Precedence vs the backend `target` (e.g. `--target wasi`): the host surface
   * and the backend are independent. When this is unset, a `wasi`/`standalone`
   * target does NOT implicitly drop the DOM ambient surface — that would change
   * today's output; pass `--target node`/`deno` explicitly to scope it.
   */
  platform?: "web" | "node" | "deno";
  /** No effect: what a module imports, such as the time for `Date.now()`, follows from its program alone. */
  strictNoHostImports?: boolean;
}

import { failResult } from "./compiler/output.js";
import { resolveProject } from "./project-resolution.js";
import { buildCompiledImports as buildCompiledImportsRuntime } from "./runtime.js";
import { printConsoleOutput } from "./runtime/console-output.js";
import { keptBuild } from "./ir-option/build-store.js";
import { compileOnIrPath, type IrPathProgram } from "./ir-option/compile.js";
import { linkLibrary } from "./runtime/library-link.js";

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
  return compileProgram({ files: { [entry]: source }, entry }, options);
}

const compileProgram = async (program: IrPathProgram, options: CompileOptions = {}): Promise<CompileResult> => {
  const result = await keptBuild({ program, options }, () => compileOnIrPath(program, options));
  if (result.linear) withImportObject(result.linear);
  return withImportObject(result);
};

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
  if (!result.success || (result.imports.length === 0 && result.stringPool.length === 0)) {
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
      if (result.libraryModule) linkLibrary(result.libraryModule, cached, result.imports);
      return cached;
    },
  });
  return result;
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
  return compileProgram({ files, entry: entryFile }, options);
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
  return compileProject(entryPath, options);
}

/** Only WAT text (debug) */
export async function compileToWat(source: string): Promise<string> {
  const result = await compile(source, { emitWat: true });
  return result.wat;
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
  return compileProgram(project.program, project.options);
}

/**
 * A compiler for many programs in a row, with options they share. Each program is compiled as `compile` does; the
 * standard library's declarations and the compiled runtime libraries are kept between them.
 *
 * @example
 * ```ts
 * const compiler = createIncrementalCompiler({ optimize: true });
 * const first = await compiler.compile("export function a(): number { return 1; }");
 * const second = await compiler.compile("export function b(): number { return 2; }");
 * compiler.dispose();
 * ```
 */
export function createIncrementalCompiler(defaultOptions?: CompileOptions): {
  compile: (source: string, options?: CompileOptions) => Promise<CompileResult>;
  compileMulti: (files: Record<string, string>, entryFile: string, options?: CompileOptions) => Promise<CompileResult>;
  dispose: () => void;
} {
  return {
    compile: (source, options) => compile(source, { ...defaultOptions, ...options }),
    compileMulti: (files, entryFile, options) => compileMulti(files, entryFile, { ...defaultOptions, ...options }),
    dispose() {},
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
export { type PackageReach, packageReach, type UnknownReach } from "./reach/package-reach.js";
export { type ReachGrowth, reachGrowth } from "./reach/reach-growth.js";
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
