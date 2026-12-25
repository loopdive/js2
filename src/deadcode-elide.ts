// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3418 — pre-parse dead-binding elision for host-free targets.
 *
 * A top-level `var`/`let`/`const` statement whose every declarator binds a
 * plain identifier to a side-effect-free initializer, and whose names are
 * never mentioned again anywhere in the program — not as an identifier, not
 * as a property name, not as a string/template chunk — is unobservable: no
 * call edge can ever reach the functions inside its initializer. Eliding it
 * before the parser means the unified import collector
 * (`src/codegen/declarations/import-collector.ts`) never even *requests* the
 * host imports referenced by those never-invoked bodies, so no import-index
 * shifting or post-hoc import-section surgery is needed (the exact
 * late-import hazard class of #2043/#1787 is structurally avoided).
 *
 * Motivating case: the test262 literal-harness runtime shim
 * (`scripts/test262-fyi-runtime.js`) prepends
 *
 *   var print = function (value) { console.log(value); };
 *   var $262 = { ..., detachArrayBuffer: function (b) { structuredClone(...) } };
 *
 * to every non-`raw` test. `console.log` / `structuredClone` become `env`
 * imports for EVERY standalone compile even though the vast majority of tests
 * never mention `print` or `$262`, and the #2961 standalone gate then rejects
 * the whole module as host-dependent (~29.8k official rows). With this pass,
 * shim-only tests compile to genuinely host-free binaries; tests that DO use
 * `print`/`$262` keep the bindings and stay honestly host-dependent.
 *
 * The transform is applied uniformly to all standalone/wasi compiles (the
 * caller gates on target — host `gc`/`linear` lanes stay byte-identical). It
 * is deliberately position-preserving: every elided statement is replaced by
 * `;` followed by same-length whitespace (newlines kept), so all downstream
 * positions — diagnostics, source maps, the harness body-line offset — are
 * untouched and the PositionMap is the identity.
 *
 * Conservativeness ladder (any doubt → keep):
 *  - only top-level, non-exported, non-declare variable statements;
 *  - initializers restricted to a small pure grammar (function/arrow
 *    expressions, literals, `undefined`/`globalThis`/`NaN`/`Infinity`,
 *    object/array literals of pure values without spread/shorthand/computed
 *    keys, `!`/`void` of pure, `-`/`+`/`~` of a pure primitive, parens/type
 *    casts of pure);
 *  - a "mention" is ANY identifier occurrence of the exact name (this
 *    includes property accesses `a.print` — the member name is an
 *    Identifier node — and shadowing declarations), plus any string literal
 *    or template chunk whose cooked text equals the name (blocks
 *    `globalThis["print"]`-style dynamic lookups);
 *  - mentions inside currently-elided statements don't count; the drop set
 *    is computed to a fixpoint so a live statement's mentions always revive
 *    everything it references.
 */
import { constantStringValue } from "./shared/literal-string-value.js";
import { forEachChild, ts } from "./ts-api.js";
import { PositionMap } from "./position-map.js";
import { subtreeHasEarlyError } from "./compiler/early-errors/index.js"; // (#4464)
import { GLOBAL_CONSTANTS } from "./shared/ambient-intrinsics.js";
import { isReceiverBindingFunction } from "./shared/body-references-own-this.js";
import {
  isBindingSiteName,
  isNonReferenceName,
  occurrenceIsWriteTarget,
  skipOuterExpressions,
} from "./shared/binding-writes.js";
import { hasOtherBindingOrWrite, isNumericLoopIndex } from "./shared/numeric-loop-index.js";
import { outermostTransparent } from "./shared/transparent-expressions.js";
import { isInertFunctionMention } from "./shared/function-mention.js";
import type { CompileTargetProfile } from "./target-profile.js";

export interface DeadBindingElisionResult {
  source: string;
  /** Identity — the rewrite is strictly same-length. */
  positionMap: PositionMap;
  /** Names of the elided top-level bindings (empty ⇒ source unchanged). */
  elided: string[];
}

interface Candidate {
  stmt: ts.VariableStatement;
  names: string[];
  start: number;
  end: number;
  dropped: boolean;
}

/**
 * (#4621 family H) True when this `eval` / `Function` identifier sits in a
 * position that is NOT a reference to a binding — a member NAME or an object /
 * class member KEY. `e.eval()`, `{ eval: fn }`, `class C { eval() {} }` and
 * `var { eval: x } = o` all mention the token without being able to reach the
 * global evaluator, so counting them as escaped evaluators is a pure
 * over-approximation.
 *
 * It is not a harmless one. Line 330 below revives EVERY dropped candidate when
 * an unknown dynamic position survives, so one property named `eval` anywhere
 * in the file resurrects the whole dead harness prelude — including the
 * `$262.evalScript` shim, whose own computed `eval` then poisons the module into
 * runtime-eval carrier mode. That is the failure `isInertFunctionMention`
 * (`src/shared/function-mention.ts`) prevents for `Function.prototype.*` and
 * the other inert `Function` uses; the member-name case is the same bug one
 * position over. Measured on
 * `language/statements/{try/S12.14_A18_T6, throw/S12.13_A2_T6}`: with the
 * module in carrier mode, a top-level `myObj.i = 6` routes through the global
 * environment record, whose realm object was never seeded, so the receiver
 * null-check throws "Cannot access property on null or undefined" — while a
 * plain `myObj` READ in the same module still answers the live object.
 *
 * SHORTHAND IS DELIBERATELY EXCLUDED. `{ eval }` (ShorthandPropertyAssignment)
 * IS a reference to the binding, and so is a computed key `{ [eval]: 1 }`;
 * both must keep counting. The mirror predicate in
 * `src/ir/eval/runtime-eval-boundary-plan.ts` (`isMemberName`) makes the same
 * distinction — keep the two in sync.
 */
function isNonReferenceEvalMention(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  if (!parent) return false;
  // `e.eval` — the member name half of a property access.
  if (ts.isPropertyAccessExpression(parent)) return parent.name === identifier;
  // `{ eval: fn }`, `class C { eval() {} }`, `{ get eval() {} }`.
  if (
    ts.isPropertyAssignment(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isMethodSignature(parent)
  ) {
    return parent.name === identifier;
  }
  // `var { eval: x } = o` — the SOURCE key, never the bound name.
  if (ts.isBindingElement(parent)) return parent.propertyName === identifier;
  return false;
}

function containsIdentifier(sourceText: string, name: string): boolean {
  let from = 0;
  while (from <= sourceText.length) {
    const at = sourceText.indexOf(name, from);
    if (at < 0) return false;
    const before = at === 0 ? "" : sourceText[at - 1]!;
    const afterAt = at + name.length;
    const after = afterAt >= sourceText.length ? "" : sourceText[afterAt]!;
    const ident = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch);
    if (!ident(before) && !ident(after)) return true;
    from = at + name.length;
  }
  return false;
}

/** A computed key, enumeration or escaping global receiver can observe any Script var property. */
type ReceiverUse = boolean | "instanceof" | "accessor";
function mayInspectScriptVars(node: ts.Node): ReceiverUse {
  if (
    node.kind !== ts.SyntaxKind.ThisKeyword &&
    !(ts.isIdentifier(node) && node.text === "globalThis" && !isNonReferenceName(node))
  )
    return false;
  const receiver = outermostTransparent(node as ts.Expression);
  const parent = receiver.parent;
  // A directly named key is already recorded by the mention scan. A method call also passes the receiver;
  // e.g. globalThis.valueOf() returns the global object. Its own globalThis property also aliases the receiver.
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) {
    if (parent.expression !== receiver) return true;
    // (#8949) The global object has a private name only where a class was given it by another use, which counts itself.
    if (ts.isPropertyAccessExpression(parent) && ts.isPrivateIdentifier(parent.name)) return false;
    const key = ts.isPropertyAccessExpression(parent)
      ? parent.name.text
      : ts.isStringLiteralLike(parent.argumentExpression)
        ? parent.argumentExpression.text
        : undefined;
    if (key !== undefined && key !== "globalThis") {
      const use = outermostTransparent(parent);
      if (
        (ts.isCallExpression(use.parent) && use.parent.expression === use) ||
        (ts.isTaggedTemplateExpression(use.parent) && use.parent.tag === use)
      )
        return true;
      // A getter or setter, even an inherited native valueOf getter, receives the same global object.
      return "accessor";
    }
  }
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === receiver &&
    parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
  ) {
    // A named constructor testing its own receiver (as the Test262Error harness does) ordinarily only walks
    // prototypes. Any other RHS may dispatch user code, so keep its operand as an escaping value.
    const fn = ts.findAncestor(node, isReceiverBindingFunction);
    return node.kind === ts.SyntaxKind.ThisKeyword &&
      fn &&
      ts.isFunctionDeclaration(fn) &&
      fn.name &&
      ts.isIdentifier(parent.right) &&
      parent.right.text === fn.name.text &&
      !hasOtherBindingOrWrite(fn, fn.name)
      ? "instanceof"
      : true;
  }
  if (readsOneNamedOwnKey(parent, receiver) || testsOneNamedKey(parent, receiver)) return false;
  // These uses can observe identity, truthiness or conversion methods (the latter are pinned separately).
  if (ts.isTypeOfExpression(parent) || ts.isVoidExpression(parent) || ts.isPrefixUnaryExpression(parent)) return false;
  if (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)
  )
    return false;
  return true;
}

