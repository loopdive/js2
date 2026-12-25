// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ITERATOR_BINDING_PREAMBLE, needsIteratorBinding } from "../scripts/test262-iterator-binding.mjs";
import { ts } from "../src/ts-api.js";
import { agentProgramsSource } from "./test262-agent-programs.js";

interface HarnessMeta {
  flags?: string[];
  includes?: string[];
  negative?: unknown;
}

/** What the compiler under test brings, so that the assembly does not stand in for it. */
export interface HarnessRealm {
  /** (#9228) The global `Iterator`, which the ordinary pipeline does not have and the Prepared path does (#8961). */
  readonly hasIterator?: boolean;
}

export interface OriginalHarnessVariant {
  source: string;
  bodyLineOffset: number;
  strict: boolean;
}

export interface OriginalHarnessAssembly {
  /** (#6463) Set when the strict rerun was elided because the body is strict-neutral. */
  strictRerunSkipped?: "strict-neutral";
  primary: OriginalHarnessVariant;
  strictRerun?: OriginalHarnessVariant;
  async: boolean;
  raw: boolean;
}

/**
 * (#3461) Split assembly for the FAST native-harness oracle (host lane only).
 * Unlike {@link OriginalHarnessVariant} — which concatenates `prefix + body`
 * into one `.source` compiled whole — the fast lane runs the harness prefix
 * NATIVELY (once, strict-neutral) in the per-test sandbox and compiles ONLY
 * `bindingShim + body` to wasm. `bodyLineOffset` = `lineCount(bindingShim)` so
 * the worker's body error-line mapping stays exact.
 */
export interface NativeHarnessVariant {
  /** Runtime shim + includes + assert.js + sta.js [+ doneprintHandle]; NO
   *  `"use strict"` directive — the prefix is executed natively and is
   *  strict-neutral, so it is run exactly once for both variants. */
  harnessPrefix: string;
  /** `[ "use strict";\n ] var assert = globalThis.assert; …` — binds ONLY the
   *  harness symbols the body references (see {@link buildBindingShim}). Carries
   *  the strict directive for the strict variant so it is the first statement of
   *  the compiled body unit. */
  bindingShim: string;
  /** Untouched upstream test body. */
  body: string;
  /** Lines in `bindingShim` (the body starts after it in the compiled unit). */
  bodyLineOffset: number;
  strict: boolean;
}

export interface NativeHarnessAssembly {
  /** (#6463) Set when the strict rerun was elided because the body is strict-neutral. */
  strictRerunSkipped?: "strict-neutral";
  primary: NativeHarnessVariant;
  strictRerun?: NativeHarnessVariant;
  async: boolean;
  raw: boolean;
}

/**
 * One literal source file contributing to the Test262 harness prefix. Keeping
 * the ordered parts visible lets the linked-harness inventory derive stable
 * content keys and attribute duplicate declarations without reimplementing the
 * authoritative assembly order.
 */
export interface HarnessSourcePart {
  name: string;
  source: string;
}

/**
 * (#3451) One body-only compilation unit for the future static-link path.
 * `bodySource` deliberately contains no host binding shim: unresolved harness
 * names must eventually become linker symbols, not `globalThis` host accesses.
 */
export interface LinkedHarnessVariant {
  /** Strict directive (when needed) followed by the untouched test body. */
  bodySource: string;
  /** Untouched upstream test body. */
  body: string;
  /** Lines prepended to `body` inside `bodySource`. */
  bodyLineOffset: number;
  strict: boolean;
}

/**
 * (#3451) Deterministic split used by the inventory and, after the linker grows
 * the required shared-realm substrate, by the linked Test262 runner.
 */
export interface LinkedHarnessAssembly {
  /** (#6463) Set when the strict rerun was elided because the body is strict-neutral. */
  strictRerunSkipped?: "strict-neutral";
  /** Strict-neutral, de-duplicated literal harness source compiled once. */
  harnessPrefix: string;
  /** Ordered, pre-dedupe inputs used to build `harnessPrefix`. */
  harnessParts: HarnessSourcePart[];
  primary: LinkedHarnessVariant;
  strictRerun?: LinkedHarnessVariant;
  async: boolean;
  raw: boolean;
}

