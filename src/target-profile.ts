// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Target-policy normalization (#4396).
 *
 * A JavaScript execution environment, permission to use implicit JS imports,
 * semantic-provider choice, and JS value interop are independent questions.
 * Keep their legacy projections here while the compiler migrates away from
 * compound `standalone || wasi || strictNoHostImports` predicates.
 */

export type CompileTarget = "gc" | "linear" | "wasi" | "standalone";
export type CompileBackend = "wasmgc" | "linear";
export type CompileEnvironment = "javascript" | "wasi" | "none" | "unknown";
export type CapabilityPolicy = "ambient-js" | "explicit-only" | "backend-defined";
/**
 * Public semantic-provider spelling. Since #6979 (S7) the native semantic
 * regime is the only ECMAScript implementation on the WasmGC backend, so
 * `"native-first"` — the default — is the one accepted spelling. The former
 * `"host-assisted"` rollback and the `"auto"` alias are compile errors (see
 * `REMOVED_SEMANTIC_PROVIDER_RELEASE`).
 */
export type SemanticProviderSelection = "native-first";
/** `backend-defined` is the linear backend's own provider choice. */
export type SemanticProviderPolicy = "native-first" | "backend-defined";
export type HostValueInteropPolicy = "required" | "enabled" | "off";
export type AmbientPlatform = "node" | "deno";

/**
 * (#8089) The output target of a compile that names none. Standalone since the
 * JS host mode left main (#8057).
 */
const DEFAULT_COMPILE_TARGET: CompileTarget = "standalone";

/** (#8110) The branch that keeps the JS host mode (the `gc` target) after it left main (#8057). */
export const JS_HOST_MODE_BRANCH = "js-host-mode";

/**
 * (#8110) The error for a request that needs the JS host mode: `target: "gc"`, the CLI's
 * `--target gc|web|node|deno`, host accelerators and `allowFs`. `spelling` names what the caller wrote.
 */
export function jsHostModeRemovedError(spelling: string): Error {
  return new Error(
    `${spelling} needs the JS host mode, which left main with #8057. Compile for target "standalone" ` +
      `(the default), "wasi" or "linear", or use the JS host mode on branch ${JS_HOST_MODE_BRANCH} ` +
      `(https://github.com/loopdive/js2/tree/${JS_HOST_MODE_BRANCH}).`,
  );
}

/**
 * (#86, #8110) Throws for a compile option that no path has: the `standalone` / `wasi` booleans, which never selected a
 * target (their types forbid them, but a caller can widen its options), and what only the JS host mode had.
 */
export function rejectRemovedOptions(
  options: Readonly<Partial<Record<"standalone" | "wasi" | "allowFs" | "directEval", unknown>>>,
): void {
  const key = (["standalone", "wasi"] as const).find((name) => options[name] !== undefined);
  if (key !== undefined) {
    throw new Error(
      `Unknown compile option '${key}' — the ${key} codegen regime is selected via ` +
        `target: "${key}", not a '${key}' boolean. Passing { ${key}: true } silently ran the ` +
        `default gc-host lane (vacuous ${key} coverage). Use { target: "${key}" }. (#86)`,
    );
  }
  if (options.allowFs) throw jsHostModeRemovedError("Compile option allowFs: true");
  if (options.directEval === "reified-host") throw jsHostModeRemovedError('Compile option directEval: "reified-host"');
}

/** (#8089) The target `options` asks for, with the default applied: read this, never `options.target` raw. */
export function requestedCompileTarget(options: { readonly target?: CompileTarget } | undefined): CompileTarget {
  return options?.target ?? DEFAULT_COMPILE_TARGET;
}

/**
 * The Prepared IR backend target of an output target. It says who provides the runtime: `standalone` is the program's
 * own, which linear memory (#8427) and a WASI command (#8920) have too, and gc presents as `host`.
 */
export function preparedBackendTarget(target: CompileTarget): "standalone" | "host" {
  return target === "gc" ? "host" : "standalone";
}

/**
 * (#6978) Named host accelerators for the native semantic regime. Each family
 * keeps its native provider as the default; selecting one swaps in the JS
 * host's implementation for that family only. The 2026-09-07 stakeholder
 * constraint names exactly these four (`wasm:js-string` strings, host RegExp,
 * Date and Intl); everything else host-semantic retires in S7 (#5385).
 */
export const HOST_ACCELERATOR_FAMILIES = ["js-string", "regexp", "date", "intl"] as const;
export type HostAcceleratorFamily = (typeof HOST_ACCELERATOR_FAMILIES)[number];

export function ambientPlatformOf(input: {
  platform?: "web" | "node" | "deno";
  emulateNode?: boolean;
}): AmbientPlatform | undefined {
  if (input.platform === "deno") return "deno";
  return input.emulateNode === true || input.platform === "node" ? "node" : undefined;
}