// `__proto__` or `setPrototypeOf`, spelled anywhere, may link an object into the global object's prototype chain.
const PROTOTYPE_LINKS = new Set(["__proto__", "setPrototypeOf"]);
const prototypeLinks = new WeakMap<ts.SourceFile, boolean>();
function mayLinkPrototypes(sf: ts.SourceFile): boolean {
  let known = prototypeLinks.get(sf);
  if (known === undefined) {
    const visit = (n: ts.Node): boolean | undefined =>
      ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && PROTOTYPE_LINKS.has(n.text)) || forEachChild(n, visit);
    known = !!visit(sf);
    prototypeLinks.set(sf, known);
  }
  return known;
}

// `Object.getOwnPropertyDescriptor(this, "k")` and `Object.hasOwn(this, "k")` read only the own key the literal
// spells, which the mention scan already records (test262 checks a sloppy global write this way).
const NAMED_OWN_KEY_READERS = new Set(["getOwnPropertyDescriptor", "hasOwn"]);
function readsOneNamedOwnKey(parent: ts.Node, receiver: ts.Expression): boolean {
  if (!ts.isCallExpression(parent) || parent.arguments[0] !== receiver) return false;
  const key = parent.arguments[1];
  const callee = parent.expression;
  return (
    key !== undefined &&
    ts.isStringLiteralLike(key) &&
    ts.isPropertyAccessExpression(callee) &&
    NAMED_OWN_KEY_READERS.has(callee.name.text) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Object" &&
    key.text !== "globalThis" &&
    !ts.findAncestor(parent, ts.isWithStatement) &&
    isUnboundIntrinsic(parent.getSourceFile(), "Object")
  );
}

