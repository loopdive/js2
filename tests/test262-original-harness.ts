// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ts } from "../src/ts-api.js";
import { moduleSourceHarness } from "./test262-module-source.js";
import { agentProgramsSource } from "./test262-agent-programs.js";

interface HarnessMeta {
  features?: string[];
  flags?: string[];
  includes?: string[];
  negative?: unknown;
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
 * One literal source file contributing to the Test262 harness prefix.
 */
interface HarnessSourcePart {
  name: string;
  source: string;
}

const PROJECT_ROOT = join(import.meta.dirname ?? ".", "..");
const HARNESS_ROOT = join(PROJECT_ROOT, "test262", "harness");
const RUNTIME_PATH = join(PROJECT_ROOT, "scripts", "test262-fyi-runtime.js");
const AGENT_RUNTIME_PATH = join(PROJECT_ROOT, "tests", "test262-agent-runtime.js");
/** (#9225) The flag `CanBlockIsFalse`, on a host that has the entry (`src/shared/contracts/agent-entries.ts`). */
const CANNOT_BLOCK = "try { __js2wasm_agent_cannot_block(); } catch (error) {}\n";
/** (#9336) What `asyncTest` looks for: a function of a host's harness Script is on the global object, one of a module is not. */
const MODULE_DONE = "globalThis.$DONE = $DONE;\n";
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
    parts.push({
      name: "__js2wasm_test262_module_source__.js",
      source: moduleSourceHarness(
        meta.features?.includes("source-phase-imports-module-source") === true,
        meta.flags?.includes("module") === true,
      ),
    });
  parts.push({ name: "assert.js", source: harnessSource("assert.js") });
  parts.push({ name: "sta.js", source: harnessSource("sta.js") });
  return parts;
}

function assemblePrefixIncludes(meta: HarnessMeta, async: boolean, body: string, strict = false): string {
  // The strictness helpers run as a separate Script. Their direct eval must be
  // able to read both sloppy and strict code even in a strict test variant.
  return harnessSourceParts(meta, async, body)
    .map(({ name, source }) =>
      strict && name === "sm/non262-strict-shell.js"
        ? `((script) => (0, eval)(script))(${JSON.stringify(source)});\n`
        : source,
    )
    .join("");
}

function assembleVariant(
  source: string,
  meta: HarnessMeta,
  strict: boolean,
  raw: boolean,
  async: boolean,
): OriginalHarnessVariant {
  if (raw) return { source, bodyLineOffset: 0, strict };

  // Keep this order byte-for-byte equivalent to test262.fyi/data/runner/read.js:
  // strict directive, async helper, metadata includes, runtime shim, assert.js,
  // sta.js, and finally the untouched upstream test body.
  // (#3427) Our TS front-end rejects the upstream harness's duplicate top-level
  // helper declarations (e.g. `isPrimitive` in both testTypedArray.js + assert.js)
  // that a JS engine tolerates last-wins. Rename all-but-last in place (line-count
  // preserving) so bodyLineOffset below stays exact.
  let prefix = dedupeTopLevelFunctionDeclarations(
    (strict ? '"use strict";\n' : "") + assemblePrefixIncludes(meta, async, source, strict),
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
/** Helpers that run the texts a test gives them, which differ in strict code: the test itself shows nothing of that. */
const STRICT_SENSITIVE_INCLUDES = ["sm/non262-strict-shell.js", "sm/non262-expressions-shell.js"];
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
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      // The text is sloppy code in either, and a strict script around it needs another form of it.
      return ts.isIdentifier(node.expression) && node.expression.text === "Function" ? "function-text" : null;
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
  if (meta.negative || STRICT_SENSITIVE_INCLUDES.some((name) => meta.includes?.includes(name))) return { rerun: true };
  return findStrictSensitiveConstruct(source, harnessPrefix) === null
    ? { rerun: false, reason: "strict-neutral" }
    : { rerun: true };
}

/**
 * Assemble exactly the source variants executed by test262.fyi's original
 * harness reader. The raw test body is never rewritten.
 */
export function assembleOriginalHarness(source: string, meta: HarnessMeta): OriginalHarnessAssembly {
  const flags = new Set(meta.flags ?? []);
  const raw = flags.has("raw");
  const async = flags.has("async");
  const onlyStrict = flags.has("onlyStrict");
  const decision = resolveStrictRerun(source, meta, raw ? "" : assemblePrefixIncludes(meta, async, source));
  const strictRerun = decision.rerun;

  return {
    primary: assembleVariant(source, meta, onlyStrict, raw, async),
    ...(strictRerun ? { strictRerun: assembleVariant(source, meta, true, raw, async) } : {}),
    async,
    raw,
    ...(decision.rerun || decision.reason === "flagged" ? {} : { strictRerunSkipped: decision.reason }),
  };
}
