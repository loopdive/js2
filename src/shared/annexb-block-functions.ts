/**
 * (#7372 slice 2) Lifted from `src/codegen/annexb-cancel.ts` into `src/shared/`, beside the strictness helpers it
 * asks, so the legacy pipeline and the IR ask one Annex B analysis with no import edge between them. Pure AST: a
 * `ts.Node` in, an answer out. The one behaviour change of the lift is the CaseBlock rule below
 * (`blockScopeStatements`).
 *
 * (#3980) Annex B B.3.3 — "the web-compat extension is NOT observed when
 * creating the var binding would produce an Early Error".
 *
 * B.3.3.1 / B.3.3.2 give a block-nested sloppy-mode `function F` a *var-scoped*
 * binding in the enclosing function/global scope — but ONLY when replacing that
 * `FunctionDeclaration` with `var F` would not produce an Early Error. When an
 * intervening **lexical** `F` exists (a `let`/`const`/`class` in an enclosing
 * block, a `for`/`for-in`/`for-of` head binding, or a *destructuring* catch
 * parameter — see B.3.5) the extension is skipped and **no binding for `F` is
 * created at all**. Reading `F` in the enclosing scope must then throw a
 * ReferenceError, and `typeof F` must be `"undefined"`.
 *
 * The compiler's `localMap` is FLAT per function: a `let F` declared inside a
 * nested block, a `for (let F …)` head, or a `catch ({ F })` pattern all
 * allocate a function-level slot, which a nested closure then happily captures
 * from anywhere in the function. That is why
 * `assert.throws(ReferenceError, function () { F; })` — the assertion used by
 * all 96 `annexB/language/{global,function}-code/*-skip-early-err-*` tests —
 * saw a live binding instead of a throw.
 *
 * `src/codegen/statements/nested-declarations.ts` already records a *per-
 * FunctionContext* cancellation (`fctx.annexBCancelled`, #2200 Phase 1), but
 * (a) it only recognises a `function` whose direct parent is a `Block`, missing
 * the `if`-clause and `switch` case/default positions, (b) it only recognises a
 * lexical shadow declared at the top level of an enclosing `Block`/case clause,
 * missing loop heads and catch patterns, and (c) being on the FunctionContext it
 * is invisible to *nested* function bodies, which is exactly where the failing
 * reads live.
 *
 * This module is the position-based, whole-SourceFile counterpart: it collects
 * every cancelled site once per source file and answers "is this identifier read
 * unbound?" for any read anywhere in the module, including inside nested
 * closures. It deliberately does NOT fire when the enclosing scope has its own
 * binding for the name (a parameter, a `var`, or a scope-top-level
 * `let`/`const`/`class`/`function`) — in those cases Annex B merely declines to
 * create a *new* binding and the existing one is still readable
 * (`*-skip-param`, `*-skip-early-err` without a suffix).
 */
import { isStrictContext } from "./is-strict-function.js";
import { isVarDeclarationList } from "./var-declaration-lists.js";
import { isFunctionConstructor } from "./new-target-reads.js";
import { opensVarScope } from "./var-scopes.js";
import { ts } from "../ts-api.js";

export interface AnnexBCancelSite {
  /** The cancelled function-declaration name. */
  name: string;
  /** Enclosing var scope (function body / source file) — reads outside it are unrelated. */
  scopeStart: number;
  scopeEnd: number;
  /** The declaring block-ish range — reads INSIDE it still see the block-local function. */
  blockStart: number;
  blockEnd: number;
}

interface AnnexBFunctionScopeSite {
  name: string;
  scopeStart: number;
  scopeEnd: number;
  outerScopeStart: number;
}

/** Is `node` a var-scope boundary (a function, a static block or the source file)? */
const isVarScopeBoundary = (node: ts.Node): boolean =>
  opensVarScope(node) || ts.isSourceFile(node) || ts.isModuleBlock(node);

/** Collect the identifier names bound by a binding name (identifier or pattern). */
function collectBoundNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  for (const el of name.elements) {
    if (ts.isOmittedExpression(el)) continue;
    collectBoundNames(el.name, out);
  }
}

/** Does a statement list bind `name` at its own top level via let/const/class? */
function listBindsLexically(stmts: readonly ts.Statement[], name: string): boolean {
  for (const s of stmts) {
    if (ts.isVariableStatement(s) && !isVarDeclarationList(s.declarationList)) {
      const names = new Set<string>();
      for (const d of s.declarationList.declarations) collectBoundNames(d.name, names);
      if (names.has(name)) return true;
    }
    if (ts.isClassDeclaration(s) && s.name?.text === name) return true;
  }
  return false;
}

/**
 * (#7372) The statements whose declarations a block-like scope binds: a Block's own, or every clause of a `switch`'s
 * CaseBlock, whose LexicallyDeclaredNames span all its clauses (a `let F` in a sibling clause binds `F` for the whole
 * CaseBlock). `undefined` for any other node.
 */
