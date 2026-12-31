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
import { containsArguments } from "./identifier-positions.js";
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

const CACHE = new WeakMap<ts.SourceFile, AnnexBCancelSite[]>();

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
          // B.3.2.1 gives a block function a var binding in sloppy code alone, and (#9759) only a plain one: in strict
          // code (#5271), and as a generator or an async function, it is a lexical declaration of its block or case
          // block, and its name is unbound outside. The hoist walk still compiles it for the references inside.
          const lexicalOnly =
            (isStrictContext(node) || !isFunctionConstructor(node)) &&
            (ts.isCaseClause(node.parent) || ts.isDefaultClause(node.parent) || ts.isBlock(node.parent));
          if (!lexicalOnly && !hasInterveningLexicalBinder(node.parent, name, scope)) {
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

/** Whether evaluating the declaration gives the var scope a binding that nothing else there declares. */
export const addsVar = ({ writesVar, varExists }: AnnexBBlockFunction): boolean => writesVar && !varExists;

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
      annexBBlockFunctions(node).some((fn) => addsVar(fn) && isBound(fn.declaration.name.text, node))) ||
    ts.forEachChild(node, (child) => hidesNameByBlockFunction(child, isBound)) === true
  );
}

/**
 * The function that `name` means from outside the block that declares it, by the `var` that it gives the function or file
 * around the block. `declared` is the declaration that strict code finds, which counts where it is nearer.
 */
export function blockFunctionNamed(
  name: ts.Identifier,
  declared: ts.Node | undefined,
): AnnexBBlockFunction["declaration"] | undefined {
  for (let child: ts.Node = name, scope = child.parent; scope; child = scope, scope = child.parent) {
    if (!isVarScopeBoundary(scope)) continue;
    if (declared && ts.findAncestor(declared.parent, (node) => node === scope)) return undefined;
    // The name of a function, its parameters and their default values do not see the names of its body.
    const isInBody = !opensVarScope(scope) || scope.body === child;
    const found =
      isInBody && annexBBlockFunctions(scope).find((fn) => fn.declaration.name.text === name.text && addsVar(fn));
    if (found) return found.declaration;
  }
  return undefined;
}

/** Whether a script-level declaration contributes a name to its var scope. */
export function isScriptVarFunction(source: ts.SourceFile, declaration: ts.FunctionDeclaration): boolean {
  return annexBDeclaringRange(declaration) === null || writesVar(declaration, source);
}

/** Whether `node` is a var scope, or the block of one. */
const isScopeBody = (node: ts.Node): boolean =>
  isVarScopeBoundary(node) || (ts.isBlock(node) && opensVarScope(node.parent));

/** Whether a block around the one that declares `declaration` declares a function of its name too, lexically. */
function outerBlockDeclaresFunction(declaration: ts.FunctionDeclaration): boolean {
  const { text } = declaration.name!;
  // The body of a rewritten `with` keeps the parents it had, which do not lead to the scope that is asked about.
  for (let node = annexBDeclaringRange(declaration)!.parent; !isScopeBody(node); node = node.parent)
    if (blockScopeStatements(node)?.some((s) => ts.isFunctionDeclaration(s) && s.name?.text === text)) return true;
  return false;
}

function writesVar(declaration: ts.FunctionDeclaration, varScope: ts.Node): boolean {
  const name = declaration.name!.text;
  return (
    isFunctionConstructor(declaration) &&
    !isStrictContext(declaration.parent) &&
    !outerBlockDeclaresFunction(declaration) &&
    !hasInterveningLexicalBinder(declaration.parent, name, varScope) &&
    !listBindsLexically(scopeStatements(varScope), name) &&
    !scopeBindsNameAsParameter(varScope, name) &&
    !(name === "arguments" && parametersReadArguments(varScope))
  );
}

/**
 * (#10096) Whether a parameter's expression reads `arguments`, whose binding is then another than the body's (§10.2.11
 * step 28). js2 has one binding, so a block function of that name does not replace it there.
 */
const parametersReadArguments = (varScope: ts.Node): boolean =>
  ts.isFunctionLike(varScope) && varScope.parameters.some(containsArguments);

/**
 * (#7372 slice 2a-3) Whether evaluating an Annex B block function of the script `sourceFile` writes its var scope's
 * binding of `name` (§B.3.2.2): a write no identifier spells.
 */
export function annexBWritesScriptBinding(sourceFile: ts.SourceFile, name: string): boolean {
  return annexBBlockFunctions(sourceFile).some((entry) => entry.writesVar && entry.declaration.name.text === name);
}