export interface TargetProfileInput {
  readonly target?: CompileTarget;
  /**
   * (#8920) `"wasi"` makes a Prepared program a WASI command, which runs from `_start`, prints through `fd_write` and
   * waits by the host's clock. `target: "wasi"` implies it; with `target: "linear"` its objects are in linear memory.
   */
  readonly environment?: "wasi";
  readonly ambientPlatform?: AmbientPlatform;
  readonly platform?: "web" | "node" | "deno";
  readonly emulateNode?: boolean;
  /** Internal CodegenOptions compatibility projection. Public callers use target. */
  readonly wasi?: boolean;
  /** Internal CodegenOptions compatibility projection. Public callers use target. */
  readonly standalone?: boolean;
  readonly strictNoHostImports?: boolean;
  /** The only spelling is `"native-first"`, the default (#6979). */
  readonly semanticProviders?: SemanticProviderSelection;
  /**
   * The native regime runs on native strings: `false` is a compile error on
   * the WasmGC backend, where it used to select the removed host-assisted
   * profile (#6979), and for an explicit native-first request.
   */
  readonly nativeStrings?: boolean;
  readonly hostBridge?: "auto" | "always" | "off";
  /** (#6978) Named host accelerators: any request is a compile error since the JS host mode left main (#8110). */
  readonly hostAccelerators?: readonly string[];
}

/**
 * Immutable policy facts derived from the current compatibility options.
 *
 * `strictEnvImportGate` deliberately records the existing low-level gate; it
 * is not treated as a synonym for `semanticProviders` or `hostValueInterop`.
 * In particular, standalone currently has its own no-host enforcement while
 * the legacy strict-env gate remains false, and a strict GC build still keeps
 * its JS value bridge by default.
 */
export interface CompileTargetProfile {
  readonly target: CompileTarget;
  readonly backend: CompileBackend;
  readonly environment: CompileEnvironment;
  readonly capabilityPolicy: CapabilityPolicy;
  readonly semanticProviders: SemanticProviderPolicy;
  readonly hostValueInterop: HostValueInteropPolicy;
  readonly strictEnvImportGate: boolean;
  readonly nativeStringsRequiredByPolicy: boolean;
  /**
   * (#5385) Whether codegen lowers with the native semantic REGIME — the single
   * regime truth since #6979 S7-c removed codegen's flag. True for every WasmGC target —
   * standalone, gc and wasi (#6979 S7-c). This answers "which ECMAScript
   * implementation runs?"; `environment` / `hostValueInterop` still answer
   * "who instantiates it and does it keep the JS value bridge?".
   */
  readonly nativeRegime: boolean;
  readonly ambientPlatform?: AmbientPlatform;
  /**
   * (#6978) Selected host accelerators. Never set on main since the JS host mode
   * left it (#8110); the field and its readers go with the host code (#8057 slice 4).
   */
  readonly accelerators?: readonly HostAcceleratorFamily[];
}

/**
 * (#6986) Does this build have an `Intl` to call? Never on WasmGC: there is no
 * native Intl beyond the `Intl.ListFormat` prelude (#6839), and the host `Intl`
 * (the `intl` accelerator) left main with the JS host mode (#8057), so a build
 * that uses `Intl` is a compile error rather than a silent run-time failure.
 * The linear backend keeps its own behaviour.
 */
export function hostIntlAvailable(profile: Pick<CompileTargetProfile, "backend">): boolean {
  return profile.backend !== "wasmgc";
}

/**
 * (#6978, #8110) An accelerator swaps a native provider for the JS host's, so it needs the
 * JS host mode; on main every request is a compile error, never a silent no-op.
 */
function rejectHostAccelerators(requested: readonly string[] | undefined): void {
  if (requested !== undefined && requested.length > 0) {
    throw jsHostModeRemovedError(`Host accelerator(s) ${[...new Set(requested)].sort().join(", ")}`);
  }
}