/** `"k" in this` asks for one key, which the mention scan records as well. */
const testsOneNamedKey = (parent: ts.Node, receiver: ts.Expression): boolean =>
  ts.isBinaryExpression(parent) &&
  parent.operatorToken.kind === ts.SyntaxKind.InKeyword &&
  parent.right === receiver &&
  ts.isStringLiteralLike(parent.left);

// The declarations and writes of `name` anywhere in `sf`. A direct eval cannot add one unnoticed: computed
// source keeps every candidate anyway, and literal source is scanned like the file.
const bindingSites = new WeakMap<ts.SourceFile, Map<string, { declarations: ts.Identifier[]; writes: number }>>();
function bindingSitesOf(sf: ts.SourceFile, name: string): { declarations: ts.Identifier[]; writes: number } {
  let byFile = bindingSites.get(sf);
  if (!byFile) bindingSites.set(sf, (byFile = new Map()));
  let sites = byFile.get(name);
  if (!sites) {
    const found = { declarations: [] as ts.Identifier[], writes: 0 };
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && n.text === name) {
        if (isBindingSiteName(n)) found.declarations.push(n);
        else if (!isNonReferenceName(n) && occurrenceIsWriteTarget(n)) found.writes++;
      }
      forEachChild(n, visit);
    };
    visit(sf);
    byFile.set(name, (sites = found));
  }
  return sites;
}

/** `name` is the global intrinsic: nothing in the file declares or writes it. */
function isUnboundIntrinsic(sf: ts.SourceFile, name: string): boolean {
  const sites = bindingSitesOf(sf, name);
  return sites.declarations.length === 0 && sites.writes === 0;
}

/**
 * `Object.defineProperty(o, …)` with `o` only ever an object literal installs on that fresh object: neither the
 * global object nor its prototype chain (unless `__proto__` or `setPrototypeOf` links it in) receives the accessor.
 */
function installsOnFreshLiteral(installer: ts.Identifier): boolean {
  const callee = installer.parent;
  const call = callee.parent;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.name !== installer ||
    !ts.isCallExpression(call) ||
    call.expression !== callee ||
    !ts.isIdentifier(callee.expression) ||
    callee.expression.text !== "Object"
  )
    return false;
  const target = call.arguments[0];
  const sf = installer.getSourceFile();
  if (!target || !ts.isIdentifier(target) || !isUnboundIntrinsic(sf, "Object") || mayLinkPrototypes(sf)) return false;
  const { declarations, writes } = bindingSitesOf(sf, target.text);
  const declaration = declarations.length === 1 && writes === 0 ? declarations[0]!.parent : undefined;
  return (
    declaration !== undefined &&
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer !== undefined &&
    ts.isObjectLiteralExpression(skipOuterExpressions(declaration.initializer))
  );
}

