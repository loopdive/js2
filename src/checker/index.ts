// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { indexedLibrary, libraryGlobals } from "./library-globals.js";
import { createProgram } from "../type-checker.js";
import { ts } from "../ts-api.js";
import {
  buildBareSpecifierLookup,
  buildProjectModuleResolutionLookup,
  importedFileNames,
  multiFileScriptKind,
  normalizeMultiFileName,
  multiFileResolver,
  type ProjectModuleResolutions,
} from "./multi-file-paths.js";
import { DTS_ENTRY_DECLS_NAME } from "./dts-entrypoint-seeds.js";
import { JS_COLLECTION_INFERENCE_DTS_NAME, jsCollectionInferenceSourceFile } from "./js-collection-inference.js";
import { buildModuleDecls } from "./node-capability-map.js";
import { withDeclaredTypes } from "./declared-types.js";
import { DOM_FREE_LIB_NAME, DOM_LIB_NAME, getLibSource, HOSTLESS_LIB_NAME, isKnownLibName } from "./library-text.js";
import type { ProvenDeclaration } from "../shared/proven-types.js";
import { isInJavaScriptFile } from "../shared/js-source-file.js";
import { lazily } from "../shared/contracts/lazily.js";
import { inEvaluationOrder } from "./evaluation-order.js";
import { type FindTypes, ownChecker } from "./own-checker.js";
import { programTypeChecker } from "./program-type-checker.js";
import { withoutTypeHints } from "./type-hints.js";
import { nodeBuiltinClassStub } from "../import-resolver.js";
import { innermostNode } from "../shared/syntax-nodes.js";
import { asModule, parseUserSource } from "./parse-user-source.js";
import { shadowedLibTypes, withoutLibTypes } from "./shadowed-lib-types.js";
import { sourceProgram, type OwnProgram, type SourceProgram } from "./source-program.js";
import { separateDefaultExport } from "./written-default-export.js";

export interface TypedAST {
  sourceFile: ts.SourceFile;
  checker: ts.TypeChecker;
  program: SourceProgram;
  diagnostics: ts.Diagnostic[];
  syntacticDiagnostics: readonly ts.Diagnostic[];
}

/**
 * Semantic diagnostics for the USER's files only — never for the bundled
 * `lib.*.d.ts` roots.
 *
 * `getUserSemanticDiagnostics(program)` with no argument type-checks every source
 * file in the program, and the default-library files are ~440 of them. On a
 * five-line input that is ~2.2 s of checker time against ~0.19 s for the user
 * file alone (measured 2026-09-10, TypeScript 5.9, `lib.es2022.full` + DOM).
 * The lib diagnostics were never surfaced anyway; every consumer filters by
 * the user's file names. Files still get checked lazily whenever codegen asks
 * the checker a type question, so type-directed lowering is unaffected — only
 * the eager full-lib walk is skipped.
 */
export function getUserSemanticDiagnostics(
  program: SourceProgram,
  { skipSemanticDiagnostics: skipped }: AnalyzeOptions = {},
): ts.Diagnostic[] {
  const out: ts.Diagnostic[] = [];
  if (skipped === true) return out;
  const isJudged = (sf: ts.SourceFile): boolean =>
    !program.isSourceFileDefaultLibrary(sf) &&
    !isKnownLibName(sf.fileName) &&
    !(skipped === "of-javascript" && isInJavaScriptFile(sf));
  const judged = program.getSourceFiles().filter(isJudged);
  if (judged.length > 0) programTypeChecker(program); // before the first check, which asks the same checker
  for (const sf of judged) {
    out.push(...program.getSemanticDiagnostics(sf));
  }
  return out;
}

/** Pre-parsed lib SourceFiles — cached to avoid re-parsing on every compile */
const LIB_SOURCE_FILES = new Map<string, ts.SourceFile>();

/** Identity of a currently cached compiler library; invalidation revokes old nodes. */
export function isCurrentCompilerLibrarySourceFile(source: ts.SourceFile): boolean {
  if (libraryGlobals(source)) return true;
  for (const current of LIB_SOURCE_FILES.values()) if (current === source) return true;
  return false;
}

export function getLibSourceFile(
  name: string,
  languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
  shadowed: readonly string[] = [],
): ts.SourceFile | undefined {
  const content = getLibSource(name);
  if (content === undefined) return undefined;
  const key = [name, JSON.stringify(languageVersion), ...shadowed].join(":");
  let sf = LIB_SOURCE_FILES.get(key);
  if (!sf) {
    sf = ts.createSourceFile(name, withoutLibTypes(content, shadowed), languageVersion);
    LIB_SOURCE_FILES.set(key, sf);
  }
  return sf;
}

