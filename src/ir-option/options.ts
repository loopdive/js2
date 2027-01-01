// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9142) What the IR path does with each compile option. The type demands a row for every option,
 * so a new one is not ignored by accident.
 */
import type { CompileOptions } from "../index.js";
import type { ts } from "../ts-api.js";

interface Refusal {
  /** Values that ask for nothing this path lacks: the defaults, given explicitly. */
  readonly accepted: readonly unknown[];
  readonly instead?: string;
}

/**
 * - `read`: `compile.ts` or the module resolver in front of it reads the option.
 * - `forwarded`: the Prepared compile gets it, and checks it itself.
 * - `removed`: no path has it any more; `rejectRemovedOptions` throws for the values that asked for it.
 * - `no effect`: accepted, and nothing depends on it.
 */
type OptionRule = "read" | "forwarded" | "removed" | "no effect" | Refusal;

const refused = (instead?: string, ...accepted: unknown[]): Refusal => ({ accepted, instead });

/** Where to look for what this compiler does not have. */
export const OLDER_COMPILER = "js2 0.71 is the last release with the older compiler.";
const OLDER_COMPILER_OR_WITHOUT = "Use 'ir: true' (--ir) to compile the program without it. " + OLDER_COMPILER;
const INTERNAL = "Leave it out: it is for the compiler's own provider builds.";
const GOAL = "Leave it out: a file with an import or export is a module, any other a script.";

export const OPTION_RULES: Readonly<Record<keyof CompileOptions, OptionRule>> = {
  ir: refused("Leave it out: the compiler it asks for is gone.", true),
  guardKeys: "forwarded",
  freezeBuiltIns: "forwarded",
  target: "forwarded",
  besideLinear: "read",
  besideNative: "read",
  environment: "forwarded",
  webgpu: "read",
  fileName: "read",
  define: "read",
  platform: "forwarded",
  privateFs: "forwarded",
  resolve: "read",
  externals: "read",

  // What the module offers its host.
  hostBridge: refused("Leave it out: wrapCompiledExports() carries strings, arrays and objects.", "auto", "off"),
  wit: "read",
  component: "read",
  wasiVersion: "read",
  link: refused(),
  deferTopLevelInit: "forwarded",
  exceptionKindExport: refused(undefined, false),
  hostServices: refused(INTERNAL),
  directPage: refused(INTERNAL),
  jsHost: "read",
  directDom: "read",
  directIntl: "read",
  intlReceivers: refused(INTERNAL),
  domBatching: "read",
  domCommandBuffer: "read",
  jsStringBuiltins: "read",
  hideTime: "forwarded",
  evaluateStart: "forwarded",
  isThread: refused("Leave it out: it is for the programs that a `Worker` starts.", false),
  strictNoHostImports: "no effect", // What a module imports follows from its program alone.
  runtimeEvalProvider: "read",

  // One realm out of several modules.
  standaloneScriptVarBindings: refused(undefined, false),
  standaloneAllocationOwnerExport: refused(),

  // Which programs compile, and as what.
  allowJs: "read",
  checkTypes: "read",
  skipSemanticDiagnostics: "forwarded",
  experimentalDecorators: "read",
  enforceJsEarlyErrors: "forwarded",
  strictJsSyntax: refused("Use 'enforceJsEarlyErrors', which stops on every early error.", false),
  safe: refused(undefined, false),
  allowedGlobals: "no effect", // Only `safe` reads this one and the next.
  allowedExternMembers: "no effect",
  hardened: refused(undefined, false),
  scriptGoal: refused(GOAL, false),
  inferModuleStrictArguments: refused(GOAL, true),
  emulateNode: "read",

  // The output's form.
  prefer: "forwarded",
  optimizer: "read",
  laneWidth: "forwarded",
  threads: "forwarded",
  optimize: "read",
  preserveDebugNames: "read",
  performanceReport: "read",
  omitFunctionSource: "forwarded",
  utf8Storage: refused(undefined, false),
  sourceMap: "forwarded",
  sourceMapUrl: "forwarded",
  emitWat: "forwarded",
  emitWatOnlyFunctions: "forwarded",
  validate: "forwarded",
  moduleName: "no effect", // Messages name the file by `fileName`.

  // Profiles and experiments of the Prepared compile.
  propertyReadProfiling: "forwarded",
  callTargetProfiling: "forwarded",
  truthinessProfiling: "forwarded",
  wasmBranchProfile: "read",
  train: "read",
  coldRegionProfile: "forwarded",
  fieldOrderProfile: "forwarded",
  regExpLink: "forwarded",
  libraryLink: "forwarded",
  linksLibrary: "read",
  packageLink: "read",
  experimentalCompactRecordParentCache: "forwarded",

  // What left main with the JS-host mode.
  nativeStrings: "forwarded",
  semanticProviders: "forwarded",
  hostAccelerators: "forwarded",
  standalone: "removed",
  wasi: "removed",

  // The compiler's provider builds and package linker.
  sharedExceptionTag: refused(INTERNAL, false),
};