// A custom @@hasInstance or Proxy may pass instanceof's left operand to user code. The Prepared ordinary
// instanceof path rejects programs that name Symbol. Keep source evidence for custom hooks, including
// computed definitions, even when only a subsequently retained declaration names the capability.
const ACCESSOR_INSTALLERS = new Set([
  "defineProperty",
  "defineProperties",
  "setPrototypeOf",
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "Proxy",
]);
const INSTANCEOF_HOOK_NAMES = new Set(["hasInstance", "Symbol", "Proxy", "ownKeys", "getOwnPropertySymbols"]);
function mayRecoverUnspelledCapability(node: ts.Node): boolean {
  if (ts.isComputedPropertyName(node) || ts.isWithStatement(node)) return true;
  return (
    ts.isElementAccessExpression(node) &&
    !ts.isStringLiteralLike(node.argumentExpression) &&
    !isNumericLoopIndex(node.argumentExpression)
  );
}

/**
 * The ordinary compiles that run this pass; the Prepared front door runs it on every target. Host-free
 * targets elide so unreachable bodies do not register host imports (#3418). (#6898) The native regime in a
 * JS environment elides too: which bindings are dead is a question of the implementation, not of the
 * embedder; without it the unused test262 `$262.evalScript` shim kept a live direct `eval` and put every
 * regime row into runtime-eval mode. Context-owned Script vars (`standaloneScriptVarBindings`) stay
 * observable from later Scripts even when this source never reads them, so their programs keep every binding.
 */
export function deadBindingElisionApplies(
  profile: Pick<CompileTargetProfile, "environment" | "nativeRegime">,
  standaloneScriptVarBindings: boolean | undefined,
): boolean {
  return (
    !standaloneScriptVarBindings &&
    (profile.environment === "none" || profile.environment === "wasi" || profile.nativeRegime)
  );
}

const identityResult = (source: string): DeadBindingElisionResult => ({
  source,
  positionMap: PositionMap.identity(),
  elided: [],
});

/** The source texts a dynamic-code site runs, when the compile runs it as a literal site; undefined when unknown. */
export interface LiteralDynamicTexts {
  /** The text a direct eval's argument holds. */
  readonly eval: (argument: ts.Expression) => string | undefined;
  /** (#8141) The texts a `Function` site's arguments parse as. */
  readonly function: (site: ts.CallExpression | ts.NewExpression) => readonly string[] | undefined;
  /** (#9230) The texts that a call of another callee runs where that holds a function constructor. */
  readonly heldConstructor?: (site: ts.CallExpression | ts.NewExpression) => readonly string[];
}

/** The texts that a call runs whose callee is no name of `eval` or `Function`. */
function textsOfOtherCall(
  site: ts.CallExpression | ts.NewExpression,
  callee: ts.Expression,
  literalTexts: LiteralDynamicTexts,
): readonly string[] {
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "evalScript")
    return literalTexts.heldConstructor?.(site) ?? [];
  // (#9193) The test262 host runs the text as a further Script, whose declarations may repeat a program's name.
  const source = site.arguments?.[0];
  const text = source && literalTexts.eval(source);
  return text === undefined ? [] : [text];
}

const stringLiteralTexts: LiteralDynamicTexts = {
  eval: (argument) => (ts.isStringLiteralLike(argument) ? argument.text : undefined),
  function: (site) => {
    const texts = (site.arguments ?? []).flatMap((arg) => (ts.isStringLiteralLike(arg) ? [arg.text] : []));
    return texts.length === (site.arguments ?? []).length ? texts : undefined;
  },
};

/**
 * Elide provably-dead top-level pure bindings (see module doc). Same-length
 * whitespace blanking ⇒ identity PositionMap. `scriptKind` must match the
 * grammar the main pipeline will parse with (JS vs TS), so statement extents
 * agree between this analysis parse and the real parse. A statement holding one of `pinnedOffsets` (positions
 * of the unelided program's frontend diagnostics, when the caller has them) is never dropped.
 */