export interface AnalyzeOptions {
  /** Internal name and flow analysis can ask for library globals on demand. */
  indexedGlobals?: boolean;
  /** Allow JavaScript source files (enables allowJs + checkJs in TS compiler) */
  allowJs?: boolean;
  /** Skip semantic diagnostics (faster — checker still answers), or (#9818) only those of JavaScript, which has no types. */
  skipSemanticDiagnostics?: boolean | "of-javascript";
  /** (#8886, #9065) What a graph's parameters and results surely hold; the result's checker types them so. */
  provenTypes?: (
    program: OwnProgram,
    sources: readonly ts.SourceFile[],
    entry: ts.SourceFile,
  ) => readonly ProvenDeclaration[];
  findTypes?: FindTypes; // (#9554) The flow that types a graph's JavaScript files instead of the checker.
  /** (#9018) Declared types do not reach the checker, except where a conversion makes them true (#8930). */
  typesAreHints?: boolean;
  /**
   * Node API emulation (#2603), opt-in via `--emulate node`. Serves a synthetic
   * ambient `process` declaration so the checker resolves the Node globals
   * js2wasm lowers (process.std{in,out,err}, argv, env, exit) without the user
   * installing @types/node — eliminating the repeated TS2580 "Cannot find name
   * 'process'" warnings. Type-level only; does not change emitted wasm (codegen
   * lowers `process.*` syntactically regardless). Falls back to no injection if
   * the user already declares `process`, so it never creates a dup-identifier error.
   */
  emulateNode?: boolean;
  /** (#10162) Check decorators as TypeScript's older ones. */
  experimentalDecorators?: boolean;
  /**
   * Host environment scoping the AMBIENT global surface (#2528/#2645), unified
   * under `--target {web,node,deno}` (#2736; `--platform` is a deprecated
   * alias). Orthogonal to the backend `target` (`gc`/`wasi`/…): this selects
   * which globals are in scope at type-check time.
   *
   *   - `"web"`         → the DOM ambient surface (`window`, `document`, DOM
   *                       types). Byte-identical to the historical default.
   *   - `"node"`/`"deno"` → the DOM-free ambient surface (DOM-only globals are
   *                       NOT in scope, so `window.stop` is a clear type error)
   *                       AND implies the Node-emulation injection path
   *                       (`emulateNode`), so `process` & friends type-check
   *                       without @types/node. (Real `@types/node`/Deno-lib
   *                       loading is a later #2698 slice; `deno` currently routes
   *                       through the same node-emulation/no-DOM surface.)
   *   - `"none"`        → (#8467) the surface of a realm without a host: ECMAScript's
   *                       globals and `console`. A DOM name (`name`, `closed`,
   *                       `status`) then has only the program's own declaration.
   *
   * `undefined` (unset) preserves today's behaviour exactly: the DOM composite
   * is loaded and `emulateNode` is driven solely by its own option. This keeps
   * the common (web/test262) path byte-neutral. See `buildNodeEnvDtsForSource`
   * + the `emulateNode ||= platform ∈ {node,deno}` composition in #2645/#2736.
   */
  platform?: "web" | "node" | "deno" | "none";
  /**
   * (#743) Source text of the entry's sibling `.d.ts` declaration file, added
   * to the Program as an extra root under the synthetic name
   * `DTS_ENTRY_DECLS_NAME` so exported-entrypoint parameter seeds can be
   * collected from checker-owned declarations. The extra root contributes NO
   * user-visible diagnostics (its own diagnostics are filtered — a shipped
   * declaration file must never block compiling the package). Only supplied
   * when `JS2WASM_DTS_ENTRYPOINT_SEEDS` (ON by default since 2026-08-08) has
   * resolved a declaration source;
   * absent → byte-identical behavior.
   */
  entryDeclarationsText?: string;
  /**
   * Force TypeScript GRAMMAR for the parse even when the input file is named
   * `.js`/`.mjs`/`.cjs` (#2752). When the compiler prepends an injected source
   * prelude that is written in TypeScript — currently the `process.stdin`
   * Readable prelude (`src/process-stdin-prelude.ts`), which carries the
   * nullable/union types codegen relies on (`read(size?): string | null`) — the
   * combined unit must be parsed under the TS grammar, or the loose-JS grammar
   * checker hard-rejects the prelude's TS syntax with TS8009/8010/8017 ("X can
   * only be used in TypeScript files") and compilation fails before codegen.
   * This flag flips ONLY the `ScriptKind` (TS vs JS) for the parse; the
   * `isJs`-derived semantics (`strict: false`, `allowJs`+`checkJs`) stay
   * derived from the filename, so the user's `.js` code keeps its lenient
   * checking while the prelude's TS syntax is accepted and its types stay
   * load-bearing. Scoped to the prelude-injection path only — byte-neutral for
   * every program that does not trigger a TS prelude injection.
   */
  forceTsGrammar?: boolean;
  /**
   * (#7667) Parse the program's sources without their JSDoc. In a JavaScript file the checker reads a tag as a type
   * annotation (a parameter's, a result's, a binding's, and through them the contextual type of every value that
   * flows there), which nothing enforces at run time: a caller may pass anything. Without the tag's node the
   * checker, and every syntactic reader of it, sees the unannotated declaration that runs.
   *
   * Only consumed by `analyzeMultiSource`.
   */
  jsDocIsComment?: boolean;
  /** Called for each file before it is bound and after its syntax is checked. Only consumed by `analyzeMultiSource`. */
  prepareSource?: (source: ts.SourceFile, isEntry: boolean) => void;
  /**
   * (#8894) Each of these files is a Module (§16.2), even one that imports and exports nothing: its top level is
   * strict, its bindings are its own, and `await` is a keyword there, so `await /1/` awaits a regular expression.
   *
   * Only consumed by `analyzeMultiSource`.
   */
  moduleGoal?: ReadonlySet<string>;
  /**
   * (#10238) The entry is a Script (§16.1), also where a file imports it: an `import()` of a Script's own file loads the
   * same text once more, as a Module beside it.
   *
   * Only consumed by `analyzeMultiSource`.
   */
  entryIsScript?: boolean;
}

/**
 * #2645/#2736 — resolve the EFFECTIVE node-emulation decision from the two
 * composing inputs: the explicit `emulateNode` option (#2603) and the host axis
 * (`--target node`/`deno`, formerly `--platform`). A node/deno host implies the
 * node-emulation injection path so the ambient global surface and the importable
 * `node:<mod>` capability gate agree on one target model. The per-member
 * `providersFor` gate stays the authority for importable members; this only sets
 * the ambient default.
 */
function resolveEmulateNode(analyzeOptions?: AnalyzeOptions): boolean {
  return (
    analyzeOptions?.emulateNode === true || analyzeOptions?.platform === "node" || analyzeOptions?.platform === "deno"
  );
}

/**
 * #2528/#2736 — select the default-lib composite name for the chosen host. Unset
 * host → the historical DOM composite (byte-neutral). `--target node`/`deno`
 * drops the DOM ambient surface; `--target web` keeps it explicitly.
 */
export function defaultLibNameForPlatform(analyzeOptions?: AnalyzeOptions): string {
  if (analyzeOptions?.platform === "none") return HOSTLESS_LIB_NAME;
  return analyzeOptions?.platform === "node" || analyzeOptions?.platform === "deno" ? DOM_FREE_LIB_NAME : DOM_LIB_NAME;
}

