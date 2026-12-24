// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9142) What `compile(source, { ir: true })` does with each compile option. The type demands a row for every option,
 * so a new one is not ignored by accident.
 */
import type { CompileOptions } from "../index.js";

interface Refusal {
  /** Values that ask for nothing this path lacks: the defaults, given explicitly. */
  readonly accepted: readonly unknown[];
  readonly instead: string;
}

/**
 * - `read`: `compile.ts` or the module resolver in front of it reads the option.
 * - `forwarded`: the Prepared compile gets it, and checks it itself.
 * - `no effect`: a hint, a debugging aid or a switch inside the ordinary code generator. The program's answers, exports
 *   and errors are the same without it.
 */
type OptionRule = "read" | "forwarded" | "no effect" | Refusal;

const refused = (instead: string, ...accepted: unknown[]): Refusal => ({ accepted, instead });

const ORDINARY = "Leave out 'ir' (--ir) to use it.";
const REMOVED = "Leave it out: the ordinary path refuses it too.";
const INTERNAL = "Leave it out: it is for the compiler's own provider builds.";
const SCRIPT = "Leave it out: this path compiles modules, which are strict.";

const OPTION_RULES: Readonly<Record<keyof CompileOptions, OptionRule>> = {
  ir: "read",
  target: "forwarded",
  fileName: "read",
  define: "read",
  platform: "forwarded",
  resolve: "read",
  externals: "read",

  // What the module offers its host.
  abi: refused(ORDINARY, "default"),
  hostBridge: refused("Leave it out: wrapCompiledExports() carries strings, arrays and objects.", "auto", "off"),
  wit: refused(ORDINARY, false),
  link: refused(ORDINARY),
  deferTopLevelInit: "forwarded",
  exceptionKindExport: refused(ORDINARY, false),
  testRuntime: refused(ORDINARY, false),
  strictNoHostImports: "no effect", // The module imports nothing.
  runtimeEvalProvider: "no effect", // The same: code from a text throws.

  // Linear memory.
  allocator: refused(ORDINARY, "bump"),
  linearHeapAllocator: refused(ORDINARY, "bump"),
  linearExternImports: refused(ORDINARY),
  linearImportMemory: refused(ORDINARY),
  linearLinkedHeap: refused(ORDINARY),

  // One realm out of several modules.
  standaloneGlobalThisImport: refused(ORDINARY),
  standaloneScriptVarBindings: refused(ORDINARY, false),
  standaloneAllocationOwnerExport: refused(ORDINARY),
  standaloneMicrotaskNotifyImport: refused(ORDINARY),
  packageLinking: refused("Use false: this path compiles packages into the one module.", true, false),
  packageCacheDir: "no effect",

  // Which programs compile, and as what.
  allowJs: "read",
  skipSemanticDiagnostics: "forwarded",
  enforceJsEarlyErrors: "forwarded",
  strictJsSyntax: refused("Use 'enforceJsEarlyErrors', which stops on every early error.", false),
  safe: refused(ORDINARY, false),
  allowedGlobals: "no effect", // Only `safe` reads this one and the next.
  allowedExternMembers: "no effect",
  hardened: refused(ORDINARY, false),
  tsconfig: refused("Leave it out: this path checks types with its own settings.", false),
  scriptGoal: refused(SCRIPT, false),
  entryScriptGoal: refused(SCRIPT, false),
  inferModuleStrictArguments: refused(SCRIPT, true),
  emulateNode: "no effect", // Types only: `process` stays a warning.
  entryDeclarations: "no effect",

  // The output's form.
  optimize: "read",
  preserveDebugNames: "read",
  omitFunctionSource: "forwarded",
  propertyReadProfiling: "forwarded",
  utf8Storage: refused(ORDINARY, false),
  sourceMap: refused(ORDINARY, false),
  sourceMapUrl: "no effect", // Only `sourceMap` reads it.
  emitWat: "forwarded",
  emitWatOnlyFunctions: "forwarded",
  validate: "forwarded",
  moduleName: "no effect",
  trackIrOutcomes: "no effect",

  // How the ordinary path generates code.
  experimentalIR: refused("Leave out one of the two: it asks for the older path.", true),
  disableIrFirst: "no effect",
  fast: "no effect",
  simd: "no effect",
  honestAnyBoxing: "no effect",
  unionAnyRep: "no effect",
  useUsageInfer: "no effect",
  oracleBackend: "no effect",
  tag5ValueEqClassifier: "no effect",
  fastStrictEq: "no effect",
  undefinedSingleton: "no effect",

  // The JS-host mode, which left main.
  nativeStrings: "forwarded",
  semanticProviders: "forwarded",
  hostAccelerators: "forwarded",
  directEval: refused(REMOVED, "legacy"),
  allowFs: refused(REMOVED, false),
  standalone: refused(`Use target: "standalone".`),
  wasi: refused(REMOVED),

  // The compiler's provider builds and package linker.
  externNativeTypes: refused(INTERNAL, false),
  externImportModule: refused(INTERNAL),
  importMemory: refused(INTERNAL),
  linkedPackageBindings: refused(INTERNAL),
  runtimeProvider: refused(INTERNAL, false),
  canonicalRuntimeTypes: refused(INTERNAL, false),
  sharedExceptionTag: refused(INTERNAL, false),
  exportsConsumedByWasm: refused(INTERNAL, false),
};

const RULES = Object.entries(OPTION_RULES) as [keyof CompileOptions, OptionRule][];

/** An option that names nothing: left out, or an empty list. */
const isEmpty = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.length === 0);

/** One message for each option that asks for something this path does not have. */
export function refusedOptions(options: CompileOptions): string[] {
  return RULES.flatMap(([key, rule]) => {
    const value: unknown = options[key];
    if (typeof rule === "string" || isEmpty(value) || rule.accepted.includes(value)) return [];
    const asked = typeof value === "string" ? `'${key}' with the value "${value}"` : `'${key}'`;
    return [`The IR path does not support the option ${asked} yet. ${rule.instead}`];
  });
}

/** The options the Prepared compile gets as they are. */
export function forwardedOptions(options: CompileOptions): CompileOptions {
  return Object.fromEntries(
    RULES.filter(([key, rule]) => rule === "forwarded" && options[key] !== undefined).map(([key]) => [
      key,
      options[key],
    ]),
  );
}