const PROJECT_ROOT = join(import.meta.dirname ?? ".", "..");
const HARNESS_ROOT = join(PROJECT_ROOT, "test262", "harness");
const RUNTIME_PATH = join(PROJECT_ROOT, "scripts", "test262-fyi-runtime.js");
const AGENT_RUNTIME_PATH = join(PROJECT_ROOT, "tests", "test262-agent-runtime.js");
/** (#9225) The flag `CanBlockIsFalse`, on a host that has the entry (`src/shared/contracts/test262-agent-entries.ts`). */
const CANNOT_BLOCK = "try { __js2wasm_agent_cannot_block(); } catch (error) {}\n";
/** (#9336) What `asyncTest` looks for: a function of a host's harness Script is on the global object, one of a module is not. */
const MODULE_DONE = "globalThis.$DONE = $DONE;\n";
/**
 * (#9365) `$262.AbstractModuleSource`: %AbstractModuleSource% (§28.3), which a program reaches only through the source of
 * a module and no JavaScript module has one, so the host's `$262` alone holds it.
 */
const ABSTRACT_MODULE_SOURCE = `$262.AbstractModuleSource = class AbstractModuleSource {
  constructor() { throw new TypeError("AbstractModuleSource is no constructor"); }
  get [Symbol.toStringTag]() { return undefined; }
};
`;
const sourceCache = new Map<string, string>();

function cachedSource(path: string): string {
  let source = sourceCache.get(path);
  if (source === undefined) {
    source = readFileSync(path, "utf8");
    sourceCache.set(path, source);
  }
  return source;
}

function harnessSource(name: string): string {
  return cachedSource(join(HARNESS_ROOT, name));
}

function lineCount(source: string): number {
  if (source.length === 0) return 0;
  return source.split("\n").length - 1;
}

/**
 * (#3427) De-duplicate TOP-LEVEL `function NAME(...)` declarations across the
 * assembled harness prefix. The authoritative upstream harness (#3370) defines
 * the same helper in more than one include — notably `isPrimitive`, declared by
 * BOTH `testTypedArray.js` and `assert.js` with identical bodies. A real JS
 * engine (which is what test262.fyi runs) tolerates duplicate top-level function
 * declarations under last-wins semantics, so the reference runner is unaffected;
 * but our TypeScript front-end treats two `function isPrimitive` declarations as
 * a hard `Duplicate identifier 'isPrimitive'` compile error at L1 — which failed
 * ~2k TypedArray/Array tests in EACH lane before this fix.
 *
 * Rename every duplicate declaration EXCEPT the last to a dead `NAME$dupK`
 * identifier. This matches JS last-wins exactly (the final declaration is the
 * one all call sites bind to — function declarations hoist, so calls that appear
 * before it still resolve to it), leaves the renamed earlier definitions as
 * harmless unused functions, and — because only the declaration's name token is
 * rewritten (no lines added/removed) — keeps `bodyLineOffset` (`lineCount`)
 * exact so test-body error line mapping is unchanged. Only column-0
 * declarations match (`^`, multiline), so nested/inner functions and named
 * function EXPRESSIONS (`x = function foo(){}`) are never touched, and the
 * untouched test body is deliberately excluded (dedup runs on the prefix only).
 */