// #2603 / #2624: Node API emulation surface, injected when `--emulate node`
// (or the `node:`-import auto-detect) is on. Served as a synthetic root .d.ts so
// the checker resolves the emulated Node globals/modules (no TS2580 / TS2307)
// without the user installing @types/node. Type-level only — codegen lowers
// `process.*` and the IO calls syntactically regardless of this file.
//
// #2624 makes the injection **import-scoped, not blanket**: the .d.ts is built
// DYNAMICALLY from the source (see `buildNodeEnvDts`) so it declares ONLY the
// Node surface the program actually touches. A `node:fs`-only program does NOT
// get an ambient `process` global; a bare `process` reference does NOT pull in
// unrelated `node:*` module typings. This keeps the injected surface minimal
// (goal: "type-checks, no TS2580/TS2307", nothing more) and mirrors the
// per-module runtime-shim design (one shim per imported module).
const NODE_ENV_DTS_NAME = "__js2wasm_node_env.d.ts";

// The `process` member surface that node-fs-api.ts actually lowers. Shared
// between the bare ambient global (`declare var process`) and a `node:process`
// default/namespace/named import.
const PROCESS_INTERFACE_DECLS = `interface NodeJS_WritableStream {
  write(chunk: Uint8Array | ArrayBuffer | string): boolean;
  once(event: string, listener: (...args: any[]) => void): void;
}
interface NodeJS_ReadableStream {
  read(buffer?: Uint8Array, offset?: number): number;
}
interface NodeJS_Process {
  readonly argv: string[];
  readonly env: Record<string, string | undefined>;
  readonly platform: string;
  exit(code?: number): never;
  readonly stdin: NodeJS_ReadableStream;
  readonly stdout: NodeJS_WritableStream;
  readonly stderr: NodeJS_WritableStream;
}`;

// #1044 / #1793 — the global `Buffer` ambient surface. `Buffer` is a Node
// GLOBAL (not just an export of `require("buffer")`); #1793 registered it in
// BUILTIN_CLASS_NAMES so `Buffer.from` / `alloc` / `concat` and the prototype
// methods lower syntactically in codegen regardless of typing. But WITHOUT an
// ambient declaration the checker emits a spurious "Cannot find name 'Buffer'"
// (TS2304/TS2580) for the common global form under `--emulate node`. This
// injection (gated behind `--emulate node`, like `process`/`Deno` — so the
// common web/test262 path stays byte-neutral) silences that diagnostic and
// lets `Buffer.*` type-check as a Uint8Array subtype. Covers the #1793 Tier 0
// surface (utf-8 + byte-array); the full encoding matrix is a follow-up.
const BUFFER_INTERFACE_DECLS = `interface Buffer extends Uint8Array {
  toString(encoding?: string, start?: number, end?: number): string;
  write(str: string, encoding?: string): number;
  equals(other: Uint8Array): boolean;
  readUInt8(offset?: number): number;
  readUInt16LE(offset?: number): number;
  readUInt16BE(offset?: number): number;
  readUInt32LE(offset?: number): number;
  readUInt32BE(offset?: number): number;
  writeUInt8(value: number, offset?: number): number;
}
interface BufferConstructor {
  from(str: string, encoding?: string): Buffer;
  from(data: ArrayLike<number> | ArrayBufferLike): Buffer;
  from(data: Uint8Array): Buffer;
  concat(list: readonly Uint8Array[], totalLength?: number): Buffer;
  alloc(size: number, fill?: string | number, encoding?: string): Buffer;
  allocUnsafe(size: number): Buffer;
  isBuffer(obj: unknown): boolean;
  byteLength(str: string, encoding?: string): number;
}`;

interface NodeEmuUsage {
  /** node:<mod> -> set of imported member names ("" sentinel = default/namespace import). */
  modules: Map<string, Set<string>>;
  /** A bare global `process` is referenced (NOT via a `node:process` import). */
  bareProcess: boolean;
  /** A bare global `Buffer` is referenced (NOT bound by an import). */
  bareBuffer: boolean;
  /** Node's legacy `global` alias is referenced. */
  bareGlobal: boolean;
}

/**
 * Scan the source for the Node surface it touches: `import … from "node:<mod>"`
 * (named / default / namespace), `require("node:<mod>")`, plus a bare global
 * `process` reference. Cheap — a single `ts.createSourceFile` parse, no
 * type-checking. The result drives the import-scoped .d.ts in `buildNodeEnvDts`.
 */