export function elideDeadTopLevelBindings(
  source: string,
  scriptKind: ts.ScriptKind = ts.ScriptKind.TS,
  pinnedOffsets: readonly number[] = [],
  observeScriptVars = false,
  literalTexts: LiteralDynamicTexts = stringLiteralTexts,
): DeadBindingElisionResult {
  // Cheap pre-check before paying for a parse: no var/let/const, nothing to do.
  if (!/\b(?:var|let|const)\b/.test(source)) return identityResult(source);

  const sf = ts.createSourceFile(
    scriptKind === ts.ScriptKind.JS ? "__dce_scan__.js" : "__dce_scan__.ts",
    source,
    ts.ScriptTarget.Latest,
    /*setParentNodes*/ true,
    scriptKind,
  );

  // Bail on any syntax error: statement extents from an error-recovered parse
  // are unreliable, and blanking against them could corrupt the program. (This
  // also guarantees the compiler's "retry as JS" fallback never runs on an
  // elided source — a parse that errors here errors identically in the main
  // pipeline, and we returned the source untouched.)
  const parseDiags = (sf as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics;
  if (parseDiags && parseDiags.length > 0) return identityResult(source);

  // ── Candidates ────────────────────────────────────────────────────
  const candidates: Candidate[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
    if (
      mods?.some(
        (m) =>
          m.kind === ts.SyntaxKind.ExportKeyword ||
          m.kind === ts.SyntaxKind.DeclareKeyword ||
          m.kind === ts.SyntaxKind.DefaultKeyword,
      )
    ) {
      continue;
    }
    const names: string[] = [];
    let ok = true;
    for (const decl of stmt.declarationList.declarations) {
      if (
        !ts.isIdentifier(decl.name) ||
        // Binding names that carry strict/module EARLY ERRORS must never be
        // elided: `"use strict"; var eval = 1;` has to keep producing the
        // expected SyntaxError (negative tests). These grammar checks live in
        // the checker's syntactic pass, not parseDiagnostics, so the
        // parse-error bail above does NOT cover them.
        EARLY_ERROR_BINDING_NAMES.has(decl.name.text) ||
        // Declaring a non-configurable global value fails when the Script starts, even when nothing reads it:
        // `let undefined` is a SyntaxError of GlobalDeclarationInstantiation, a strict `var NaN = 1` a TypeError.
        GLOBAL_CONSTANTS.has(decl.name.text) ||
        (decl.initializer !== undefined && !isPureInitializer(decl.initializer))
      ) {
        ok = false;
        break;
      }
      names.push(decl.name.text);
    }
    if (!ok || names.length === 0) continue;
    // A script `var toString = fn` / `var valueOf = fn` is observable through
    // the realm object even when the source never reads the binding by name:
    // OrdinaryToPrimitive(globalThis) consults these own conversion hooks.
    // Host-free targets reify that carrier, so dead-binding elision must keep
    // these declarations alive for the same reason it keeps dynamic property
    // mentions alive below.
    if (names.some((name) => name === "toString" || name === "valueOf")) continue;
    // (#4464) The `EARLY_ERROR_BINDING_NAMES` guard above covers early errors
    // carried by the binding NAME; this covers the ones carried by the
    // INITIALIZER. A dead `var f = function (param, param) { }` under
    // `"use strict"` is still a SyntaxError, and blanking the statement
    // deleted the only evidence of it before the pipeline ever parsed the
    // program — three `negative: phase: parse` tests compiled clean
    // (`13.1-4gs`, `13.1-8gs`, `enable-strict-via-outer-script`). The walk is
    // bounded to candidate statements, i.e. exactly the code about to be
    // deleted, and a false positive costs one un-elided dead binding.
    if (subtreeHasEarlyError(sf, stmt)) continue;
    const start = stmt.getStart(sf);
    // A frontend diagnostic of the unelided program inside the statement is evidence the caller must not lose.
    if (pinnedOffsets.some((offset) => offset >= start && offset < stmt.end)) continue;
    candidates.push({ stmt, names, start, end: stmt.end, dropped: true });
  }
  if (candidates.length === 0) return identityResult(source);

  // name → candidates declaring it (var redeclaration means possibly several).
  const byName = new Map<string, Candidate[]>();
  for (const cand of candidates) {
    for (const name of cand.names) {
      let list = byName.get(name);
      if (!list) byName.set(name, (list = []));
      list.push(cand);
    }
  }
  // A name declared twice at top level where either declaration is `let`/`const` is an early error
  // (§16.1.1 Script): `let a = 1; let a = 2;`. Only the other declaration mentions the name, and a mention
  // inside a dropped statement revives nothing, so the pair would vanish with its SyntaxError.
  for (const list of byName.values()) {
    if (list.length > 1 && list.some((cand) => cand.stmt.declarationList.flags & ts.NodeFlags.BlockScoped)) {
      for (const cand of list) cand.dropped = false;
    }
  }

  // ── Mention scan (single walk; fixpoint re-evaluates ownership only) ──
  // A mention is (name, position). Ownership by a candidate statement is
  // positional: candidates are top-level statements, so ranges are disjoint.
  const scriptVars = observeScriptVars
    ? candidates.filter(({ stmt }) => !(stmt.declarationList.flags & ts.NodeFlags.BlockScoped))
    : [];
  // A missing name denotes a possible read of any global-object property, never a global lexical binding.
  const mentions: { name?: string; pos: number; use?: ReceiverUse }[] = [];
  const possibleHooks: number[] = [];
  const possibleAccessors: number[] = [];
  const recordGlobalUse = (node: ts.Node, literalPos?: number): void => {
    const use = mayInspectScriptVars(node);
    const key = ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : undefined;
    const unknown = mayRecoverUnspelledCapability(node);
    const hook = unknown || (key !== undefined && INSTANCEOF_HOOK_NAMES.has(key));
    const accessor =
      unknown ||
      (key !== undefined && ACCESSOR_INSTALLERS.has(key) && !(ts.isIdentifier(node) && installsOnFreshLiteral(node)));
    if (!use && !hook && !accessor) return;
    const pos = literalPos ?? node.getStart(sf);
    if (use) mentions.push({ pos, use });
    if (hook) possibleHooks.push(pos);
    if (accessor) possibleAccessors.push(pos);
  };
  const unknownDynamicCodePositions: number[] = [];
  const handledDynamicIdentifiers = new Set<number>();
  const record = (name: string, pos: number): void => {
    if (byName.has(name)) mentions.push({ name, pos });
  };
  const recordLiteralDynamicSource = (sourceText: string, pos: number): void => {
    for (const name of byName.keys()) {
      if (containsIdentifier(sourceText, name)) record(name, pos);
    }
    // A literal outer program can itself launch computed dynamic code. Parsing
    // recursively would add a second evaluator to this small pre-pass; keeping
    // every candidate is the sound bounded fallback for that uncommon shape.
    if (scriptVars.length) {
      // Inspect literal code at its call site's liveness, including the receiver use inside a Function body.
      const literal = ts.createSourceFile(
        "__dce_eval__.js",
        sourceText,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      );
      const scan = (node: ts.Node): void => {
        recordGlobalUse(node, pos);
        forEachChild(node, scan);
      };
      scan(literal);
    }
    if (containsIdentifier(sourceText, "eval") || containsIdentifier(sourceText, "Function")) {
      unknownDynamicCodePositions.push(pos);
    }
  };
  const unwrapCallee = (expression: ts.Expression): ts.Expression => {
    let current = expression;
    while (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current)
    ) {
      current = current.expression;
    }
    return current;
  };
  const visit = (node: ts.Node): void => {
    if (scriptVars.length) recordGlobalUse(node);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = unwrapCallee(node.expression);
      let kind: "eval" | "Function" | undefined;
      let dynamicIdentifier: ts.Identifier | undefined;
      if (ts.isIdentifier(callee) && (callee.text === "eval" || callee.text === "Function")) {
        kind = callee.text;
        dynamicIdentifier = callee;
      } else if (
        ts.isBinaryExpression(callee) &&
        callee.operatorToken.kind === ts.SyntaxKind.CommaToken &&
        ts.isIdentifier(callee.right) &&
        callee.right.text === "eval"
      ) {
        kind = "eval";
        dynamicIdentifier = callee.right;
      }
      if (kind && dynamicIdentifier) {
        handledDynamicIdentifiers.add(dynamicIdentifier.getStart(sf));
        const args = node.arguments ?? [];
        if (kind === "eval") {
          const sourceArg = args[0];
          const value = sourceArg && literalTexts.eval(sourceArg);
          if (value !== undefined) {
            recordLiteralDynamicSource(value, node.getStart(sf));
          } else if (sourceArg) {
            unknownDynamicCodePositions.push(node.getStart(sf));
          }
        } else {
          const texts = literalTexts.function(node);
          if (texts === undefined) unknownDynamicCodePositions.push(node.getStart(sf));
          else for (const text of texts) recordLiteralDynamicSource(text, node.getStart(sf));
        }
      } else {
        for (const text of textsOfOtherCall(node, callee, literalTexts))
          recordLiteralDynamicSource(text, node.getStart(sf));
      }
    }
    if (ts.isIdentifier(node)) {
      const pos = node.getStart(sf);
      if (
        (node.text === "eval" || node.text === "Function") &&
        !handledDynamicIdentifiers.has(pos) &&
        !isInertFunctionMention(node) &&
        !isNonReferenceEvalMention(node)
      ) {
        // An escaped/aliased evaluator may later receive computed source. This
        // also covers `var Ctor = Function; new Ctor(dynamicBody)` once the
        // alias candidate is revived by its use.
        unknownDynamicCodePositions.push(pos);
      }
      record(node.text, pos);
    } else if (ts.isStringLiteralLike(node)) {
      // StringLiteral | NoSubstitutionTemplateLiteral — cooked text.
      record(node.text, node.getStart(sf));
    } else if (
      node.kind === ts.SyntaxKind.TemplateHead ||
      node.kind === ts.SyntaxKind.TemplateMiddle ||
      node.kind === ts.SyntaxKind.TemplateTail
    ) {
      record((node as ts.TemplateLiteralToken).text, node.getStart(sf));
    }
    forEachChild(node, visit);
  };
  visit(sf);

  const owner = (pos: number): Candidate | undefined => candidates.find((c) => pos >= c.start && pos < c.end);

  // ── Fixpoint: a mention outside every dropped statement revives the name ──
  let changed = true;
  while (changed) {
    changed = false;
    const customInstanceOf = possibleHooks.some((pos) => !owner(pos)?.dropped);
    const installedAccessor = possibleAccessors.some((pos) => !owner(pos)?.dropped);
    for (const m of mentions) {
      if ((m.use === "instanceof" && !customInstanceOf) || (m.use === "accessor" && !installedAccessor)) continue;
      const o = owner(m.pos);
      if (o?.dropped) continue; // inactive — inside an elided statement
      for (const cand of m.name === undefined ? scriptVars : (byName.get(m.name) ?? [])) {
        // A mention inside a KEPT candidate revives others of the same name;
        // a candidate never revives itself via its own declarator/initializer
        // (those positions are inside its own range, handled above).
        if (cand.dropped && cand !== o) {
          cand.dropped = false;
          changed = true;
        }
      }
    }
  }

  // §19.2.1.1 PerformEval parses its String argument as a Script, and
  // §20.2.1.1.1 CreateDynamicFunction parses parameter/body strings against
  // the current realm's global environment. Computed source can therefore name
  // any candidate without leaving a static mention, so a surviving unknown
  // source keeps everything. Literal source was recorded name-by-name above;
  // treating it as unknown would revive the unused `$262.evalScript` shim,
  // whose own computed eval would then poison every literal-eval compilation.
  // A dynamic call inside a still-dropped candidate cannot execute and does not
  // pin unrelated bindings.
  if (unknownDynamicCodePositions.some((pos) => owner(pos)?.dropped !== true)) {
    for (const cand of candidates) cand.dropped = false;
  }

  const dropped = candidates.filter((c) => c.dropped);
  if (dropped.length === 0) return identityResult(source);

  // ── Blank: `;` + same-length whitespace, newlines preserved ──────────
  return {
    source: withBlanks(
      source,
      dropped.map(({ start, end }) => ({ start, end, text: ";" })),
    ),
    positionMap: PositionMap.identity(),
    elided: dropped.flatMap((c) => c.names),
  };
}