/** Options that only the older compiler had, for a caller whose types do not say that they are gone. */
export const OLDER_OPTIONS: Readonly<Record<string, Refusal>> = {
  standaloneGlobalThisImport: refused(),
  standaloneMicrotaskNotifyImport: refused(),
  entryScriptGoal: refused(GOAL, false),
  testRuntime: refused(undefined, false),
  tsconfig: refused("Leave it out: this path checks types with its own settings.", false),
  experimentalIR: refused("Leave it out: it asks for the older compiler.", true),
  trackIrOutcomes: refused(undefined, false),
  externNativeTypes: refused(INTERNAL, false),
  externImportModule: refused(INTERNAL),
  importMemory: refused(INTERNAL),
  packageLinking: refused("Use false (off): this path compiles packages into the one module.", true, false),
  linkedPackageBindings: refused(INTERNAL),
  runtimeProvider: refused(INTERNAL, false),
  canonicalRuntimeTypes: refused(INTERNAL, false),
  exportsConsumedByWasm: refused(INTERNAL, false),
  allocator: refused(undefined, "bump"),
  linearHeapAllocator: refused(undefined, "bump"),
  linearExternImports: refused(),
  linearImportMemory: refused(),
  linearLinkedHeap: refused(),
  abi: refused(undefined, "default"),
};

const RULES = Object.entries(OPTION_RULES) as [keyof CompileOptions, OptionRule][];

const REFUSALS: readonly (readonly [string, Refusal])[] = [...RULES, ...Object.entries(OLDER_OPTIONS)].flatMap(
  ([key, rule]) => (typeof rule === "string" ? [] : [[key, rule] as const]),
);

/** An option that names nothing: left out, or an empty list. */
const isEmpty = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.length === 0);

/** The sentence for whatever this path refuses. */
export const unsupported = ({ what, instead, at }: Lack): string =>
  [`js2 does not support ${what}${at ? " yet" : ""}.`, instead, at ? OLDER_COMPILER_OR_WITHOUT : OLDER_COMPILER]
    .filter(Boolean)
    .join(" ");

/** (#10180) The sentence for what only an installed package asks for, often in code that never runs. */
export const unsupportedInPackage = (what: string, name: string): string =>
  `js2 does not support ${what} yet. The package '${name}' uses it: that code throws an error if it is reached.`;

/** Something the caller asks for and this path does not have; for a need of the program its place, for an option a hint. */
export interface Lack {
  readonly what: string;
  readonly instead?: string;
  readonly at?: ts.Node;
}

/** Each option that asks for something this path does not have. */
export function refusedOptions(options: CompileOptions): Lack[] {
  const given = options as Readonly<Record<string, unknown>>;
  return REFUSALS.flatMap(([key, rule]) => {
    const value = given[key];
    if (isEmpty(value) || rule.accepted.includes(value)) return [];
    const asked = typeof value === "string" ? `'${key}' with the value "${value}"` : `'${key}'`;
    return [{ what: `the option ${asked}`, instead: rule.instead }];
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