function scanNodeEmuUsage(source: string, scriptKind: ts.ScriptKind): NodeEmuUsage {
  const modules = new Map<string, Set<string>>();
  let importsNodeProcess = false;
  // #1044 — a local `Buffer` binding from ANY import (`import { Buffer } from
  // "node:buffer"`, a default/namespace named `Buffer`, etc.) means `Buffer`
  // is the import symbol, not the ambient global — suppress the global inject.
  let bindsBufferLocal = false;

  const sf = ts.createSourceFile("__scan__.ts", source, ts.ScriptTarget.Latest, /*setParentNodes*/ true, scriptKind);

  const recordModule = (mod: string, members: Iterable<string>): void => {
    let set = modules.get(mod);
    if (!set) {
      set = new Set<string>();
      modules.set(mod, set);
    }
    for (const m of members) set.add(m);
  };

  // 1. `import … from "node:<mod>"` (named / default / namespace).
  // 2. `import "node:<mod>"` (side-effect; record the module, no members).
  // 3. `require("node:<mod>")` (CommonJS — record the module, members unknown).
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      // #1044 — record a local `Buffer` binding from ANY module (node: or bare).
      const importClause = node.importClause;
      if (importClause) {
        if (importClause.name?.text === "Buffer") bindsBufferLocal = true;
        if (importClause.namedBindings) {
          if (ts.isNamespaceImport(importClause.namedBindings)) {
            if (importClause.namedBindings.name.text === "Buffer") bindsBufferLocal = true;
          } else {
            for (const el of importClause.namedBindings.elements) {
              if (el.name.text === "Buffer") bindsBufferLocal = true;
            }
          }
        }
      }
      if (spec.startsWith("node:")) {
        const members: string[] = [];
        const clause = node.importClause;
        if (clause) {
          // default import: `import fs from "node:fs"`
          if (clause.name) members.push("");
          if (clause.namedBindings) {
            if (ts.isNamespaceImport(clause.namedBindings)) {
              // `import * as fs from "node:fs"` — namespace; whole module surface.
              members.push("");
            } else {
              // `import { a, b as c } from "node:fs"` — record the LOCAL names.
              for (const el of clause.namedBindings.elements) members.push(el.name.text);
            }
          }
        }
        if (spec === "node:process") importsNodeProcess = true;
        recordModule(spec, members);
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text.startsWith("node:")
    ) {
      const spec = node.arguments[0].text;
      if (spec === "node:process") importsNodeProcess = true;
      recordModule(spec, [""]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  // A bare global `process` reference: we approximate "referenced" by a regex on
  // the source, unless the program imports `node:process` (in which case
  // `process` is the import binding, not the global). A precise binding analysis
  // is overkill for a type-level emulation hint, and the dup-identifier fallback
  // covers any user that declares its own `process`.
  const bareProcess = !importsNodeProcess && /\bprocess\b/.test(source);

  // #1044 — a bare global `Buffer` reference (NOT bound by an import). `Buffer`
  // is lowered syntactically in codegen (#1793) regardless of typing; the
  // ambient declaration only silences the "Cannot find name 'Buffer'"
  // diagnostic. Same regex-approximation + dup-identifier fallback as `process`.
  const bareBuffer = !bindsBufferLocal && /\bBuffer\b/.test(source);

  // #3995 — Node exposes `global` as a legacy alias of `globalThis`. Keep the
  // ambient declaration import-scoped like process/Buffer so unrelated source
  // does not gain another synthetic root.
  const bareGlobal = /\bglobal\b/.test(source);

  return { modules, bareProcess, bareBuffer, bareGlobal };
}

/**
 * Build the import-scoped Node emulation `.d.ts` for `source`. Declares ONLY the
 * surface the program touches:
 *   - bare global `process` → the `process` interfaces + `declare var process`;
 *   - `import … from "node:process"` → the `process` interfaces + a typed
 *     `node:process` module (export-assignment of the process value);
 *   - other `node:<mod>` imports → a permissive `declare module` declaring just
 *     the imported member names (`export const <name>: any`) + a default, so
 *     they type-check.
 * Returns `undefined` when there's nothing to inject (no Node surface touched),
 * so the caller can skip injection entirely (no empty synthetic root).
 */
function buildNodeEnvDts(usage: NodeEmuUsage): string | undefined {
  const parts: string[] = [];
  let processInterfacesEmitted = false;

  const emitProcessInterfaces = (): void => {
    if (!processInterfacesEmitted) {
      parts.push(PROCESS_INTERFACE_DECLS);
      processInterfacesEmitted = true;
    }
  };

  // Bare ambient global `process`.
  if (usage.bareProcess) {
    emitProcessInterfaces();
    parts.push(`declare var process: NodeJS_Process;`);
  }

  // #1044 — bare ambient global `Buffer` (Node global, lowered syntactically by
  // #1793). Silences the "Cannot find name 'Buffer'" diagnostic and types
  // `Buffer.*` as a Uint8Array subtype under `--emulate node`.
  if (usage.bareBuffer) {
    parts.push(BUFFER_INTERFACE_DECLS);
    parts.push(`declare var Buffer: BufferConstructor;`);
  }

  if (usage.bareGlobal) {
    parts.push(`declare var global: typeof globalThis;`);
  }

  // `node:<mod>` modules, each scoped to its imported members.
  for (const [mod, members] of usage.modules) {
    if (mod === "node:process") {
      emitProcessInterfaces();
      // Default / namespace / named import of the process module. We expose the
      // `NodeJS_Process` value as BOTH a default export and named re-exports of
      // its members, so `import process from "node:process"`, `import * as
      // process`, and `import { stdout } from "node:process"` all resolve under
      // the checker's ESNext module mode (no `esModuleInterop` needed).
      const lines: string[] = [`declare module "node:process" {`, `  const process: NodeJS_Process;`];
      lines.push(`  export default process;`);
      lines.push(`  export const argv: string[];`);
      lines.push(`  export const env: Record<string, string | undefined>;`);
      lines.push(`  export const platform: string;`);
      lines.push(`  export function exit(code?: number): never;`);
      lines.push(`  export const stdin: NodeJS_ReadableStream;`);
      lines.push(`  export const stdout: NodeJS_WritableStream;`);
      lines.push(`  export const stderr: NodeJS_WritableStream;`);
      lines.push(`}`);
      parts.push(lines.join("\n"));
      continue;
    }
    // #1794/#4534 — Keep known Node class exports as real ambient classes in
    // the synthetic graph declaration. The single-source preprocessor has
    // always injected this shape; multi-file projects used to receive only an
    // `export const X: any`, so a class such as jsdom's
    // `VirtualConsole extends EventEmitter` lost its host heritage and its
    // inherited methods. The namespace declaration is collected by codegen;
    // the module re-export preserves the importer's checker type.
    const builtinModuleName = mod.startsWith("node:") ? mod.slice(5) : mod;
    const classNames = [...members].filter((name) => nodeBuiltinClassStub(builtinModuleName, name) !== null);
    if (classNames.length > 0) {
      const emittedStubs = new Set<string>();
      for (const className of classNames) {
        const stub = nodeBuiltinClassStub(builtinModuleName, className);
        if (stub && !emittedStubs.has(stub)) {
          parts.push(stub);
          emittedStubs.add(stub);
        }
      }
      const lines: string[] = [`declare module "${mod}" {`];
      for (const className of classNames) {
        lines.push(`  export const ${className}: typeof ${builtinModuleName}.${className};`);
      }
      lines.push(`}`);
      parts.push(lines.join("\n"));
      continue;
    }

    // #2634 — `node:fs` (and any other capability-mapped `node:<mod>`): drive
    // the importable surface + types from the capability map
    // (`node-capability-map.ts`), which mirrors the REAL `@types/node`
    // signatures — every overload, the precise `NodeJS.ArrayBufferView` buffer
    // type — instead of the old collapsed/approximate hand-roll. Faithful
    // OVERLOADS are bodiless `export function` declarations; those are illegal
    // in a `.ts`/`.js` (non-declaration) file (TS8017) but LEGAL here because
    // this synthetic surface is a `.d.ts`-typed source (NODE_ENV_DTS_NAME ends
    // in `.d.ts`, so `isDeclarationFile` is true). The user's import site only
    // *references* the names, so TS8017 never fires there (#2631 / #1768
    // transpiled-host case stays green — verified by the allowJs `.js` host
    // test). Any imported member outside the map stays permissive `any`.
    const capLines = buildModuleDecls(mod, members);
    if (capLines) {
      const named = [...members].filter((m) => m !== "");
      const hasDefaultOrNs = members.has("");
      const lines: string[] = [`declare module "${mod}" {`, ...capLines];
      if (hasDefaultOrNs || named.length === 0) {
        lines.push(`  const _default: any;`);
        lines.push(`  export default _default;`);
      }
      lines.push(`}`);
      parts.push(lines.join("\n"));
      continue;
    }
    // Other modules: permissive, just enough that the imported names resolve.
    const named = [...members].filter((m) => m !== "");
    const hasDefaultOrNs = members.has("");
    const lines: string[] = [`declare module "${mod}" {`];
    for (const name of named) lines.push(`  export const ${name}: any;`);
    if (hasDefaultOrNs || named.length === 0) {
      // Default/namespace import, or a side-effect/require import: give the whole
      // module an `any` shape so `import fs from "node:fs"` / `import * as fs`
      // resolve without enumerating members.
      lines.push(`  const _default: any;`);
      lines.push(`  export default _default;`);
    }
    lines.push(`}`);
    parts.push(lines.join("\n"));
  }

  if (parts.length === 0) return undefined;
  return parts.join("\n") + "\n";
}

/**
 * #2624 — compose `scanNodeEmuUsage` + `buildNodeEnvDts` for a source. Exported
 * so tests can assert the EXACT import-scoped surface that emulation injects
 * (e.g. that a `node:fs`-only program does not declare the `process` global).
 * Returns `undefined` when the program touches no Node surface.
 */
export function buildNodeEnvDtsForSource(
  source: string,
  scriptKind: ts.ScriptKind = ts.ScriptKind.TS,
): string | undefined {
  return buildNodeEnvDts(scanNodeEmuUsage(source, scriptKind));
}

/** Diagnostic codes for a duplicate `process` declaration (user declared it themselves). */
const DUP_IDENTIFIER_CODES = new Set([
  2300, // Duplicate identifier 'X'
  2403, // Subsequent variable declarations must have the same type
  2451, // Cannot redeclare block-scoped variable 'X'
]);

function diagnosticMentionsInjectedGlobal(d: ts.Diagnostic): boolean {
  const text = typeof d.messageText === "string" ? d.messageText : d.messageText.messageText;
  // A dup-identifier on any injected ambient global (`process`, `Deno`, or
  // `Buffer`) means the user declared it themselves — rebuild without the
  // injection.
  return text.includes("'process'") || text.includes("'Deno'") || text.includes("'Buffer'");
}

// #2684 — ambient `Deno` namespace typing, injected import-scoped when the
// source references `Deno`. Declares ONLY the synchronous stdio surface js2wasm
// lowers (`Deno.stdin.readSync` / `Deno.{stdout,stderr}.writeSync`), mirroring the
// bare-`process` injection in buildNodeEnvDts. Type-level only — codegen lowers
// the member-call shape syntactically regardless (deno-api.ts). Faithful Deno
// signatures: `readSync` returns `number | null` (null at EOF); `writeSync`
// returns `number` (bytes written). Injected independently of `--emulate node`
// (Deno is its own runtime; a Deno program should not need the Node flag).
const DENO_STDIO_DECLS = `interface Deno_ReaderSync {
  readSync(p: Uint8Array): number | null;
}
interface Deno_WriterSync {
  writeSync(p: Uint8Array): number;
}
declare namespace Deno {
  const stdin: Deno_ReaderSync;
  const stdout: Deno_WriterSync;
  const stderr: Deno_WriterSync;
}
`;

/**
 * #2684 — build the import-scoped ambient `Deno` `.d.ts` for `source`, or
 * `undefined` when the program does not reference `Deno`. The reference is
 * approximated by a word-boundary regex, exactly like the bare-`process`
 * detection in `scanNodeEmuUsage`; a user that declares its own `Deno` triggers
 * the dup-identifier rebuild-without-injection fallback.
 */
export function buildDenoEnvDtsForSource(source: string): string | undefined {
  return /\bDeno\b/.test(source) ? DENO_STDIO_DECLS : undefined;
}

/** The `Deno` stdio streams js2wasm natively lowers (deno-api.ts). */
const DENO_STDIO_STREAMS = new Set(["stdin", "stdout", "stderr"]);

/**
 * #2815 — js2wasm natively recognizes the ambient `Deno.{stdin,stdout,stderr}`
 * synchronous-stdio surface and lowers it to WASI fd IO (src/codegen/deno-api.ts),
 * so the checker's TS2304 "Cannot find name 'Deno'" on that recognized shape is
 * pure noise — the same class as the `process` TS2580 that loopdive/js2wasm#389 asked
 * about (downgraded in #1951/#2603) and the ambient `Deno` d.ts the single-source
 * path injects (#2684). The multi-file paths (analyzeMultiSource)
 * don't inject that d.ts, so the warning still leaks for a real Deno program that
 * imports a shared core (the reporter's exact case).
 *
 * Returns true ONLY when the flagged `Deno` identifier is the root object of a
 * recognized `Deno.{stdin,stdout,stderr}` property access — so a genuinely-unknown
 * reference (a bare `Deno`, or `Deno.notAThing`) still surfaces its TS2304. This
 * is the scoped suppression #2815 asks for, NOT a blanket identifier silence.
 */
function isRecognizedDenoStdioNotFound(diag: ts.Diagnostic): boolean {
  if (diag.code !== 2304) return false;
  const text = typeof diag.messageText === "string" ? diag.messageText : diag.messageText.messageText;
  if (!text.includes("'Deno'")) return false;
  const sf = diag.file;
  if (!sf || diag.start === undefined) return false;
  const node = innermostNode(sf, diag.start);
  if (!node || !ts.isIdentifier(node) || node.text !== "Deno") return false;
  const parent = node.parent;
  return (
    parent !== undefined &&
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === node &&
    DENO_STDIO_STREAMS.has(parent.name.text)
  );
}

/**
 * #2815 — drop the benign TS2304 "Cannot find name 'Deno'" diagnostics that flag
 * the natively-lowered `Deno.{stdin,stdout,stderr}` stdio surface. Used by the
 * multi-file analyze paths, which (unlike the single-source path, #2684) do not
 * inject the ambient `Deno` d.ts. Path-agnostic and precisely scoped via
 * `isRecognizedDenoStdioNotFound`; leaves every other diagnostic untouched.
 */
export function filterRecognizedDenoStdioDiagnostics(diagnostics: ts.Diagnostic[]): ts.Diagnostic[] {
  if (!diagnostics.some(isRecognizedDenoStdioNotFound)) return diagnostics;
  return diagnostics.filter((d) => !isRecognizedDenoStdioNotFound(d));
}

/**
 * Parse and type-check a TS or JS source file.
 * In-memory CompilerHost – no filesystem needed.
 */
export function analyzeSource(source: string, fileName = "input.ts", analyzeOptions?: AnalyzeOptions): TypedAST {
  const ext = fileName.match(/\.(tsx|jsx|ts|js|mjs|cjs)$/)?.[1] ?? "ts";
  const isJsx = ext === "tsx" || ext === "jsx";
  const isJs = ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs";
  // #2752 — when a TS source prelude was injected ahead of a `.js`-named user
  // file, force the TS grammar for the parse so the prelude's TS syntax
  // (type annotations, `private`, signature declarations) is not rejected with
  // TS8009/8010/8017. This overrides ONLY the ScriptKind; `isJs` (and thus the
  // `strict: false` + `allowJs`/`checkJs` semantics below) stay derived from
  // the filename, so the user's `.js` code keeps its lenient checking.
  const scriptKind = analyzeOptions?.forceTsGrammar
    ? ts.ScriptKind.TS
    : ext === "tsx"
      ? ts.ScriptKind.TSX
      : ext === "jsx"
        ? ts.ScriptKind.JSX
        : isJs
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
  const useAllowJs = isJs || analyzeOptions?.allowJs === true;

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    // (#2750) Also for a single `.js` file, as `analyzeMultiSource` has it.
    strict: true,
    // `strictNullChecks` is already implied by `strict: true`; kept explicit as
    // the soundness-critical guard the #2748 C fix established (a `T|null`
    // collapse changes the Wasm value-representation and folds null/undefined
    // guards — the #2748 infinite-loop miscompile).
    strictNullChecks: true,
    // BOUNDARY (#2750 Prong 1): `noImplicitAny` stays OFF for `.js` — rejecting
    // untyped JS is NOT the goal; the dynamic/`any`/externref path handles it.
    // This override MUST come after `strict: true` (which would enable it).
    noImplicitAny: false,
    noEmit: true,
    // Enable JSX parsing for .tsx/.jsx files. ReactJSX desugars JSX to
    // _jsx(tag, props) calls before codegen sees the AST — existing
    // call-expression codegen handles them as extern calls. See #1531.
    ...(isJsx ? { jsx: ts.JsxEmit.ReactJSX } : {}),
  };

  // #2624: when emulation is on, build the injected Node `.d.ts` DYNAMICALLY from
  // the source so it declares only the Node surface the program touches (see
  // `buildNodeEnvDts`). If the program touches no Node surface, there is nothing
  // to inject and `injectNodeEnv` stays false (no empty synthetic root).
  // #2645 — `--platform node` implies emulation, so the ambient surface and the
  // capability gate share one target model (see `resolveEmulateNode`).
  // A concrete `node:` import is itself sufficient evidence that the source
  // needs the import-scoped Node declarations. This mirrors the single-file
  // preprocessor's auto-detection and is especially important for multi-file
  // CJS graphs, whose rewritten imports otherwise reach codegen without the
  // typed extern-class stubs.
  const emulateNode = resolveEmulateNode(analyzeOptions) || /\bnode:[A-Za-z0-9_./-]+\b/.test(source);
  const nodeEnvDtsSource = emulateNode ? buildNodeEnvDtsForSource(source, scriptKind) : undefined;
  // #2684 — the ambient `Deno` typing is injected independently of `--emulate
  // node` (Deno is its own runtime). Both synthetic surfaces share the single
  // NODE_ENV_DTS_NAME root; concatenate whichever the source touches.
  const denoEnvDtsSource = buildDenoEnvDtsForSource(source);
  const nodeEnvDtsCombined =
    nodeEnvDtsSource !== undefined || denoEnvDtsSource !== undefined
      ? (nodeEnvDtsSource ?? "") + (denoEnvDtsSource ?? "")
      : undefined;
  const injectNodeEnv = nodeEnvDtsCombined !== undefined;

  // #2528 — pick the ambient lib composite for the chosen platform. Unset
  // platform → the DOM composite (byte-neutral with today); `--platform node`
  // drops the DOM ambient surface.
  const defaultLibName = defaultLibNameForPlatform(analyzeOptions);

  // (#743) Optional extra root: the entry's shipped sibling `.d.ts` (flag-gated
  // upstream — undefined means byte-identical behavior). See AnalyzeOptions.
  const entryDeclsText = analyzeOptions?.entryDeclarationsText;
  // #6651 V12 — a `.js` entry has no static types: the checker must not infer a
  // collection's key/value/element type from its constructor arguments.
  const injectJsCollections = isJs;

  const compilerHost: ts.CompilerHost = {
    getSourceFile(name, languageVersion) {
      if (name === fileName) {
        return parseUserSource(name, source, languageVersion, true, scriptKind);
      }
      if (injectNodeEnv && name === NODE_ENV_DTS_NAME) {
        return ts.createSourceFile(name, nodeEnvDtsCombined, languageVersion, true, ts.ScriptKind.TS);
      }
      if (entryDeclsText !== undefined && name === DTS_ENTRY_DECLS_NAME) {
        return ts.createSourceFile(name, entryDeclsText, languageVersion, true, ts.ScriptKind.TS);
      }
      if (injectJsCollections && name === JS_COLLECTION_INFERENCE_DTS_NAME) {
        return jsCollectionInferenceSourceFile(languageVersion);
      }
      return getLibSourceFile(name, languageVersion);
    },
    getDefaultLibFileName: () => defaultLibName,
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) =>
      name === fileName ||
      (injectNodeEnv && name === NODE_ENV_DTS_NAME) ||
      (entryDeclsText !== undefined && name === DTS_ENTRY_DECLS_NAME) ||
      (injectJsCollections && name === JS_COLLECTION_INFERENCE_DTS_NAME) ||
      isKnownLibName(name),
    readFile: () => undefined,
    getDirectories: () => [],
    directoryExists: () => true,
  };

  if (useAllowJs) {
    compilerOptions.allowJs = true;
    compilerOptions.checkJs = true;
  }

  // Build the program. When Node emulation is on (#2603/#2624) add the
  // import-scoped synthetic Node `.d.ts` as an extra root so the checker resolves
  // the emulated Node globals/modules. If the user already declares `process`,
  // that injection collides — detect the duplicate-identifier diagnostic and
  // rebuild without it, so we never turn a benign warning into a hard error.
  function buildProgram(withNodeEnv: boolean) {
    const rootNames = withNodeEnv ? [fileName, NODE_ENV_DTS_NAME] : [fileName];
    if (entryDeclsText !== undefined) rootNames.push(DTS_ENTRY_DECLS_NAME);
    if (injectJsCollections) rootNames.push(JS_COLLECTION_INFERENCE_DTS_NAME);
    const prog = createProgram(rootNames, compilerOptions, compilerHost);
    // (#743) The shipped declaration root's own diagnostics never surface: it
    // exists purely as a seed source and must not block compiling the package.
    const dropEntryDecls = (diags: readonly ts.Diagnostic[]): readonly ts.Diagnostic[] =>
      entryDeclsText === undefined ? diags : diags.filter((d) => d.file?.fileName !== DTS_ENTRY_DECLS_NAME);
    const syn = dropEntryDecls(prog.getSyntacticDiagnostics());
    const sem = dropEntryDecls(getUserSemanticDiagnostics(prog, analyzeOptions));
    return { prog, syn, sem };
  }

  let { prog: program, syn: syntacticDiagnostics, sem: semanticDiagnostics } = buildProgram(injectNodeEnv);

  if (
    injectNodeEnv &&
    semanticDiagnostics.some((d) => DUP_IDENTIFIER_CODES.has(d.code) && diagnosticMentionsInjectedGlobal(d))
  ) {
    ({ prog: program, syn: syntacticDiagnostics, sem: semanticDiagnostics } = buildProgram(false));
  }

  const diagnostics = [...syntacticDiagnostics, ...semanticDiagnostics];

  return {
    sourceFile: program.getSourceFile(fileName)!,
    checker: programTypeChecker(program),
    program,
    diagnostics,
    syntacticDiagnostics: syntacticDiagnostics as readonly ts.Diagnostic[],
  };
}