export function resolveCompileTargetProfile(input: TargetProfileInput = {}): CompileTargetProfile {
  if (input.wasi && input.standalone) {
    throw new Error("Conflicting codegen target projections: wasi and standalone are both enabled");
  }
  // CodegenOptions project the target onto booleans; there `standalone: false` (without wasi) is the gc target.
  const projected = input.wasi
    ? "wasi"
    : input.standalone === undefined
      ? undefined
      : input.standalone
        ? "standalone"
        : "gc";
  if (input.target === "gc") throw jsHostModeRemovedError('Compile option target: "gc"');
  const target = input.target ?? projected ?? DEFAULT_COMPILE_TARGET;
  if (target === "gc") throw jsHostModeRemovedError("Codegen option standalone: false");
  const backend: CompileBackend = target === "linear" ? "linear" : "wasmgc";
  const environment: CompileEnvironment =
    input.environment ?? (target === "wasi" ? "wasi" : target === "standalone" ? "none" : "unknown");

  // Preserve #1524's exact compatibility rule: WASI enables the env-import
  // gate unless explicitly disabled. Standalone owns a separate hard no-host
  // check (#2961), so changing its strict-gate projection here would not be a
  // behavior-neutral refactor.
  const strictEnvImportGate = input.strictNoHostImports ?? target === "wasi";
  const semanticProvidersExplicit = validateSemanticProviderSelection(input);

  let capabilityPolicy: CapabilityPolicy;
  let semanticProviders: SemanticProviderPolicy;
  if (target === "linear") {
    // The legacy linear target does not itself identify its embedder/provider
    // policy. Say unknown instead of silently treating it as JS or host-free.
    capabilityPolicy = "backend-defined";
    semanticProviders = semanticProvidersExplicit ? "native-first" : "backend-defined";
  } else {
    // (#6979, #8057) WasmGC has one string representation: `false` used to select host `wasm:js-string` strings.
    if (input.nativeStrings === false) throw removedHostStringsError();
    capabilityPolicy = target !== "standalone" && !strictEnvImportGate ? "ambient-js" : "explicit-only";
    semanticProviders = "native-first";
  }

  rejectHostAccelerators(input.hostAccelerators);

  const hostBridge = input.hostBridge ?? "auto";
  const hostValueInterop: HostValueInteropPolicy = hostBridge === "always" ? "enabled" : "off";

  // (#5385 S5, #6708 S6, #6979 S7) The regime is the only semantic
  // implementation on WasmGC: standalone, the JavaScript environment with or
  // without ambient host imports (S7-b moved strict gc onto it), and WASI
  // (S7-c). What WASI lacks is an environment, not semantics — its fd/proc
  // capabilities key on the WASI environment, the runtime-eval provider on
  // `runtimeEvalProviderLinkable`. The linear backend keeps its own lowering.
  const nativeRegime = backend === "wasmgc";

  return Object.freeze({
    target,
    backend,
    environment,
    capabilityPolicy,
    semanticProviders,
    hostValueInterop,
    strictEnvImportGate,
    nativeRegime,
    nativeStringsRequiredByPolicy: strictEnvImportGate || semanticProviders === "native-first",
    ambientPlatform: input.ambientPlatform ?? ambientPlatformOf(input),
  });
}

/** Whether the options ask for a program that a WASI host starts. */
export const isWasiCommand = (options: TargetProfileInput | undefined): boolean =>
  resolveCompileTargetProfile(options).environment === "wasi";

/** (#9668) What makes `options` those of the same program for linear memory. */
export const linearMemoryOf = (options: TargetProfileInput) => ({
  target: "linear" as const,
  ...(isWasiCommand(options) ? { environment: "wasi" as const } : {}),
});

/** (#2796) Whether the module body runs from an export. A WASI host starts a Prepared program through one (#8920). */
export const defersTopLevelInit = (options: TargetProfileInput & { readonly deferTopLevelInit?: boolean }): boolean =>
  options.deferTopLevelInit === true || isWasiCommand(options);

/**
 * (#6979) The last js2wasm release whose compiler accepted a host-semantic
 * spelling: `semanticProviders: "auto"`. The S6 `"host-assisted"` spelling
 * never shipped in a release.
 */
export const REMOVED_SEMANTIC_PROVIDER_RELEASE = "0.71.0";

function removedSemanticProviderError(spelling: string): Error {
  return new Error(
    `Compile option ${spelling} selected the host-assisted semantic profile, which #6979 removed ` +
      `(last accepted by js2wasm ${REMOVED_SEMANTIC_PROVIDER_RELEASE}). The native semantic regime is the only ` +
      "ECMAScript implementation; omit the option.",
  );
}

/** (#8057) Target-neutral: every WasmGC target rejects host strings, not only the JS one. */
function removedHostStringsError(): Error {
  return new Error(
    "Compile option nativeStrings: false (host strings) is not supported on the WasmGC backend, whose strings " +
      "are always native (#6979, #8057); omit the option.",
  );
}

/**
 * (#6979) Validate the public spelling. `"native-first"` (or nothing) is the
 * only accepted selection; `"auto"` and `"host-assisted"` are compile errors.
 * An explicit `"native-first"` with `nativeStrings: false` is a contradiction.
 * Returns whether the caller spelled the policy explicitly: the linear backend
 * keeps its own provider choice unless it did.
 */
function validateSemanticProviderSelection(
  input: Pick<TargetProfileInput, "semanticProviders" | "nativeStrings">,
): boolean {
  const requested: unknown = input.semanticProviders;
  if (requested === undefined) return false;
  if (requested === "auto" || requested === "host-assisted") {
    throw removedSemanticProviderError(`semanticProviders: "${requested}"`);
  }
  if (requested !== "native-first") {
    throw new Error(`Compile option semanticProviders expects native-first (got ${String(requested)})`);
  }
  if (input.nativeStrings === false) {
    throw new Error(
      'Compile option semanticProviders: "native-first" conflicts with nativeStrings: false ' +
        "(the native regime runs on native strings)",
    );
  }
  return true;
}