export function blockScopeStatements(node: ts.Block | ts.CaseBlock): readonly ts.Statement[];
export function blockScopeStatements(node: ts.Node): readonly ts.Statement[] | undefined;
export function blockScopeStatements(node: ts.Node): readonly ts.Statement[] | undefined {
  if (ts.isBlock(node)) return node.statements;
  if (ts.isCaseBlock(node)) return node.clauses.flatMap((clause) => clause.statements);
  return undefined;
}

/** Does a `for`/`for-in`/`for-of` head lexically bind `name`? */
function loopHeadBindsLexically(node: ts.Node, name: string): boolean {
  let init: ts.ForInitializer | ts.ForInitializer[] | undefined;
  if (ts.isForStatement(node)) init = node.initializer;
  else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) init = node.initializer;
  else return false;
  if (!init || Array.isArray(init) || !ts.isVariableDeclarationList(init)) return false;
  if (isVarDeclarationList(init)) return false;
  const names = new Set<string>();
  for (const d of init.declarations) collectBoundNames(d.name, names);
  return names.has(name);
}

/**
 * Does a `catch` clause bind `name` in a way that makes a same-named `var`
 * an Early Error? Per B.3.5 a *simple* `catch (F)` still permits `var F`, so
 * only a **destructuring** catch parameter cancels the Annex B extension.
 */
function catchParamCancels(node: ts.Node, name: string): boolean {
  if (!ts.isCatchClause(node)) return false;
  const decl = node.variableDeclaration;
  if (!decl || ts.isIdentifier(decl.name)) return false;
  const names = new Set<string>();
  collectBoundNames(decl.name, names);
  return names.has(name);
}

/**
 * Is `fd` in an Annex B statement position (a `function` that is NOT a direct
 * declaration of its enclosing var scope)? Returns the node whose range counts
 * as the "declaring block" — reads inside it still resolve to the block-local
 * function — or `null` when `fd` is a plain scope-level declaration.
 */
export function annexBDeclaringRange(fd: ts.FunctionDeclaration): ts.Node | null {
  const parent = fd.parent;
  if (!parent) return null;
  if (ts.isBlock(parent)) {
    // Only an ACTUAL function body is a scope-level declaration list. A user
    // BlockStatement directly under a SourceFile is still a block-nested
    // Annex-B position; treating SourceFile as the block's owner used to make
    // eval("{ function f() {} }") look like a plain script declaration.
    const owner = parent.parent;
    if (
      owner &&
      !ts.isSourceFile(owner) &&
      !ts.isModuleBlock(owner) &&
      isVarScopeBoundary(owner) &&
      (owner as ts.FunctionLikeDeclarationBase).body === parent
    ) {
      return null;
    }
    return parent;
  }
  // `switch (x) { case 1: function f() {} }` — the whole CaseBlock is one
  // lexical scope, so that is the range in which the block-local binding lives.
  if (ts.isCaseClause(parent) || ts.isDefaultClause(parent)) return parent.parent;
  // `if (x) function f() {}` / `if (x) …; else function f() {}` (B.3.4) — the
  // declaration is its own implicit block.
  if (ts.isIfStatement(parent) && (parent.thenStatement === fd || parent.elseStatement === fd)) return fd;
  return null;
}

/** The nearest enclosing var scope of `node`, or `null`. */
export function enclosingVarScope(node: ts.Node): ts.Node | null {
  let n: ts.Node | undefined = node.parent;
  while (n && !isVarScopeBoundary(n)) n = n.parent;
  return n ?? null;
}

/** The statement container of a var scope (a function body, or the file itself). */
function scopeStatements(scope: ts.Node): readonly ts.Statement[] {
  if (ts.isSourceFile(scope) || ts.isModuleBlock(scope)) return scope.statements;
  const body = (scope as ts.FunctionLikeDeclarationBase).body;
  if (body && ts.isBlock(body)) return body.statements;
  return [];
}

/**
 * (#6651 C3) Is `name` a FORMAL PARAMETER of the var scope `scope`?
 *
 * B.3.3.1 step 1.a.ii guards the whole web-compat step — the declaration in
 * step 1 AND the `SetMutableBinding` in step 3 — on "**parameterNames does not
 * contain F**". A parameter is therefore categorically different from the
 * `var f` that {@link scopeBindsName} also reports: `var f` gets the step-3
 * assignment (#4131, the `*-existing-var-update` family), a parameter gets
 * nothing at all (the `*-skip-param` / `*-skip-dft-param` families, which
 * assert the parameter still reads 123 AFTER the block ran).
 */
function scopeBindsNameAsParameter(scope: ts.Node, name: string): boolean {
  if (ts.isSourceFile(scope) || ts.isModuleBlock(scope)) return false;
  const params = (scope as ts.FunctionLikeDeclarationBase).parameters;
  if (!params) return false;
  for (const p of params) {
    const names = new Set<string>();
    collectBoundNames(p.name, names);
    if (names.has(name)) return true;
  }
  return false;
}

/**
 * Does the var scope `scope` already bind `name` in its OWN right — a parameter,
 * a `var` anywhere inside it, or a scope-top-level `let`/`const`/`class`/
 * `function`? When it does, Annex B simply declines to create an ADDITIONAL
 * binding; the existing one stays readable, so nothing is cancelled.
 */