/** Result of multi-file analysis */
export interface MultiTypedAST {
  /** All user source files (in dependency order, entry file last) */
  sourceFiles: ts.SourceFile[];
  /** The entry source file */
  entryFile: ts.SourceFile;
  /** What the names mean. It knows no proven type, so it is there before the program is analyzed for them. */
  readonly names: ts.TypeChecker;
  readonly checker: ts.TypeChecker;
  readonly program: SourceProgram;
  diagnostics: ts.Diagnostic[];
  syntacticDiagnostics: readonly ts.Diagnostic[];
  /** (#8930) Where the source uses a fixed-width number type that cannot be given to it. */
  fixedWidthRefusals?: readonly ts.Diagnostic[];
}

/** `ast` with the given diagnostics. Unlike a spread, it does not ask for the types, which takes minutes for 5 MB. */
export const withDiagnostics = (
  ast: MultiTypedAST,
  given: Partial<Pick<MultiTypedAST, "diagnostics" | "syntacticDiagnostics">>,
): MultiTypedAST =>
  Object.defineProperties({} as MultiTypedAST, {
    ...Object.getOwnPropertyDescriptors(ast),
    ...Object.getOwnPropertyDescriptors(given),
  });

/**
 * Parse and type-check multiple TS source files.
 * In-memory CompilerHost — no filesystem needed.
 * The TypeScript compiler handles cross-file imports natively.
 */