function dedupeTopLevelFunctionDeclarations(prefix: string): string {
  const declRe = /^((?:async[ \t]+)?function[ \t]+)([A-Za-z_$][\w$]*)([ \t]*\()/gm;
  const total = new Map<string, number>();
  prefix.replace(declRe, (full, _kw: string, name: string) => {
    total.set(name, (total.get(name) ?? 0) + 1);
    return full;
  });
  const dup = new Set([...total].filter(([, count]) => count > 1).map(([name]) => name));
  if (dup.size === 0) return prefix;
  const seen = new Map<string, number>();
  return prefix.replace(declRe, (full, kw: string, name: string, paren: string) => {
    if (!dup.has(name)) return full;
    const idx = seen.get(name) ?? 0;
    seen.set(name, idx + 1);
    // Keep the LAST declaration (JS last-wins); rename the earlier ones.
    if (idx === total.get(name)! - 1) return full;
    return `${kw}${name}$dup${idx}${paren}`;
  });
}

/**
 * The harness include-concatenation shared by the honest and fast paths, in the
 * order test262.fyi/data/runner/read.js uses: async helper, metadata includes,
 * runtime shim, assert.js, sta.js. Excludes the `"use strict"` directive and the
 * duplicate-declaration dedupe — callers add those (the directive is variant-
 * specific; the honest path dedupes the directive+includes together, which is
 * byte-identical to deduping includes alone since the directive line contains no
 * function declaration).
 *
 * (#4365) A `body` that uses `$262.agent` gets the host's agents: the runtime
 * shim, the agent runtime and the body's agent programs come before the
 * includes, as `atomicsHelper.js` reads `$262.agent` at its top level, which a
 * host's `$262` answers before any script runs.
 */
export function harnessSourceParts(meta: HarnessMeta, async: boolean, body = ""): HarnessSourcePart[] {
  const parts: HarnessSourcePart[] = [];
  if (async) parts.push({ name: "doneprintHandle.js", source: harnessSource("doneprintHandle.js") });
  if (async && meta.flags?.includes("module") && meta.includes?.includes("asyncHelpers.js"))
    parts.push({ name: "__js2wasm_test262_module_done__.js", source: MODULE_DONE });
  const runtime = { name: "__js2wasm_test262_runtime__.js", source: cachedSource(RUNTIME_PATH) };
  const agents = /\$262\.agent\b/.test(body);
  if (agents)
    parts.push(
      runtime,
      { name: "__js2wasm_test262_agents__.js", source: cachedSource(AGENT_RUNTIME_PATH) },
      { name: "__js2wasm_test262_agent_programs__.js", source: agentProgramsSource(body) },
    );
  if (meta.flags?.includes("CanBlockIsFalse"))
    parts.push({ name: "__js2wasm_test262_cannot_block__.js", source: CANNOT_BLOCK });
  for (const include of meta.includes ?? []) {
    parts.push({ name: include, source: harnessSource(include) });
  }
  if (!agents) parts.push(runtime);
  if (/\$262\.AbstractModuleSource\b/.test(body))
    parts.push({ name: "__js2wasm_test262_module_source__.js", source: ABSTRACT_MODULE_SOURCE });
  parts.push({ name: "assert.js", source: harnessSource("assert.js") });
  parts.push({ name: "sta.js", source: harnessSource("sta.js") });
  return parts;
}

function assemblePrefixIncludes(meta: HarnessMeta, async: boolean, body: string): string {
  return harnessSourceParts(meta, async, body)
    .map((part) => part.source)
    .join("");
}

function assembleVariant(
  source: string,
  meta: HarnessMeta,
  strict: boolean,
  raw: boolean,
  async: boolean,
  realm: HarnessRealm,
): OriginalHarnessVariant {
  if (raw) return { source, bodyLineOffset: 0, strict };

  const iteratorBinding = !realm.hasIterator && needsIteratorBinding(source) ? ITERATOR_BINDING_PREAMBLE : "";

  // Keep this order byte-for-byte equivalent to test262.fyi/data/runner/read.js:
  // strict directive, async helper, metadata includes, runtime shim, assert.js,
  // sta.js, any feature-gated local binding, and finally the untouched upstream
  // test body.
  // (#3427) Our TS front-end rejects the upstream harness's duplicate top-level
  // helper declarations (e.g. `isPrimitive` in both testTypedArray.js + assert.js)
  // that a JS engine tolerates last-wins. Rename all-but-last in place (line-count
  // preserving) so bodyLineOffset below stays exact.
  let prefix = dedupeTopLevelFunctionDeclarations(
    (strict ? '"use strict";\n' : "") + assemblePrefixIncludes(meta, async, source) + iteratorBinding,
  );
  // (#4626) A test that DECLARES its own top-level `$262` (harness
  // detachArrayBuffer-host-detachArrayBuffer.js: `var $262 = {
  // detachArrayBuffer() { throw ... } }`) collides with the runtime shim's
  // `var $262 = {...}` — the compiler does not give the duplicate var
  // last-assignment-wins semantics, so the test's override never took effect
  // (its detach shim silently no-op'd; the read even nulled). Rename the SHIM
  // part's `$262` occurrences (same byte length, line-count preserving, so
  // bodyLineOffset stays exact); harness includes and the test body then bind
  // the single remaining `$262` — the test's own, matching a real host where
  // the test shadows the host object.
  if (/\b(?:var|let|const)\s+\$262\b/.test(source)) {
    const shim = cachedSource(RUNTIME_PATH);
    const idx = prefix.indexOf(shim);
    if (idx >= 0) {
      const renamed = shim.replace(/\$262\b/g, () => "$26_");
      prefix = prefix.slice(0, idx) + renamed + prefix.slice(idx + shim.length);
    }
  }
  return {
    source: prefix + source,
    bodyLineOffset: lineCount(prefix),
    strict,
  };
}

/**
 * (#3461) Harness symbols eligible for the native-harness binding shim. In a
 * body-only compile a MEMBER access on an undeclared global — `assert.sameValue`,
 * `verifyProperty(...)`, `Array.prototype.slice` — lowers to
 * `__throw_reference_error(<root>)` because a member-get on an undeclared global
 * does NOT consult the `globalSandbox` bridge (only a BARE reference does). The
 * shim binds `var <name> = globalThis.<name>;` for each referenced root so the
 * member access resolves through the sandbox host object.
 *
 * The set is the worker's `ORIGINAL_HARNESS_SANDBOX_GLOBALS` (built-ins the
 * sandbox re-exposes) ∪ the harness API surface (assert.js / sta.js / include
 * helpers). Binding the built-ins is DELIBERATE: it routes the body's built-in
 * member access through the sandbox's host copy — the spike-proven V8-delegation
 * (`Array.prototype.slice.length` read from the host) that the fast lane bakes
 * into its OWN baseline. `undefined`/`NaN`/`Infinity` are omitted: they are
 * value-only sandbox props (a `var undefined = …` rebind is a strict-mode
 * SyntaxError) already handled by `buildOriginalHarnessSandbox`.
 */
const NATIVE_HARNESS_BINDABLE_GLOBALS: readonly string[] = [
  // Built-in globals re-exposed by the sandbox (mirror of the worker's
  // ORIGINAL_HARNESS_SANDBOX_GLOBALS, minus the value-only NaN/Infinity/undefined).
  "Array",
  "Object",
  "Function",
  "String",
  "Number",
  "Boolean",
  "Symbol",
  "Promise",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Date",
  "RegExp",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "Math",
  "JSON",
  "Reflect",
  // Harness API surface (assert.js / sta.js / include helpers).
  "assert",
  "Test262Error",
  "verifyProperty",
  "verifyEqualTo",
  "verifyWritable",
  "verifyNotWritable",
  "verifyEnumerable",
  "verifyNotEnumerable",
  "verifyConfigurable",
  "verifyNotConfigurable",
  "compareArray",
  "arrayContains",
  "isConstructor",
  "testWithTypedArrayConstructors",
  "assertRelativeDateMs",
  "dataPropertyAttributesAreCorrect",
  "isSameValue",
  "isWritable",
  "$DONE",
  "$ERROR",
  "asyncTest",
  "byteConversionValues",
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * (#3461) Emit `var <name> = globalThis.<name>;` for each bindable harness symbol
 * whose identifier token appears in `body`. Matches identifier tokens only —
 * boundaries reject `[\w$]` neighbours so `$DONE`/`$ERROR` and substrings
 * (`assertFoo`) are handled correctly. A false positive (a name that appears only
 * inside a string/comment) yields a harmless extra `var`; the only real failure
 * mode is a wrongly-OMITTED binding, so matching liberally is the safe bias.
 */
export function buildBindingShim(body: string): string {
  let shim = "";
  for (const name of NATIVE_HARNESS_BINDABLE_GLOBALS) {
    const token = new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`);
    if (token.test(body)) shim += `var ${name} = globalThis.${name};\n`;
  }
  return shim;
}

function assembleNativeVariant(
  source: string,
  meta: HarnessMeta,
  strict: boolean,
  raw: boolean,
  async: boolean,
): NativeHarnessVariant {
  // Raw tests carry no harness — nothing to run natively, nothing to bind. The
  // strict directive (if any) still leads the compiled body unit.
  const harnessPrefix = raw ? "" : dedupeTopLevelFunctionDeclarations(assemblePrefixIncludes(meta, async, source));
  const binds = raw ? "" : buildBindingShim(source);
  const bindingShim = (strict ? '"use strict";\n' : "") + binds;
  return {
    harnessPrefix,
    bindingShim,
    body: source,
    bodyLineOffset: lineCount(bindingShim),
    strict,
  };
}

// ── (#6463) Strict-rerun elision for strict-neutral bodies ─────────────────
//
// Test262 runs every unflagged script twice, sloppy and with a `"use strict"`
// directive prepended. In this runner the rerun is a second FULL compile of the
// harness assembly, so it doubles the dominant cost of every passing test
// (measured 2026-09-10: compile is ~98 % of a test's wall time, the prelude
// ~75 % of the compile). A test that is flagged neither `onlyStrict` nor
// `noStrict` is one whose author asserts identical behaviour in both modes, so
// the rerun's only remaining job is to catch a COMPILER bug in strict-mode
// lowering. Such a bug needs a strict-sensitive construct in the body to act
// on. When the body has none, the strict compile is the sloppy compile with a
// directive in front, and the rerun is skipped.
//
// The scan is deliberately conservative — any construct whose semantics,
// early errors or bindings differ between the modes forces the rerun, and so
// does anything the scanner cannot parse cleanly:
//   - `this` (undefined vs globalThis in plain calls; primitive boxing)
//   - `arguments`, `eval`, `.caller`, `.callee`, `.arguments` (aliasing,
//     direct-eval scoping, poison pills)
//   - `with`, `delete <identifier>`
//   - legacy octal numerics (`010`, `08`) and octal / `\8` `\9` string escapes
//   - identifiers that are reserved words only in strict code
//     (`implements` … `yield`, `let`, `static`)
//   - function declarations in blocks (Annex B web-compat semantics)
//   - assignment / update to an identifier that is declared nowhere in the
//     body or the harness prefix (strict throws ReferenceError, sloppy creates
//     a global)
//   - any negative test (its verdict depends on which phase fails)
// `TEST262_STRICT_RERUN=always` restores the unconditional rerun; the skip
// reason is recorded on the assembly so a row can be audited.

const STRICT_SENSITIVE_IDENTIFIERS = new Set([
  "eval",
  "arguments",
  "implements",
  "interface",
  "let",
  "package",
  "private",
  "protected",
  "public",
  "static",
  "yield",
]);
const STRICT_SENSITIVE_PROPERTIES = new Set(["caller", "callee", "arguments"]);
const LEGACY_OCTAL_ESCAPE = /\\[0-9]/;
const ASSIGNMENT_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

function parseScript(source: string): ts.SourceFile {
  return ts.createSourceFile("test262-body.js", source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
}

function collectBindingNames(name: ts.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(name)) {
    into.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) collectBindingNames(element.name, into);
  }
}

/** Every identifier the source declares, scope-insensitively (conservative). */
function collectDeclaredNames(sf: ts.SourceFile, into: Set<string>): void {
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) {
      collectBindingNames(node.name, into);
    } else if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassExpression(node)) &&
      node.name
    ) {
      into.add(node.name.text);
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      collectBindingNames(node.variableDeclaration.name, into);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

const harnessDeclaredNamesCache = new Map<string, ReadonlySet<string>>();
function harnessDeclaredNames(harnessPrefix: string): ReadonlySet<string> {
  let names = harnessDeclaredNamesCache.get(harnessPrefix);
  if (!names) {
    const set = new Set<string>();
    collectDeclaredNames(parseScript(harnessPrefix), set);
    names = set;
    harnessDeclaredNamesCache.set(harnessPrefix, names);
  }
  return names;
}

function isBlockLevelFunctionDeclaration(node: ts.FunctionDeclaration): boolean {
  const parent = node.parent;
  if (!parent || ts.isSourceFile(parent)) return false;
  if (ts.isBlock(parent)) {
    const owner = parent.parent;
    return !(owner && ts.isFunctionLike(owner));
  }
  return true; // case clause, labeled statement, if-body, …
}

/**
 * Find the first construct in `body` whose semantics differ between sloppy and
 * strict mode. Returns `null` when the body is strict-neutral.
 */
export function findStrictSensitiveConstruct(body: string, harnessPrefix: string): string | null {
  const sf = parseScript(body);
  if (sf.parseDiagnostics.length > 0) return "parse-diagnostics";
  const declared = new Set<string>(harnessDeclaredNames(harnessPrefix));
  collectDeclaredNames(sf, declared);

  const classify = (node: ts.Node): string | null => {
    switch (node.kind) {
      case ts.SyntaxKind.ThisKeyword:
        return "this";
      case ts.SyntaxKind.WithStatement:
        return "with";
      case ts.SyntaxKind.DeleteExpression:
        return "delete";
    }
    if (ts.isIdentifier(node)) {
      return STRICT_SENSITIVE_IDENTIFIERS.has(node.text) ? `identifier:${node.text}` : null;
    }
    if (ts.isPropertyAccessExpression(node)) {
      return STRICT_SENSITIVE_PROPERTIES.has(node.name.text) ? `property:${node.name.text}` : null;
    }
    if (ts.isNumericLiteral(node)) {
      return /^0[0-9]/.test(node.getText(sf)) ? "legacy-octal-number" : null;
    }
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      return LEGACY_OCTAL_ESCAPE.test(node.getText(sf)) ? "octal-escape" : null;
    }
    if (ts.isFunctionDeclaration(node)) {
      return isBlockLevelFunctionDeclaration(node) ? "block-function-declaration" : null;
    }
    if (ts.isBinaryExpression(node)) {
      return ASSIGNMENT_OPERATORS.has(node.operatorToken.kind) &&
        ts.isIdentifier(node.left) &&
        !declared.has(node.left.text)
        ? `undeclared-assignment:${node.left.text}`
        : null;
    }
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      const op = node.operator;
      return (op === ts.SyntaxKind.PlusPlusToken || op === ts.SyntaxKind.MinusMinusToken) &&
        ts.isIdentifier(node.operand) &&
        !declared.has(node.operand.text)
        ? `undeclared-update:${node.operand.text}`
        : null;
    }
    return null;
  };
  const visit = (node: ts.Node): string | null => classify(node) ?? ts.forEachChild(node, visit) ?? null;
  return visit(sf);
}

export type StrictRerunDecision = { rerun: true } | { rerun: false; reason: "flagged" | "strict-neutral" };

/**
 * Decide whether a script record needs Test262's strict rerun. Flag gating
 * (`raw` / `module` / `onlyStrict` / `noStrict`) is the upstream rule; the
 * strict-neutral elision on top is this runner's (#6463).
 */
export function resolveStrictRerun(source: string, meta: HarnessMeta, harnessPrefix: string): StrictRerunDecision {
  const flags = new Set(meta.flags ?? []);
  if (flags.has("raw") || flags.has("module") || flags.has("onlyStrict") || flags.has("noStrict")) {
    return { rerun: false, reason: "flagged" };
  }
  if (process.env.TEST262_STRICT_RERUN === "always") return { rerun: true };
  if (meta.negative) return { rerun: true };
  return findStrictSensitiveConstruct(source, harnessPrefix) === null
    ? { rerun: false, reason: "strict-neutral" }
    : { rerun: true };
}

/**
 * Assemble exactly the source variants executed by test262.fyi's original
 * harness reader. The raw test body is never rewritten.
 */
export function assembleOriginalHarness(
  source: string,
  meta: HarnessMeta,
  realm: HarnessRealm = {},
): OriginalHarnessAssembly {
  const flags = new Set(meta.flags ?? []);
  const raw = flags.has("raw");
  const async = flags.has("async");
  const onlyStrict = flags.has("onlyStrict");
  const decision = resolveStrictRerun(source, meta, raw ? "" : assemblePrefixIncludes(meta, async, source));
  const strictRerun = decision.rerun;

  return {
    primary: assembleVariant(source, meta, onlyStrict, raw, async, realm),
    ...(strictRerun ? { strictRerun: assembleVariant(source, meta, true, raw, async, realm) } : {}),
    async,
    raw,
    ...(decision.rerun || decision.reason === "flagged" ? {} : { strictRerunSkipped: decision.reason }),
  };
}

/**
 * (#3461) Assemble the SAME strata as {@link assembleOriginalHarness} but SPLIT
 * for the fast native-harness oracle: the harness prefix (to run natively, once)
 * is kept separate from the `bindingShim + body` compile unit. The primary /
 * optional strictRerun variant split mirrors {@link assembleOriginalHarness}
 * exactly (same `raw`/`async`/`onlyStrict`/`module`/`noStrict` gating), so the
 * fast lane keeps the honest lane's 1.7× body-compile multiplier — only the
 * harness bytes are lifted out of each compile.
 */
export function assembleNativeHarness(source: string, meta: HarnessMeta): NativeHarnessAssembly {
  const flags = new Set(meta.flags ?? []);
  const raw = flags.has("raw");
  const async = flags.has("async");
  const onlyStrict = flags.has("onlyStrict");
  const decision = resolveStrictRerun(source, meta, raw ? "" : assemblePrefixIncludes(meta, async, source));
  const strictRerun = decision.rerun;

  return {
    primary: assembleNativeVariant(source, meta, onlyStrict, raw, async),
    ...(strictRerun ? { strictRerun: assembleNativeVariant(source, meta, true, raw, async) } : {}),
    async,
    raw,
    ...(decision.rerun || decision.reason === "flagged" ? {} : { strictRerunSkipped: decision.reason }),
  };
}

function assembleLinkedVariant(source: string, strict: boolean): LinkedHarnessVariant {
  const directive = strict ? '"use strict";\n' : "";
  // (#6492 round 4) The honest assembler appends `ITERATOR_BINDING_PREAMBLE` —
  // the "feature-gated local binding" stratum of `assembleVariant` — whenever
  // the body mentions `Iterator` without declaring it. js2 has no global
  // `Iterator` constructor, so WITHOUT this stratum `typeof Iterator` is
  // `undefined` and every `class T extends Iterator` / `Iterator.prototype.*`
  // row fails in a way the honest lane never sees (measured: 124 honest-pass /
  // linked-fail rows under `built-ins/Iterator/`).
  //
  // It belongs to the BODY compile unit, not to the harness prefix, for two
  // reasons that are the whole reason this is placed here: the honest
  // assembler also emits it after the harness includes and immediately before
  // the body (so a body-side declaration still wins — `needsIteratorBinding`
  // declines then), and the harness prefix is the PROVIDER's cache key. Moving
  // it into the prefix would fork the provider per-test and destroy the
  // compile-once property the linked lane exists for.
  const iteratorBinding = needsIteratorBinding(source) ? ITERATOR_BINDING_PREAMBLE : "";
  return {
    bodySource: directive + iteratorBinding + source,
    body: iteratorBinding + source,
    bodyLineOffset: lineCount(directive + iteratorBinding),
    strict,
  };
}

/**
 * (#3451) Split the authoritative Test262 assembly at the future static-link
 * boundary while preserving its variant rules exactly.
 *
 * The harness object is strict-neutral: strictness belongs to the beginning of
 * the body compilation unit, so primary and strict-rerun variants reuse the
 * same immutable harness object. Raw tests have no harness and bypass linking.
 */
export function assembleLinkedHarness(source: string, meta: HarnessMeta): LinkedHarnessAssembly {
  const flags = new Set(meta.flags ?? []);
  const raw = flags.has("raw");
  const async = flags.has("async");
  const onlyStrict = flags.has("onlyStrict");
  const decision = resolveStrictRerun(source, meta, raw ? "" : assemblePrefixIncludes(meta, async, source));
  const strictRerun = decision.rerun;
  const harnessParts = raw ? [] : harnessSourceParts(meta, async, source);
  const harnessPrefix = raw ? "" : dedupeTopLevelFunctionDeclarations(harnessParts.map((part) => part.source).join(""));

  return {
    harnessPrefix,
    harnessParts,
    primary: assembleLinkedVariant(source, onlyStrict),
    ...(strictRerun ? { strictRerun: assembleLinkedVariant(source, true) } : {}),
    async,
    raw,
    ...(decision.rerun || decision.reason === "flagged" ? {} : { strictRerunSkipped: decision.reason }),
  };
}