export function scopeBindsName(scope: ts.Node, name: string): boolean {
  return (
    scopeBindsNameAsParameter(scope, name) ||
    listBindsLexically(scopeStatements(scope), name) ||
    scopeDeclaresVarOrFunction(scope, name)
  );
}

/** Does the var scope declare `name` with a scope-top-level `function` or a `var` anywhere inside it? */
function scopeDeclaresVarOrFunction(scope: ts.Node, name: string): boolean {
  for (const s of scopeStatements(scope)) {
    if (ts.isFunctionDeclaration(s) && s.name?.text === name) return true;
  }
  // A `var name` ANYWHERE in the scope (var declarations are function-scoped).
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (node !== scope && isVarScopeBoundary(node)) return;
    if (ts.isVariableDeclarationList(node) && isVarDeclarationList(node)) {
      const names = new Set<string>();
      for (const d of node.declarations) collectBoundNames(d.name, names);
      if (names.has(name)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(scope, visit);
  return found;
}

/**
 * Walk from the declaring container up to (but not including) `scope`, looking
 * for a lexical binder of `name` that would make a same-named `var` an Early
 * Error: a `let`/`const`/`class` at the top of an enclosing block or case
 * clause, a lexical loop head, or a destructuring catch parameter.
 */
export function hasInterveningLexicalBinder(from: ts.Node, name: string, scope: ts.Node): boolean {
  let node: ts.Node | undefined = from;
  let child: ts.Node | undefined;
  while (node && node !== scope) {
    const statements = blockScopeStatements(node);
    if (statements && listBindsLexically(statements, name)) return true;
    // A loop head only binds inside the loop BODY, not in its own initializer.
    if (child && (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node))) {
      if ((node as ts.IterationStatement).statement === child && loopHeadBindsLexically(node, name)) return true;
    }
    if (child && ts.isCatchClause(node) && node.block === child && catchParamCancels(node, name)) return true;
    child = node;
    node = node.parent;
  }
  return false;
}

/**
 * (#2200, Annex B B.3.3) Decide whether a block-nested `function` declaration's
 * web-compat outer var-binding is *cancelled*. Returns the declaring `Block` (so
 * the caller can record its position range) when the function sits directly in a
 * `Block` AND an intervening lexical (`let`/`const`/class) binding for the same
 * name exists between that block and the enclosing function/global scope;
 * otherwise `null` (not block-nested, or eligible for the outer binding — left
 * to the unconditional hoist).
 *
 * Per §B.3.3.1 the outer binding is created only when replacing the function
 * with `var F` would not produce an early error. Strict-mode functions get no
 * Annex B outer binding at all, but a *cancelled* binding behaves the same
 * observable way (reading `F` outside the block throws), so strict mode is not
 * gated here.
 *
 * (#3980) This is the narrow, per-`FunctionContext` detector used by the hoist
 * pass; `collectAnnexBCancelSites` below is the whole-`SourceFile` superset that
 * also covers `if`-clause / `switch`-clause declaration positions, lexical loop
 * heads, destructuring `catch` parameters, and reads inside nested closures.
 */
export function annexBHoistCancels(fnDecl: ts.FunctionDeclaration): ts.Block | null {
  const name = fnDecl.name?.text;
  if (!name || !fnDecl.body) return null;
  const block = fnDecl.parent;
  // Must be directly inside a Block (not the function body itself, not a case
  // clause statement list, etc.). A direct function-body decl keeps its hoist.
  if (!ts.isBlock(block)) return null;
  const owner = block.parent;
  if (
    owner &&
    !ts.isSourceFile(owner) &&
    !ts.isModuleBlock(owner) &&
    isVarScopeBoundary(owner) &&
    (owner as ts.FunctionLikeDeclarationBase).body === block
  ) {
    return null; // block IS the fn body → direct decl
  }

  // (#3980) Annex B declining to create the web-compat var binding does NOT make
  // the name unbound when the enclosing var scope ALREADY binds it — a parameter
  // (`*-skip-param`), a `var f`, or a scope-top-level `let f` (`*-skip-early-err`
  // without a suffix). The pre-existing binding stays readable, so cancelling
  // here wrongly turned every read into a ReferenceError. This bail-out also
  // subsumes (and corrects) the former §B.3.3 param-exclusion branch, which used
  // to *cancel* on a same-named parameter.
  const scope = enclosingVarScope(fnDecl);
  if (scope && scopeBindsName(scope, name)) return null;

  // The block that holds the function may itself carry a sibling lexical shadow.
  if (listBindsLexically(block.statements, name)) return block;

  // Walk up from the holding block to the enclosing fn/global, checking each
  // intervening Block / CaseBlock for a lexical binding.
  let node: ts.Node = block.parent;
  while (node && !isVarScopeBoundary(node)) {
    const statements = blockScopeStatements(node);
    if (statements && listBindsLexically(statements, name)) return block;
    node = node.parent;
  }
  return null;
}

/**
 * (#4131) B.3.3.1 step 3 — the half of Annex B that is an *assignment*, not a
 * declaration.
 *
 * `collectAnnexBCancelSites` below answers "does this name read as UNBOUND?".
 * This answers the complementary question: when the enclosing var scope ALREADY
 * binds the name, B.3.3.1 step 3.f still requires that *evaluating* the
 * block-nested `function F` perform `fenvRec.SetMutableBinding(F, fobj, false)`
 * on that existing binding. The compiler modelled only the "create a new
 * web-compat binding" half (`annexBBlockNestedEligible` below, which bails
 * outright when the name already has a local) — so `var f = 123` in the same scope never saw the
 * function object, and every `annexB/language/*-existing-var-update` test read
 * the var's own value instead.
 *
 * Restricted to FUNCTION var scopes on purpose. A script-scope `var` is a module
 * GLOBAL, not a local, and its representation is decided by a different path;
 * widening the local carrier for it produced `local.tee expected (ref null N),
 * found global.get of type f64` (measured on the 5 `global-code/if-*` files).
 * Global-scope B.3.3.1 step 3 is real and still unimplemented — see #4131.
 *
 * Deliberately shares `annexBDeclaringRange` with the cancellation collector, so
 * the Block / `if`-clause / `switch`-clause position set is defined exactly once.
 * The `if` and `switch` positions are why this could not simply be added to
 * `annexBBlockNestedEligible`, which only recognises a direct `Block` parent.
 */
export function annexBUpdatesExistingVarBinding(fd: ts.FunctionDeclaration): boolean {
  const name = fd.name?.text;
  if (!name || !fd.body) return false;
  if (annexBDeclaringRange(fd) === null) return false;
  const scope = enclosingVarScope(fd);
  if (!scope || ts.isSourceFile(scope) || ts.isModuleBlock(scope)) return false;
  // A cancelled extension creates NO binding and updates none either (B.3.3.1
  // step 1.a.ii skips the whole step-3 replacement).
  if (hasInterveningLexicalBinder(fd.parent, name, scope)) return false;
  // (#6651 C3) B.3.3.1 step 1.a.ii — `parameterNames does not contain F`.
  // Measured: with the parameter on an `f64` slot the step-3 store was dropped
  // by the type mismatch and the eight `*-func-skip-dft-param.js` rows passed
  // by accident; widening that slot to externref made the store land and
  // `after` read the function object instead of 123.
  if (scopeBindsNameAsParameter(scope, name)) return false;
  return scopeBindsName(scope, name);
}

const SCOPE_UPDATE_CACHE = new WeakMap<ts.Node, Set<string>>();

/**
 * (#4131) The names in `scope` that some Annex B statement-position `function`
 * declaration must write back to an ALREADY-EXISTING var binding. Memoized per
 * var scope; the result is almost always empty, so ordinary code pays one walk
 * per scope and no allocation beyond the shared empty set.
 */
export function annexBExistingVarUpdateNames(scope: ts.Node): ReadonlySet<string> {
  const cached = SCOPE_UPDATE_CACHE.get(scope);
  if (cached) return cached;
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    // Test the node BEFORE the boundary guard: a `FunctionDeclaration` IS a var
    // scope boundary, so guarding first would skip the very declarations this
    // walk is looking for (measured: the set came back empty for every case).
    if (ts.isFunctionDeclaration(node) && node.name && node.body && annexBUpdatesExistingVarBinding(node)) {
      names.add(node.name.text);
    }
    // Do not descend into a nested var scope — its own Annex B declarations
    // belong to ITS binding set, not this one.
    if (node !== scope && isVarScopeBoundary(node)) return;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(scope, visit);
  SCOPE_UPDATE_CACHE.set(scope, names);
  return names;
}

const CACHE = new WeakMap<ts.SourceFile, AnnexBCancelSite[]>();
const FUNCTION_SCOPE_CACHE = new WeakMap<ts.SourceFile, AnnexBFunctionScopeSite[]>();

/** Shared empty result for callers with no SourceFile — never mutated. */
const NO_SITES: AnnexBCancelSite[] = [];

/**
 * Collect every Annex B B.3.3 site in `sf` whose web-compat var binding is
 * cancelled AND whose enclosing scope has no other binding for the name — i.e.
 * every name that must read as *unbound* outside its declaring block.
 * Memoized per SourceFile; the result is almost always empty.
 *
 * `sf` is OPTIONAL because the only caller derives it from
 * `identifier.getSourceFile()`, which returns `undefined` for a **synthesized**
 * identifier — one the compiler manufactured during a desugaring, with no
 * `parent` chain to walk up. Those are common (`with`, `eval`, receiver and
 * `this` rewrites, …) and they carry no source position, so no Annex B question
 * can be asked about them: answer "no sites" and, critically, do NOT touch the
 * `WeakMap`. `CACHE.set(undefined, …)` throws `TypeError: Invalid value used as
 * weak map key`, which `compileExpressionBody`'s speculative catch converts into
 * `Internal error compiling expression` — i.e. a **compile_error for the whole
 * file**. Un-guarded, this fired on 666 test262 files that have nothing to do
 * with Annex B (152 of them `pass` → `compile_error`); see #4091.
 */
export function collectAnnexBCancelSites(sf: ts.SourceFile | undefined): AnnexBCancelSite[] {
  if (!sf) return NO_SITES;
  const cached = CACHE.get(sf);
  if (cached) return cached;
  const sites: AnnexBCancelSite[] = [];
  // (scope,name) pairs for which SOME Annex B declaration in the same scope IS
  // eligible — that one creates the web-compat var binding, so a *sibling*
  // cancelled declaration of the same name does not leave the name unbound.
  // (`staging/sm/lexical-environment/block-scoped-functions-annex-b-notapplicable.js`.)
  const eligible = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      const name = node.name.text;
      const range = annexBDeclaringRange(node);
      if (range) {
        const scope = enclosingVarScope(node);
        // `hasInterveningLexicalBinder` walks only the ancestor chain and is
        // almost always false, so it gates the subtree-walking `scopeBindsName`.
        if (scope) {
          // A FunctionDeclaration directly in a switch CaseBlock is a lexical
          // declaration in strict code, not an Annex B web-compat var binding.
          // The CaseBlock environment is active only while the switch runs, so
          // reads before/after the switch must remain unresolved.  The ordinary
          // hoist walk still needs to compile the declaration for in-switch
          // references; record only the position-sensitive unbound read rule
          // here.  Annex B's relaxed treatment is explicitly non-strict
          // (ECMA-262 B.3.2.5/B.3.2.6), so preserve the existing eligible path
          // for the sloppy primary variant.
          // (#5271 step 8) The same rule for a strict BLOCK: B.3.3's relaxed
          // treatment is explicitly non-strict, so a function declared in a
          // strict block is a LEXICAL declaration of that block and its name is
          // unbound outside it (`global-code/block-decl-strict`). Only the
          // position-sensitive unbound-read rule is recorded; the hoist walk
          // still compiles the declaration for in-block references.
          const strictSwitchFunction =
            isStrictContext(node) &&
            (ts.isCaseClause(node.parent) || ts.isDefaultClause(node.parent) || ts.isBlock(node.parent));
          if (strictSwitchFunction && !scopeBindsName(scope, name)) {
            sites.push({
              name,
              scopeStart: scope.getStart(sf),
              scopeEnd: scope.getEnd(),
              blockStart: range.getStart(sf),
              blockEnd: range.getEnd(),
            });
          } else if (!strictSwitchFunction && !hasInterveningLexicalBinder(node.parent, name, scope)) {
            eligible.add(`${scope.getStart(sf)}:${name}`);
          } else if (!scopeBindsName(scope, name)) {
            sites.push({
              name,
              scopeStart: scope.getStart(sf),
              scopeEnd: scope.getEnd(),
              blockStart: range.getStart(sf),
              blockEnd: range.getEnd(),
            });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  const kept = eligible.size === 0 ? sites : sites.filter((s) => !eligible.has(`${s.scopeStart}:${s.name}`));
  CACHE.set(sf, kept);
  return kept;
}

/**
 * Is `name` bound by some scope BETWEEN the read at `id` and the cancelled
 * site's var scope (which starts at `scopeStart`)? A nested closure with its own
 * parameter/`var`/`let` named `name`, or a read sitting inside a block that
 * lexically binds `name`, resolves normally and must not be cancelled.
 */
function boundByInterveningScope(id: ts.Identifier, name: string, scopeStart: number): boolean {
  const sf = id.getSourceFile();
  let node: ts.Node | undefined = id.parent;
  let child: ts.Node = id;
  while (node && node.getStart(sf) > scopeStart) {
    // (#4618) A block-level FUNCTION DECLARATION is a lexical binding of its
    // block (§14.2.3 sloppy-web-compat included) — without counting it here, a
    // read inside `try { function ParentComponent(){…} … PC … }` was condemned
    // by a SAME-NAMED Annex B site in a DIFFERENT sibling function (react's
    // repeated ParentComponent/ComponentRendering* test components), throwing
    // "X is not defined" for a perfectly bound read.
    const blockStatements = blockScopeStatements(node);
    if (blockStatements !== undefined) {
      if (listBindsLexically(blockStatements, name)) return true;
      for (const stmt of blockStatements) {
        if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) return true;
      }
    }
    if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      if (loopHeadBindsLexically(node, name)) return true;
    }
    if (ts.isCatchClause(node) && node.variableDeclaration) {
      const names = new Set<string>();
      collectBoundNames(node.variableDeclaration.name, names);
      if (names.has(name)) return true;
    }
    if (isVarScopeBoundary(node) && !ts.isSourceFile(node) && scopeBindsName(node, name)) return true;
    // A function declaration/expression's own name is in scope in its body.
    if (
      (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
      node.name?.text === name &&
      node.body === child
    ) {
      return true;
    }
    child = node;
    node = node.parent;
  }
  return false;
}

/**
 * Should a value read of `id` throw ReferenceError because Annex B declined to
 * create the web-compat var binding for that name? `sites` comes from
 * `collectAnnexBCancelSites`; an empty array short-circuits to `false`.
 */
export function annexBReadIsUnbound(sites: readonly AnnexBCancelSite[], id: ts.Identifier): boolean {
  if (sites.length === 0) return false;
  const name = id.text;
  const pos = id.getStart(id.getSourceFile());
  for (const s of sites) {
    if (s.name !== name) continue;
    if (pos < s.scopeStart || pos >= s.scopeEnd) continue;
    if (pos >= s.blockStart && pos < s.blockEnd) continue;
    if (boundByInterveningScope(id, name, s.scopeStart)) continue;
    return true;
  }
  return false;
}

/** A cancelled Annex B declaration explains the conservative scope walk's apparent binding.
 * Check every outer lexical record as well: cancelling one declaration must never hide an outer binding. */
export function cancelledAnnexBReadHasNoEnclosingBinding(id: ts.Identifier): boolean {
  return (
    annexBReadIsUnbound(collectAnnexBCancelSites(id.getSourceFile()), id) && !boundByInterveningScope(id, id.text, -1)
  );
}

/** Whether a declaration of `id`'s own Script binds it before the Script's variable environment: a block or switch,
 * a loop head, a catch, a nested function, or a lexical declaration at the Script's top level. */
export function boundInScript(id: ts.Identifier): boolean {
  return boundByInterveningScope(id, id.text, -1) || listBindsLexically(id.getSourceFile().statements, id.text);
}

/**
 * Annex B's synthetic var binding belongs to the function activation that
 * contains the statement-position declaration. TypeScript resolves some
 * `if (...) function f(){}` symbols beyond that function expression, so a
 * later source-level read can otherwise reuse the lifted `funcMap` entry as if
 * `f` were global. Record those function-local names and reject reads outside
 * their owning activation when the outer scope has no independent binding.
 */
export function annexBReadEscapesFunctionScope(id: ts.Identifier): boolean {
  const sf = id.getSourceFile();
  if (!sf) return false;
  let sites = FUNCTION_SCOPE_CACHE.get(sf);
  if (!sites) {
    sites = [];
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.name && node.body && annexBDeclaringRange(node) !== null) {
        const scope = enclosingVarScope(node);
        if (scope && !ts.isSourceFile(scope) && !ts.isModuleBlock(scope)) {
          const outerScope = enclosingVarScope(scope);
          if (outerScope && !scopeBindsName(outerScope, node.name.text)) {
            sites!.push({
              name: node.name.text,
              scopeStart: scope.getStart(sf),
              scopeEnd: scope.getEnd(),
              outerScopeStart: outerScope.getStart(sf),
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(sf, visit);
    FUNCTION_SCOPE_CACHE.set(sf, sites);
  }

  if (sites.length === 0) return false;
  const pos = id.getStart(sf);
  for (const site of sites) {
    if (site.name !== id.text) continue;
    if (pos >= site.scopeStart && pos < site.scopeEnd) continue;
    if (boundByInterveningScope(id, id.text, site.outerScopeStart)) continue;
    return true;
  }
  return false;
}

/** (#7372 slice 2) One Annex B block function of a var scope and what §B.3.2 gives it. */
export interface AnnexBBlockFunction {
  readonly declaration: ts.FunctionDeclaration & { readonly name: ts.Identifier };
  /** The scope its block binding belongs to ({@link annexBDeclaringRange}): a Block, a CaseBlock, or the `if` clause. */
  readonly scope: ts.Node;
  /**
   * Whether evaluating the declaration writes the var scope's binding of its name (§B.3.2.1 / §B.3.2.2): a plain
   * function in sloppy code, `var F` in its place would raise no early error, and the name is not a parameter's.
   */
  readonly writesVar: boolean;
  /** Whether the var scope already declares the name (a `var`, or a function at its top level): no new var binding. */
  readonly varExists: boolean;
}

const BLOCK_FUNCTIONS_CACHE = new WeakMap<ts.Node, readonly AnnexBBlockFunction[]>();

/**
 * (#7372 slice 2) The Annex B block functions of the var scope `varScope` (a function or a source file) in source
 * order, outside nested var scopes.
 */
export function annexBBlockFunctions(varScope: ts.Node): readonly AnnexBBlockFunction[] {
  const cached = BLOCK_FUNCTIONS_CACHE.get(varScope);
  if (cached) return cached;
  const found: AnnexBBlockFunction[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      const scope = annexBDeclaringRange(node);
      if (scope) {
        const varExists = scopeDeclaresVarOrFunction(varScope, node.name.text);
        found.push({
          declaration: node as AnnexBBlockFunction["declaration"],
          scope,
          writesVar: writesVar(node, varScope),
          varExists,
        });
      }
    }
    if (isVarScopeBoundary(node)) return;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(varScope, visit);
  BLOCK_FUNCTIONS_CACHE.set(varScope, found);
  return found;
}

/**
 * (#9417) Whether a function inside `node` gets a `var` from a function in one of its blocks, by a name that `isBound`
 * for that function: `function f() { { function g() {} } return g; }` beside another `g`. The checker reads every file as
 * strict code, where the name stays in the block, and takes the `g` that `f` returns for the outer one.
 */
export function hidesNameByBlockFunction(
  node: ts.Node,
  isBound: (name: string, varScope: ts.Node) => boolean,
): boolean {
  return (
    (ts.isFunctionLike(node) &&
      annexBBlockFunctions(node).some(
        ({ declaration, writesVar, varExists }) => writesVar && !varExists && isBound(declaration.name.text, node),
      )) ||
    ts.forEachChild(node, (child) => hidesNameByBlockFunction(child, isBound)) === true
  );
}

/** Whether a script-level declaration contributes a name to its var scope. */
export function isScriptVarFunction(source: ts.SourceFile, declaration: ts.FunctionDeclaration): boolean {
  return annexBDeclaringRange(declaration) === null || writesVar(declaration, source);
}

/** Whether a block around the one that declares `declaration` declares a function of its name too, lexically. */
function outerBlockDeclaresFunction(declaration: ts.FunctionDeclaration, varScope: ts.Node): boolean {
  const { text } = declaration.name!;
  const { body } = varScope as { readonly body?: ts.Node };
  for (let node = annexBDeclaringRange(declaration)!.parent; node !== varScope && node !== body; node = node.parent)
    if (blockScopeStatements(node)?.some((s) => ts.isFunctionDeclaration(s) && s.name?.text === text)) return true;
  return false;
}

function writesVar(declaration: ts.FunctionDeclaration, varScope: ts.Node): boolean {
  const name = declaration.name!.text;
  return (
    isFunctionConstructor(declaration) &&
    !isStrictContext(declaration.parent) &&
    !outerBlockDeclaresFunction(declaration, varScope) &&
    !hasInterveningLexicalBinder(declaration.parent, name, varScope) &&
    !listBindsLexically(scopeStatements(varScope), name) &&
    !scopeBindsNameAsParameter(varScope, name)
  );
}

/**
 * (#7372 slice 2a-3) Whether evaluating an Annex B block function of the script `sourceFile` writes its var scope's
 * binding of `name` (§B.3.2.2): a write no identifier spells.
 */
export function annexBWritesScriptBinding(sourceFile: ts.SourceFile, name: string): boolean {
  return annexBBlockFunctions(sourceFile).some((entry) => entry.writesVar && entry.declaration.name.text === name);
}

/**
 * (#2552) Is the block-fn name `name` OBSERVED at function scope OUTSIDE its
 * declaring `block`? — i.e. is there a value reference to `name` somewhere in the
 * enclosing Annex-B scope (the nearest function/global boundary containing
 * `block`) that is NOT lexically inside `block` and NOT the declaration's own
 * name?
 *
 * This is the #2552 narrowing. Phase 2 (PR #1769) pre-allocated the outer
 * var-binding (an externref TDZ local + an i32 flag) for EVERY structurally
 * eligible block-nested function. That perturbed local-index layout for the
 * dominant test262 harness shape — a function that merely *contains* a
 * block-nested helper (Array-method and dstr test files wrap assertions + fns
 * in blocks) — and the full gate flagged -1180 (`wasm_compile`/`null_deref` in
 * `Array/prototype` + dstr buckets). The outer binding is only OBSERVABLE via a
 * reference to `name` outside the block; when there is none, the pre-Phase-2
 * codegen (no alloc, no flag, no `annexBOuterBindings` entry) is fully correct
 * and must stay byte-identical. Restricting allocation to the observed case
 * keeps the hot path untouched while still implementing the case-B lifecycle
 * where it is actually visible.
 */
function annexBNameObservedOutsideRange(name: string, declaringRange: ts.Node): boolean {
  // Find the enclosing Annex-B scope (function body / source file) holding `block`.
  const scope = enclosingVarScope(declaringRange);
  if (!scope) return false;
  // For a function-like boundary, scan its body; for SourceFile/ModuleBlock, the
  // node itself is the statement container.
  const scanRoot: ts.Node =
    !ts.isSourceFile(scope) && !ts.isModuleBlock(scope) && "body" in scope
      ? ((scope as ts.FunctionLikeDeclarationBase).body ?? scope)
      : scope;

  let observed = false;
  const visit = (node: ts.Node): void => {
    if (observed) return;
    // Do not descend into the declaring block itself — references there are the
    // function's own scope, not the outer binding.
    if (node === declaringRange) return;
    // Do not cross into a NESTED function scope (it has its own bindings; a
    // same-named decl there shadows and is handled on its own pass). The
    // `scanRoot` boundary itself is allowed (we started inside it).
    if (node !== scanRoot && isVarScopeBoundary(node)) return;
    if (ts.isIdentifier(node) && node.text === name && isAnnexBValueReference(node)) {
      observed = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(scanRoot, visit);
  return observed;
}

/**
 * (#2552) True when identifier `id` is a value *reference* that could observe the
 * Annex B outer binding — excludes property names (`obj.F`, `{F: …}`),
 * declaration names (the binding sites), and labels. A bare `F`, `typeof F`,
 * `F()`, `F` as an argument, etc. count.
 */
export function isAnnexBValueReference(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return false;
  if (ts.isQualifiedName(parent) && parent.right === id) return false;
  if ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === id) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === id) return false;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isBindingElement(parent)) &&
    (parent as { name?: ts.Node }).name === id
  ) {
    return false;
  }
  if (
    (ts.isLabeledStatement(parent) || ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) &&
    parent.label === id
  ) {
    return false;
  }
  return true;
}

/**
 * (#2552) Does the enclosing Annex-B scope (the nearest function body / global
 * holding `block`) already declare a function-scoped `var name` or direct
 * `function name`? Per Annex B B.3.3 step 2 ("If instantiatedVarNames does not
 * contain F"), a block-nested `function F` creates NO fresh outer binding when
 * either already exists — the declaration uses that instantiated binding.
 * `var` declarations hoist function-wide, so a `var F` ANYWHERE in the
 * enclosing scope (including nested blocks) counts, but NOT one inside a nested
 * function scope. A direct function declaration is likewise part of the
 * enclosing scope's instantiated names. Excluding these cases keeps the
 * existing binding as the single home for `F`; allocating a separate externref
 * outer binding on top of it either desyncs its type or masks its eagerly
 * initialized function value with `undefined`.
 */
export function annexBSameNameDirectFunctionInScope(
  name: string,
  declaringRange: ts.Node,
): ts.FunctionDeclaration | undefined {
  const scope = enclosingVarScope(declaringRange);
  if (!scope) return undefined;
  const scanRoot: ts.Node =
    !ts.isSourceFile(scope) && !ts.isModuleBlock(scope) && "body" in scope
      ? ((scope as ts.FunctionLikeDeclarationBase).body ?? scope)
      : scope;
  if (!ts.isSourceFile(scanRoot) && !ts.isModuleBlock(scanRoot) && !ts.isBlock(scanRoot)) return undefined;
  return scanRoot.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name && !!statement.body,
  );
}

function annexBSameNameVarOrFunctionInScope(name: string, declaringRange: ts.Node): boolean {
  // No canonical Annex B declaring range may mask an already-instantiated
  // direct function while its nested declaration is recursively hoisted.
  if (annexBSameNameDirectFunctionInScope(name, declaringRange)) {
    return true;
  }
  const scope = enclosingVarScope(declaringRange);
  if (!scope) return false;
  const scanRoot: ts.Node =
    !ts.isSourceFile(scope) && !ts.isModuleBlock(scope) && "body" in scope
      ? ((scope as ts.FunctionLikeDeclarationBase).body ?? scope)
      : scope;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    // Do not descend into a nested function scope (its `var name` is a different
    // binding). The scanRoot boundary itself is allowed (we started inside it).
    if (node !== scanRoot && isVarScopeBoundary(node)) return;
    if (ts.isVariableStatement(node) && isVarDeclarationList(node.declarationList)) {
      for (const d of node.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === name) {
          found = true;
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(scanRoot, visit);
  return found;
}

/**
 * (#2200 Phase 2) Is `fnDecl` a block-nested function that IS eligible for the
 * Annex B web-compat outer var-binding (block-nested AND not cancelled)? Returns
 * the declaring `Block` (for the pre-allocation / decl-site init), else `null`
 * (direct function-body decl, or cancelled — Phase 1 handles the latter).
 *
 * (#2552) ADDITIONALLY narrowed: the outer binding is only allocated when the
 * name is OBSERVED outside the declaring block (see
 * `annexBNameObservedOutsideBlock`). A block-fn whose name is never referenced
 * at function scope outside its block needs no outer binding, so it stays
 * byte-identical to pre-Phase-2 codegen — this is what avoids the -1180 hot-path
 * regression. The name must ALSO not be reassigned inside its block (see
 * `annexBNameReassignedInBlock`) — the mutable-binding split is beyond the
 * single-slot flag-gated machinery and reverts to the (passing) pre-Phase-2 path.
 */
export function annexBBlockNestedEligible(fnDecl: ts.FunctionDeclaration): ts.Node | null {
  const name = fnDecl.name?.text;
  if (!name || !fnDecl.body) return null;
  const declaringRange = annexBDeclaringRange(fnDecl);
  if (declaringRange === null) return null;
  if (annexBHoistCancels(fnDecl) !== null) return null; // cancelled → Phase 1, no outer binding
  const scope = enclosingVarScope(fnDecl);
  if (scope && hasInterveningLexicalBinder(fnDecl.parent, name, scope)) return null;
  if (!annexBNameObservedOutsideRange(name, declaringRange)) return null; // (#2552) not observed → no binding
  // The block function's own lexical binding may be reassigned by its body;
  // that does not mutate the Annex-B outer var binding. Keep the declaration
  // on the TDZ/closure path so the outer value remains callable after the
  // block's function activation changes its self binding.
  if (annexBSameNameVarOrFunctionInScope(name, declaringRange)) return null; // (#2552) existing F → use it
  return declaringRange;
}