/** A piece of a text to blank out, and the `text` that starts in its place. */
export interface Blank {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** `source` with its `blanks`, which are given in order and do not overlap. Every other character keeps its place. */
export function withBlanks(source: string, blanks: readonly Blank[]): string {
  const pieces: string[] = [];
  let done = 0;
  for (const { start, end, text } of blanks) {
    const spaces = source.slice(start + text.length, end).replace(/[^\r\n\u2028\u2029]/g, " ");
    pieces.push(source.slice(done, start), text, spaces);
    done = end;
  }
  return pieces.join("") + source.slice(done);
}

/**
 * Binding names whose mere DECLARATION is a strict-mode / module-goal early
 * error (`var eval`, `var arguments`, `let let`, future reserved words, …).
 * Eliding such a statement could turn an expected SyntaxError (negative
 * test262 tests, real user diagnostics) into a silent success.
 */
const EARLY_ERROR_BINDING_NAMES = new Set([
  "eval",
  "arguments",
  "yield",
  "await",
  "let",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
]);

/** Whitelisted global identifier reads that can never throw or observe. */
const PURE_IDENTIFIER_READS = new Set(["undefined", "globalThis", "NaN", "Infinity"]);

/**
 * Side-effect-free initializer grammar (conservative — anything not listed is
 * impure). Evaluating one of these can neither call user/host code nor throw
 * (no TDZ reads: arbitrary identifier reads are NOT pure; shorthand object
 * properties are excluded for the same reason).
 */
export function isPureInitializer(expr: ts.Expression): boolean {
  switch (expr.kind) {
    case ts.SyntaxKind.FunctionExpression:
    case ts.SyntaxKind.ArrowFunction:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.BigIntLiteral:
    case ts.SyntaxKind.RegularExpressionLiteral:
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
      return true;
    case ts.SyntaxKind.Identifier:
      return PURE_IDENTIFIER_READS.has((expr as ts.Identifier).text);
    case ts.SyntaxKind.ParenthesizedExpression:
      return isPureInitializer((expr as ts.ParenthesizedExpression).expression);
    case ts.SyntaxKind.AsExpression:
    case ts.SyntaxKind.TypeAssertionExpression:
    case ts.SyntaxKind.SatisfiesExpression:
    case ts.SyntaxKind.NonNullExpression:
      return isPureInitializer((expr as ts.AssertionExpression | ts.NonNullExpression).expression);
    case ts.SyntaxKind.VoidExpression:
      return isPureInitializer((expr as ts.VoidExpression).expression);
    case ts.SyntaxKind.PrefixUnaryExpression:
      return pureUnaryKind(expr as ts.PrefixUnaryExpression) !== undefined;
    case ts.SyntaxKind.ArrayLiteralExpression:
      return (expr as ts.ArrayLiteralExpression).elements.every(
        (el) => el.kind === ts.SyntaxKind.OmittedExpression || (!ts.isSpreadElement(el) && isPureInitializer(el)),
      );
    case ts.SyntaxKind.ObjectLiteralExpression:
      return (expr as ts.ObjectLiteralExpression).properties.every((prop) => {
        if (ts.isPropertyAssignment(prop)) {
          return !ts.isComputedPropertyName(prop.name) && isPureInitializer(prop.initializer);
        }
        if (ts.isMethodDeclaration(prop) || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
          // Defining a method/accessor is pure; only *invoking* it runs code.
          return !ts.isComputedPropertyName(prop.name);
        }
        return false; // shorthand (identifier read) / spread — not pure
      });
    default:
      return false;
  }
}

/** Whether a pure primitive may be a BigInt: unary `+` throws a TypeError on one (ToNumber of a BigInt). */
type PurePrimitiveKind = "bigint" | "not-bigint";

/**
 * `!` runs no code on any pure operand. `-`/`+`/`~` run ToNumeric, and ToPrimitive of an object calls its
 * `valueOf`/`toString` (`-{ valueOf() { throw 1; } }`, `+[]` through a patched `Array.prototype.join`,
 * `+globalThis` through a script `var valueOf`), so their operand must be a pure primitive — and for `+` not a
 * BigInt (`+1n` throws). The result kind feeds nested operators (`+(-1n)`).
 */
function pureUnaryKind(un: ts.PrefixUnaryExpression): PurePrimitiveKind | undefined {
  if (un.operator === ts.SyntaxKind.ExclamationToken) return isPureInitializer(un.operand) ? "not-bigint" : undefined;
  if (
    un.operator !== ts.SyntaxKind.MinusToken &&
    un.operator !== ts.SyntaxKind.PlusToken &&
    un.operator !== ts.SyntaxKind.TildeToken
  )
    return undefined;
  const operand = purePrimitiveKind(un.operand);
  return un.operator === ts.SyntaxKind.PlusToken && operand === "bigint" ? undefined : operand;
}

/** The kind of a pure initializer whose value is a primitive; undefined for anything else. */
function purePrimitiveKind(expr: ts.Expression): PurePrimitiveKind | undefined {
  switch (expr.kind) {
    case ts.SyntaxKind.BigIntLiteral:
      return "bigint";
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
      return "not-bigint";
    case ts.SyntaxKind.Identifier:
      return (expr as ts.Identifier).text !== "globalThis" && isPureInitializer(expr) ? "not-bigint" : undefined;
    case ts.SyntaxKind.VoidExpression:
      return isPureInitializer(expr) ? "not-bigint" : undefined;
    case ts.SyntaxKind.PrefixUnaryExpression:
      return pureUnaryKind(expr as ts.PrefixUnaryExpression);
    case ts.SyntaxKind.ParenthesizedExpression:
    case ts.SyntaxKind.AsExpression:
    case ts.SyntaxKind.TypeAssertionExpression:
    case ts.SyntaxKind.SatisfiesExpression:
    case ts.SyntaxKind.NonNullExpression:
      return purePrimitiveKind(
        (expr as ts.ParenthesizedExpression | ts.AssertionExpression | ts.NonNullExpression).expression,
      );
    default:
      return undefined;
  }
}