export function analyzeMultiSource(
  files: Record<string, string>,
  entryFile: string,
  /** Optional mapping from bare specifiers to file keys (e.g. { "lodash": "lodash/index.ts" }) */
  specifierMap?: Record<string, string>,
  /** Compiler options (allowJs, skipSemanticDiagnostics, ...) */
  analyzeOptions?: AnalyzeOptions,
  /** Exact per-importer edges captured by compileProject's filesystem resolver. */
  projectResolutions?: ProjectModuleResolutions,
): MultiTypedAST {
  const normalizedFiles = new Map<string, string>();
  for (const [name, content] of Object.entries(files)) {
    normalizedFiles.set(normalizeMultiFileName(name), content);
  }

  // Multi-file package graphs retain their real Node import declarations.
  // Give the checker the same import-scoped ambient module surface as the
  // single-file path while codegen passes those modules through to the Node
  // host. Building once from the joined graph avoids duplicate ambient
  // declarations when many dependencies import the same builtin (#3654).
  const normalizedSourceText = Array.from(normalizedFiles.values()).join("\n");
  const emulateNode = resolveEmulateNode(analyzeOptions) || /\bnode:[A-Za-z0-9_./-]+\b/.test(normalizedSourceText);
  if (emulateNode) {
    const nodeEnvDts = buildNodeEnvDtsForSource(normalizedSourceText, ts.ScriptKind.JS);
    if (nodeEnvDts !== undefined) {
      normalizedFiles.set(NODE_ENV_DTS_NAME, nodeEnvDts);
    }
  }

  const moduleGoal = analyzeOptions?.moduleGoal;
  const normalizedEntry = normalizeMultiFileName(entryFile);
  const rootNames = Array.from(normalizedFiles.keys());

  const bareSpecifierLookup = buildBareSpecifierLookup(normalizedFiles, specifierMap);
  const projectResolutionLookup = buildProjectModuleResolutionLookup(projectResolutions);
  const resolve = multiFileResolver(normalizedFiles, bareSpecifierLookup, projectResolutionLookup);

  // Asked only for a file without an import or export.
  let imported: ReadonlySet<string> | undefined;
  const isImported = (name: string): boolean =>
    !(analyzeOptions?.entryIsScript && name === normalizedEntry) &&
    (imported ??= importedFileNames(normalizedFiles, bareSpecifierLookup, projectResolutionLookup)).has(name);

  const jsDocParsingMode = analyzeOptions?.jsDocIsComment ? ts.JSDocParsingMode.ParseNone : undefined;
  const defaultLib = defaultLibNameForPlatform(analyzeOptions);
  const shadowed = shadowedLibTypes(normalizedFiles, multiFileScriptKind, defaultLib, getLibSource);
  const indexed =
    analyzeOptions?.indexedGlobals &&
    analyzeOptions.findTypes &&
    !shadowed.length &&
    (analyzeOptions.skipSemanticDiagnostics === true ||
      (analyzeOptions.skipSemanticDiagnostics === "of-javascript" &&
        rootNames.every((name) => multiFileScriptKind(name) === ts.ScriptKind.JS)));
  const compilerHost: ts.CompilerHost = {
    // createProgram forwards this into the options each source is parsed with.
    jsDocParsingMode,
    getSourceFile(name, languageVersion) {
      const userContent = normalizedFiles.get(name);
      if (userContent !== undefined) {
        const parse = (goal: typeof languageVersion) =>
          parseUserSource(name, userContent, goal, true, multiFileScriptKind(name));
        const source = parse(moduleGoal?.has(name) ? asModule(languageVersion) : languageVersion);
        const lacksGoal = !ts.isExternalModule(source) && isImported(name);
        return separateDefaultExport(lacksGoal ? parse(asModule(languageVersion)) : source);
      }
      if (indexed && name === defaultLib) {
        const library = indexedLibrary(name, languageVersion, compilerOptions);
        if (library) return library;
      }
      return getLibSourceFile(name, languageVersion, shadowed);
    },
    // #2528 — select the DOM-free composite under `--platform node`.
    getDefaultLibFileName: () => defaultLib,
    writeFile: () => {},
    getCurrentDirectory: () => "",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) => normalizedFiles.has(name) || isKnownLibName(name),
    readFile: (name) => normalizedFiles.get(name),
    getDirectories: () => [],
    directoryExists: () => true,
    resolveModuleNameLiterals(moduleLiterals, containingFile) {
      return moduleLiterals.map((literal) => ({
        resolvedModule: resolve(literal, containingFile),
      }));
    },
  };

  const hasJsxFile = rootNames.some((n) => n.endsWith(".tsx") || n.endsWith(".jsx"));
  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noImplicitAny: false,
    noEmit: true,
    ...(analyzeOptions?.experimentalDecorators ? { experimentalDecorators: true } : {}),
    // Enable JSX parsing when any input file is .tsx/.jsx (#1531).
    ...(hasJsxFile ? { jsx: ts.JsxEmit.ReactJSX } : {}),
  };
  if (analyzeOptions?.allowJs) {
    compilerOptions.allowJs = true;
    compilerOptions.checkJs = true;
  }

  const written = sourceProgram(rootNames, compilerOptions, compilerHost);

  const syntacticDiagnostics = written.getSyntacticDiagnostics();
  // The program's files, not the root names: TypeScript leaves a `.js` root out without `allowJs` (#8717).
  const prepare = (source: ts.SourceFile): ts.SourceFile => {
    analyzeOptions?.prepareSource?.(source, source.fileName === normalizedEntry);
    return source;
  };
  written.getSourceFiles().forEach(prepare);
  const semanticDiagnostics = getUserSemanticDiagnostics(written, analyzeOptions);
  // #2815 — drop the benign "Cannot find name 'Deno'" on the natively-lowered
  // Deno stdio surface (this path injects no ambient `Deno` d.ts, unlike #2684).
  const diagnostics = filterRecognizedDenoStdioDiagnostics([...syntacticDiagnostics, ...semanticDiagnostics]);
  // A file with a syntax error is not compiled, and its parse has holes.
  const { program, refusals: fixedWidthRefusals } =
    analyzeOptions?.typesAreHints && syntacticDiagnostics.length === 0
      ? withoutTypeHints(
          written,
          normalizedEntry,
          compilerHost,
          ({ fileName, languageVersion }) =>
            prepare(compilerHost.getSourceFile(fileName, { languageVersion, jsDocParsingMode })!),
          analyzeOptions.findTypes,
        )
      : { program: written, refusals: [] };

  const entrySourceFile = program.getSourceFile(normalizedEntry)!;

  const userSourceFiles = inEvaluationOrder(
    program,
    entrySourceFile,
    rootNames.filter((name) => name !== NODE_ENV_DTS_NAME),
    // Program construction resolved these very nodes, including typed modules.
    // Fall back for a specifier absent from that graph (for example an empty name).
    (specifier, importer) => program.moduleOf(specifier)?.fileName ?? resolve(specifier, importer)?.resolvedFileName,
  );

  // The proof is a large part of an analysis, and one that only chooses the texts to compile never asks for it.
  const declared = lazily(() =>
    withDeclaredTypes(
      program,
      compilerHost,
      analyzeOptions?.provenTypes?.(program, userSourceFiles, entrySourceFile) ?? [],
    ),
  );
  const names = lazily(() => ownChecker(program, entrySourceFile));
  const findTypes = analyzeOptions?.findTypes;
  const checker = lazily(() =>
    findTypes ? ownChecker(declared(), entrySourceFile, findTypes) : programTypeChecker(declared()),
  );
  return {
    sourceFiles: userSourceFiles,
    entryFile: entrySourceFile,
    get names() {
      return names();
    },
    get checker() {
      return checker();
    },
    get program() {
      return declared();
    },
    diagnostics,
    syntacticDiagnostics: syntacticDiagnostics as readonly ts.Diagnostic[],
    fixedWidthRefusals,
  };
}

export type { ProjectModuleResolutions } from "./multi-file-paths.js";
