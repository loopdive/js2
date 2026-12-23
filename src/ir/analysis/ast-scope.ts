// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pure-AST scope + free-variable walks, lifted BELOW the IR (#4601 route 1).
 *
 * ## Why this module exists
 *
 * These four walks — "which nodes open a function scope?", "what does this
 * function declare?", "which identifiers does this subtree reference?", "what
 * names does this binding pattern bind?" — are shared vocabulary: the legacy
 * codegen path and the IR front-end both need them, and neither of them is
 * codegen. They lived in `src/codegen/closures.ts` (3,984 LOC, `CodegenContext`
 * throughout) purely for historical reasons, which made every IR-side consumer
 * of a predicate built on top of them an inverted `ir -> codegen` import edge.
 *
 * `src/codegen/statements/loop-analysis.ts` was the concrete blocker: it is
 * pure-AST from top to bottom and five `src/ir/` modules import it, but it
 * could not move below the IR while its own two dependencies
 * (`collectReferencedIdentifiers` here, `collectPatternBindingNames` from
 * `codegen/statements/tdz.ts`) sat in `CodegenContext`-typed homes. Lifting
 * that leaf closure is what this file is.
 *
 * ## What is (and is not) here
 *
 * Nothing takes a `CodegenContext` / `FunctionContext` / `ts.TypeChecker`,
 * nothing emits Wasm: a `ts.Node` in, names or scopes out. The old homes
 * re-export the lifted names, so every existing codegen consumer keeps
 * importing exactly what it imported before. The lexical resolution walk below
 * them (`resolvesToSourceBinding`, `argumentsObjectOwner`) is IR-only.
 *
 * Same precedent as `src/ir/js-tag.ts` (#3113 slice 1) and
 * `src/ir/async/async-static.ts` / `src/ir/regexp/regexp-runtime-contract.ts` (#3113 S2):
 * move the shared vocabulary below the IR rather than routing a new edge
 * through the bridge.
 */
import {
  annexBBlockFunctions,
  annexBDeclaringRange,
  isScriptVarFunction,
} from "../../shared/annexb-block-functions.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import {
  hasDynamicScope,
  identifierWritesOf,
  occurrenceIsWriteTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isAmbientDeclaration } from "../../shared/ambient-declarations.js";
import { isModuleSourceFile, isSimpleParameterList } from "../../shared/is-strict-function.js";
import { forEachChild, ts } from "../../ts-api.js";
import { addFunctionOwnLocals, registerOwnLocalsCollector } from "./binding-info.js";

/** True for nodes that introduce a new function scope (params + body locals). */
export function isFunctionScopeBoundary(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

/** Collect every identifier a binding pattern binds, at any depth, into `names`. */
export function collectBindingPatternNames(pattern: ts.BindingPattern, names: Set<string>): void {
  for (const name of collectPatternBindingNames(pattern)) names.add(name);
}

/**
 * #1452 — Walk a binding pattern (array / object / nested / rest) and yield
 * every identifier name that the pattern binds. `{a: y}` introduces `y`,
 * not `a`. `[...rest]` introduces `rest`. Used to drive the bulk TDZ-flip
 * step that runs after a binding-pattern destructure completes.
 */
export function* collectPatternBindingNames(name: ts.BindingName): Iterable<string> {
  if (ts.isIdentifier(name)) {
    yield name.text;
    return;
  }
  if (ts.isArrayBindingPattern(name)) {
    for (const el of name.elements) {
      if (ts.isOmittedExpression(el)) continue;
      yield* collectPatternBindingNames(el.name);
    }
    return;
  }
  if (ts.isObjectBindingPattern(name)) {
    for (const el of name.elements) {
      // For `{a: y}` el.name is `y`; for `{a}` el.name is also `a`.
      // For `{...rest}` el.name is the rest identifier. Either way
      // walking el.name covers every introduced binding.
      yield* collectPatternBindingNames(el.name);
    }
  }
}

/**
 * Collect names that are LOCALLY DECLARED inside a function-like node's scope.
 * Used to compute the shadow set for free-variable analysis.
 *
 * Includes:
 *   - parameter binding identifiers (function-scoped)
 *   - `var` declarations anywhere in the body (function-scoped)
 *   - top-level `function`/`class` declarations in the body
 *
 * Does NOT cross nested function boundaries, nor any other node `stopsAt` names.
 *
 * Conservatively excludes block-scoped `let`/`const` since they only shadow
 * within their block, and adding them to the function-wide shadow set would
 * incorrectly mask legitimate outer captures.
 */
export function collectFunctionOwnLocals(
  funcLike: ts.Node,
  out: Set<string>,
  stopsAt: (node: ts.Node) => boolean = isFunctionScopeBoundary,
): void {
  if (!isFunctionScopeBoundary(funcLike) && !stopsAt(funcLike)) return;
  const decl = funcLike as ts.SignatureDeclaration;
  // Params (including destructuring binding identifiers)
  for (const p of decl.parameters ?? []) addBindingNames(p.name, out);
  // Body var/function/class decls. Concise arrow bodies are expressions — no decls.
  const body = (decl as { body?: ts.Node | undefined }).body;
  if (body && ts.isBlock(body)) {
    for (const stmt of body.statements) {
      collectVarAndTopLevelDecls(stmt, out, /*atTopLevel=*/ true, stopsAt);
    }
  }
}

// (#2103) Back the shared binding-info oracle with the own-locals collector
// above. Registered once at module load; the oracle memoizes per function node
// so the repeated per-scope-boundary calls inside the identifier walks below
// (and across all other lowerings) reuse a single computed set.
registerOwnLocalsCollector(collectFunctionOwnLocals);

function isVarList(list: ts.VariableDeclarationList): boolean {
  return !(list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const));
}

function addBindingNames(name: ts.BindingName, out: Set<string>): void {
  for (const bound of collectPatternBindingNames(name)) out.add(bound);
}

/** Every name a declaration list binds, through its binding patterns. */
function addDeclaratorNames(list: ts.VariableDeclarationList, out: Set<string>): void {
  for (const declaration of list.declarations) addBindingNames(declaration.name, out);
}

/**
 * Recursively collect `var` declarations (function-scoped) and top-level
 * `function`/`class` declarations from a node tree, without crossing nested
 * function scope boundaries.
 */
function collectVarAndTopLevelDecls(
  node: ts.Node,
  out: Set<string>,
  atTopLevel: boolean,
  stopsAt: (node: ts.Node) => boolean = isFunctionScopeBoundary,
): void {
  if (stopsAt(node)) return; // do not cross
  if (ts.isVariableStatement(node)) {
    if (isVarList(node.declarationList)) addDeclaratorNames(node.declarationList, out);
    // Initializers may contain nested functions — keep walking but we won't
    // descend into their bodies (boundary check above).
    for (const d of node.declarationList.declarations) {
      if (d.initializer) collectVarAndTopLevelDecls(d.initializer, out, false, stopsAt);
    }
    return;
  }
  if (ts.isForStatement(node) && node.initializer && ts.isVariableDeclarationList(node.initializer)) {
    if (isVarList(node.initializer)) addDeclaratorNames(node.initializer, out);
  }
  if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && ts.isVariableDeclarationList(node.initializer)) {
    if (isVarList(node.initializer)) addDeclaratorNames(node.initializer, out);
  }
  if (ts.isFunctionDeclaration(node) && node.name && atTopLevel) {
    out.add(node.name.text);
    return; // do not recurse into nested function body
  }
  if (ts.isClassDeclaration(node) && node.name && atTopLevel) {
    out.add(node.name.text);
    return;
  }
  forEachChild(node, (c) => collectVarAndTopLevelDecls(c, out, false, stopsAt));
}

/**
 * Collect all identifiers referenced in a node.
 *
 * If `shadowed` is provided, identifiers in that set are NOT collected. The
 * walker also detects nested function scopes and augments the shadow set with
 * each nested function's own locals so that references inside them to names
 * shadowed by nested var/param decls aren't incorrectly attributed to the
 * outer scope.
 *
 * Callers analyzing free variables of a function-like body should compute the
 * function's own locals via `collectFunctionOwnLocals` and pass them as the
 * initial `shadowed` set, since the walker enters the body without crossing
 * the boundary itself.
 */
export function collectReferencedIdentifiers(node: ts.Node, names: Set<string>, shadowed?: ReadonlySet<string>): void {
  if (ts.isIdentifier(node)) {
    if (!shadowed || !shadowed.has(node.text)) names.add(node.text);
    return;
  }
  // Track `this` keyword references so arrow functions can capture the
  // enclosing scope's `this` through the normal closure mechanism.
  if (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword) {
    if (!shadowed || !shadowed.has("this")) names.add("this");
    return;
  }
  // (#3378) A non-computed MEMBER/PROPERTY NAME is never a free-variable
  // reference — `a.join`, the key of `{ join: x }`, or `ns.Type` name a
  // property, not a binding. The generic `forEachChild` walk below would
  // otherwise collect the `.name` Identifier and, if it collides with an
  // outer local (e.g. `parts.join('')` vs. a module-scope `let join`), record
  // a SPURIOUS capture. That capture's `outerLocalIdx` is valid only in the
  // declaring frame, so baking it into a differently-framed nested closure
  // emits a `local.get` past the closure's local count ("local index out of
  // range" — the deepEqual.js `__closure_NN` crash). Recurse only into the
  // reference-bearing children (the object/expression, the initializer, and
  // any computed key), skipping the member NAME. Optional chaining
  // (`a?.b`, `a?.[k]`) shares the same node kinds.
  if (ts.isPropertyAccessExpression(node)) {
    collectReferencedIdentifiers(node.expression, names, shadowed);
    return;
  }
  if (ts.isQualifiedName(node)) {
    collectReferencedIdentifiers(node.left, names, shadowed);
    return;
  }
  if (ts.isPropertyAssignment(node)) {
    // A computed key (`{ [k]: v }`) IS a reference; a plain identifier / string
    // / numeric key is a property name. Always recurse the initializer.
    if (ts.isComputedPropertyName(node.name)) {
      collectReferencedIdentifiers(node.name, names, shadowed);
    }
    collectReferencedIdentifiers(node.initializer, names, shadowed);
    return;
  }
  if (isFunctionScopeBoundary(node)) {
    // Augment shadow set with this nested function's own locals before
    // recursing into its body. Function/method names declared by nested
    // FunctionExpressions/ArrowFunctions don't leak out, so we don't add the
    // node's own name to the OUTER shadow set; we add it (the named func
    // expr's own name) to the inner shadow so self-references aren't treated
    // as outer captures.
    const merged = new Set<string>(shadowed ?? []);
    addFunctionOwnLocals(node, merged); // (#2103) memoized own-locals
    if (ts.isFunctionExpression(node) && node.name) merged.add(node.name.text);
    forEachChild(node, (child) => collectReferencedIdentifiers(child, names, merged));
    return;
  }
  forEachChild(node, (child) => collectReferencedIdentifiers(child, names, shadowed));
}

/**
 * (#7363) Whether `identifier` resolves to a binding that its own source declares in an enclosing scope. The
 * question is lexical and needs no checker: it covers the JavaScript declaration forms, with hoisting. False means
 * the name is read from the global environment, whatever that holds at run time.
 *
 * Script bindings follow Annex B.3.2 eligibility. Inside functions the answer conservatively includes block functions.
 */
export function resolvesToSourceBinding(identifier: ts.Identifier): boolean {
  return bindingScope(identifier, false) !== undefined;
}

const lexicalDeclarators = new WeakMap<ts.Node, ReadonlyMap<string, ts.VariableDeclaration>>();

/** The `let` or `const` declaration `identifier` names, when a declarator binds that name by itself. */
export function lexicalVariableDeclarationOf(identifier: ts.Identifier): ts.VariableDeclaration | undefined {
  const scope = bindingScope(identifier, false);
  if (!scope) return undefined;
  let declarators = lexicalDeclarators.get(scope);
  if (!declarators) lexicalDeclarators.set(scope, (declarators = lexicalDeclaratorsIn(scope)));
  return declarators.get(identifier.text);
}

function lexicalDeclaratorsIn(scope: ts.Node): ReadonlyMap<string, ts.VariableDeclaration> {
  const declarators = new Map<string, ts.VariableDeclaration>();
  for (const declaration of lexicalDeclarations(scope)) {
    const list = ts.isVariableStatement(declaration) ? declaration.declarationList : declaration;
    if (!ts.isVariableDeclarationList(list) || isVarList(list)) continue;
    for (const declarator of list.declarations) {
      const { name } = declarator;
      if (ts.isIdentifier(name) && !declarators.has(name.text)) declarators.set(name.text, declarator);
    }
  }
  return declarators;
}

/** A binding, the scope that has it, and what may store into it besides its declaration: `undefined` for anything. */
interface StoredBinding {
  readonly scope: ts.Node;
  readonly binding: ts.Node;
  readonly stores: readonly ts.Node[] | undefined;
}

const storedBindings = new WeakMap<ts.Node, Map<string, StoredBinding | undefined>>();

function storedBindingOf(identifier: ts.Identifier): StoredBinding | undefined {
  const scope = bindingScope(identifier, false);
  if (!scope) return undefined;
  const { text } = identifier;
  const answers = storedBindings.get(scope) ?? new Map<string, StoredBinding | undefined>();
  storedBindings.set(scope, answers);
  if (!answers.has(text)) {
    const binding = lexicalVariableDeclarationOf(identifier) ?? variableOfFunction(scope, text);
    answers.set(text, binding && { scope, binding, stores: storesInto(scope, text, binding) });
  }
  return answers.get(text);
}

/** The `let`, `const`, parameter or function `var` `identifier` names. */
export function bindingOf(identifier: ts.Identifier): ts.Node | undefined {
  return storedBindingOf(identifier)?.binding;
}

/**
 * The `let`, `const`, parameter or function `var` `identifier` names, when nothing stores into it but its declaration.
 * A `var` may be read before that.
 */
export function unwrittenBindingOf(identifier: ts.Identifier): ts.Node | undefined {
  const found = storedBindingOf(identifier);
  return found?.stores?.length === 0 ? found.binding : undefined;
}

/**
 * The same, when nothing stores into it while `region` runs. `region` does not suspend. A store before or after it counts
 * only in the function that has both the binding and `region`: another function, or a call of the same one that shares
 * the binding, could run in between.
 */
export function bindingHeldIn(identifier: ts.Identifier, region: ts.Node): ts.Node | undefined {
  const found = storedBindingOf(identifier);
  if (!found?.stores) return undefined;
  const { scope, binding, stores } = found;
  const isInScopeItself = (node: ts.Node): boolean => {
    let at = node;
    while (at && at !== scope && at !== region && !isFunctionScopeBoundary(at) && !ts.isClassLike(at)) at = at.parent;
    return at === scope;
  };
  // A generator that `region` resumes may run the declaration of its `var` once more.
  const declaresOnce = !(scope as Partial<ts.FunctionLikeDeclaration>).asteriskToken || !isVarDeclarator(binding);
  if (stores.length === 0 && declaresOnce) return binding;
  return isInScopeItself(region.parent) && stores.every(isInScopeItself) ? binding : undefined;
}

const identifiersByName = new WeakMap<ts.Node, ReadonlyMap<string, readonly ts.Identifier[]>>();

/**
 * Every identifier with the name of `identifier` in the block or function that binds it: all that can mean the same
 * binding, and maybe others. `undefined` for a binding of a script, a module or a namespace, which other files may name.
 */
export function namesakesOf(identifier: ts.Identifier): readonly ts.Identifier[] | undefined {
  const scope = storedBindingOf(identifier)?.scope;
  if (!scope || ts.isSourceFile(scope) || ts.isModuleBlock(scope)) return undefined;
  let byName = identifiersByName.get(scope);
  if (!byName) {
    const found = new Map<string, ts.Identifier[]>();
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        const alike = found.get(node.text);
        if (alike) alike.push(node);
        else found.set(node.text, [node]);
      }
      forEachChild(node, visit);
    };
    visit(scope);
    identifiersByName.set(scope, (byName = found));
  }
  return byName.get(identifier.text);
}

function isVarDeclarator({ parent }: ts.Node): boolean {
  return ts.isVariableDeclarationList(parent) && isVarList(parent);
}

/** Whether `binding` (see {@link bindingOf}) has its value whenever `node` runs, so that a read cannot throw. */
export function isInitializedAt(binding: ts.Node, node: ts.Node): boolean {
  if (!ts.isVariableDeclaration(binding) || isVarDeclarator(binding)) return true;
  if (binding.end > node.pos) return false;
  // Below the scope they share, the source is in the order it runs in, but for hoisted functions and `switch` clauses.
  let at = node.parent;
  for (; at.pos > binding.pos || at.end < binding.end; at = at.parent) if (ts.isFunctionDeclaration(at)) return false;
  return !ts.isCaseBlock(at);
}

/** The parameter `name` of the function `scope`, or else its first `var` declarator of that name with a value. */
function variableOfFunction(scope: ts.Node, name: string): ts.Node | undefined {
  if (!isFunctionScopeBoundary(scope)) return undefined;
  const isNamed = (binding: ts.BindingName): boolean => ts.isIdentifier(binding) && binding.text === name;
  const { parameters } = scope as ts.SignatureDeclaration;
  return (
    parameters.find((parameter) => !parameter.dotDotDotToken && isNamed(parameter.name)) ??
    storesOf(scope).variables.get(name)
  );
}

/** By name: every store in a scope, with the name it writes to, and the first `var` declarator with a value. */
interface ScopeStores {
  readonly stores: ReadonlyMap<string, readonly { readonly node: ts.Node; readonly target?: ts.Identifier }[]>;
  readonly variables: ReadonlyMap<string, ts.VariableDeclaration>;
}

const scopeStores = new WeakMap<ts.Node, ScopeStores>();

/** Walks `scope` once for all of its names. */
function storesOf(scope: ts.Node): ScopeStores {
  const known = scopeStores.get(scope);
  if (known) return known;
  const stores = new Map<string, { node: ts.Node; target?: ts.Identifier }[]>();
  const variables = new Map<string, ts.VariableDeclaration>();
  const add = (name: string, node: ts.Node, target?: ts.Identifier): void => {
    const found = stores.get(name);
    if (found) found.push({ node, target });
    else stores.set(name, [{ node, target }]);
  };
  const visit = (node: ts.Node, nested: boolean): void => {
    if (ts.isFunctionDeclaration(node) && node !== scope && node.name) add(node.name.text, node);
    for (const { target } of identifierWritesOf(node)) add(target.text, node, target);
    if (!nested && ts.isVariableDeclaration(node) && node.initializer && isVarDeclarator(node)) {
      if (ts.isIdentifier(node.name) && !variables.has(node.name.text)) variables.set(node.name.text, node);
    }
    const isNested = nested || (node !== scope && isFunctionScopeBoundary(node));
    forEachChild(node, (child) => visit(child, isNested));
  };
  visit(scope, false);
  const all = { stores, variables };
  scopeStores.set(scope, all);
  return all;
}

/** What in `scope` but `declaration` stores into its `name`; `undefined` where `eval`, `with` or `arguments[0]` may. */
function storesInto(scope: ts.Node, name: string, declaration: ts.Node): readonly ts.Node[] | undefined {
  if (hasDynamicScope(scope)) return undefined;
  if (isFunctionScopeBoundary(scope) && ownArgumentsObjectUse(scope as ts.SignatureDeclaration) !== "none")
    return undefined;
  const found = storesOf(scope).stores.get(name) ?? [];
  return found
    .filter(({ node, target }) => !target || (node !== declaration && !bindsBelow(target, scope)))
    .map(({ node }) => node);
}

/**
 * Whether a scope strictly inside `boundary` binds `identifier`: a `let`, `const`, class or catch parameter of a block
 * between the two. A `with` body's reference consults the statement's object Environment Record only past those.
 */
export function bindsBelow(identifier: ts.Identifier, boundary: ts.Node): boolean {
  for (let scope = identifier.parent; scope !== boundary; scope = scope.parent)
    if (scopeNames(scope, false).has(identifier.text)) return true;
  return false;
}

/** Names that could bind a reference between this call site and the shared script environment. */
export function namesBeforeScript(site: ts.Node): ReadonlySet<string> {
  const names = new Set<string>();
  for (let scope = site.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    const clauseFunction = ifClauseFunctionName(scope);
    if (clauseFunction !== undefined) names.add(clauseFunction);
    for (const name of scopeNames(scope, false)) names.add(name);
  }
  return names;
}

/** The name the implicit block of an `if` clause's function binds (B.3.4). */
function ifClauseFunctionName(scope: ts.Node): string | undefined {
  return ts.isFunctionDeclaration(scope) && annexBDeclaringRange(scope) === scope ? scope.name?.text : undefined;
}

/**
 * (#7363) Whether `identifier` names a permanent binding of an enclosing function's variable environment: a
 * parameter, a body `var`, a top-level function or class, or an Annex B block function that writes its var binding.
 * Unlike {@link resolvesToSourceBinding} it never over-approximates, so a store to a name it rejects may create a
 * global. Only a body edge is asked: a parameter initializer does not see body declarations.
 */
export function resolvesInFunctionVarEnvironment(identifier: ts.Identifier): boolean {
  for (let child: ts.Node = identifier, scope = child.parent; scope; child = scope, scope = child.parent)
    if (functionBodyBinds(scope, child, identifier.text)) return true;
  return false;
}

/**
 * Whether `scope` is a function, or (#8660) a class static block, whose variable environment binds `name` for the code
 * in `child`, which must be its body.
 */
export function functionBodyBinds(scope: ts.Node, child: ts.Node, name: string): boolean {
  const fn = scope as ts.FunctionLikeDeclaration;
  return opensVarScope(scope) && fn.body === child && functionVarEnvironment(fn).has(name);
}

/**
 * (#7980) Whether `identifier` names a binding a scope below its script declares: a block's, switch's, loop head's,
 * catch's or static block's own declaration, the implicit block of an `if` clause's function (B.3.4), or an enclosing
 * function's variable environment ({@link resolvesInFunctionVarEnvironment}). Never over-approximates, so a store it
 * rejects may reach the script's binding or the global object.
 */
export function resolvesBelowScript(identifier: ts.Identifier): boolean {
  const { text } = identifier;
  for (let child: ts.Node = identifier, scope = child.parent; scope; child = scope, scope = child.parent) {
    if (ts.isSourceFile(scope)) return false;
    if (functionBodyBinds(scope, child, text) || ifClauseFunctionName(scope) === text) return true;
    // A function's own `scopeNames` over-approximate it.
    if (!isFunctionScopeBoundary(scope) && scopeNames(scope, false).has(text)) return true;
  }
  return false;
}

/**
 * (#8806) Whether `identifier` names a binding below the global environment: {@link resolvesBelowScript}, or a binding
 * of its module's top level. Never over-approximates either.
 */
export function resolvesBelowGlobal(identifier: ts.Identifier): boolean {
  if (resolvesBelowScript(identifier)) return true;
  const file = identifier.getSourceFile();
  return isModuleSourceFile(file) && moduleEnvironment(file).has(identifier.text);
}

const moduleEnvironments = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

/** The names a module's top level binds. A `declare` binds none: the name it types is the global's. */
function moduleEnvironment(module: ts.SourceFile): ReadonlySet<string> {
  let names = moduleEnvironments.get(module);
  if (!names) {
    const own = new Set<string>();
    for (const statement of module.statements) {
      if (isAmbientDeclaration(statement)) continue;
      collectVarAndTopLevelDecls(statement, own, true, opensVarScope);
      addLexicalNames(statement, own);
    }
    moduleEnvironments.set(module, (names = own));
  }
  return names;
}

const functionVarEnvironments = new WeakMap<ts.FunctionLikeDeclaration, ReadonlySet<string>>();

/** A class static block owns its `var`s (§15.7.11), which {@link collectFunctionOwnLocals} keeps by default. */
function opensVarScope(node: ts.Node): boolean {
  return isFunctionScopeBoundary(node) || ts.isClassStaticBlockDeclaration(node);
}

function functionVarEnvironment(fn: ts.FunctionLikeDeclaration): ReadonlySet<string> {
  let names = functionVarEnvironments.get(fn);
  if (!names) {
    const own = new Set<string>();
    collectFunctionOwnLocals(fn, own, opensVarScope);
    for (const row of annexBBlockFunctions(fn)) if (row.writesVar) own.add(row.declaration.name.text);
    functionVarEnvironments.set(fn, (names = own));
  }
  return names;
}

/**
 * (#7562) The function whose own arguments object the `arguments` identifier `reference` names, or `undefined` when
 * a declaration binds the name first or none does (a global read). The walk ends at a declaring scope or at the
 * first non-arrow function, which owns the object unless its parameters or function declarations bind the name.
 */
export function argumentsObjectOwner(reference: ts.Identifier): ts.SignatureDeclaration | undefined {
  const scope = bindingScope(reference, true);
  return scope && !scopeNames(scope, true).has("arguments") ? (scope as ts.SignatureDeclaration) : undefined;
}

/**
 * The nearest scope around `identifier` that binds its name, or `undefined` for none. With `argumentsObject` the
 * name is `arguments`, which every non-arrow function binds itself (§10.2.11): the walk ends there.
 */
function bindingScope(identifier: ts.Identifier, argumentsObject: boolean): ts.Node | undefined {
  for (let scope = identifier.parent; scope; scope = scope.parent) {
    if (argumentsObject && ownsArgumentsObject(scope)) return scope;
    if (scopeNames(scope, argumentsObject).has(identifier.text)) return scope;
  }
  return undefined;
}

function ownsArgumentsObject(scope: ts.Node): boolean {
  return isFunctionScopeBoundary(scope) && !ts.isArrowFunction(scope);
}

/**
 * The names `scope` binds itself; empty for a node that opens no scope. A function, a class static block or the file
 * binds its `var`s and function declarations (`declaredFunctionNames` adds block-nested ones by name); a block,
 * switch, loop head or catch binds its lexical declarations. With `argumentsObject`, a function that owns an
 * arguments object leaves out its `var`s and its own name: neither keeps the object from being created.
 */
function scopeNames(scope: ts.Node, argumentsObject: boolean): ReadonlySet<string> {
  const cache = argumentsObject ? argumentsObjectScopeNames : ownScopeNames;
  let names = cache.get(scope);
  if (!names) cache.set(scope, (names = collectScopeNames(scope, argumentsObject)));
  return names;
}

const ownScopeNames = new WeakMap<ts.Node, ReadonlySet<string>>();
const argumentsObjectScopeNames = new WeakMap<ts.Node, ReadonlySet<string>>();

function collectScopeNames(scope: ts.Node, argumentsObject: boolean): ReadonlySet<string> {
  const names = new Set<string>();
  if (argumentsObject && ownsArgumentsObject(scope)) {
    for (const parameter of (scope as ts.SignatureDeclaration).parameters) addBindingNames(parameter.name, names);
  } else {
    if (isFunctionScopeBoundary(scope)) collectFunctionOwnLocals(scope, names);
    if ((ts.isFunctionExpression(scope) || ts.isClassExpression(scope)) && scope.name) names.add(scope.name.text);
  }
  if (ts.isSourceFile(scope) || ts.isClassStaticBlockDeclaration(scope))
    for (const statement of statementsOf(scope)) collectVarAndTopLevelDecls(statement, names, true);
  for (const declaration of lexicalDeclarations(scope)) addLexicalNames(declaration, names);
  if (isFunctionScopeBoundary(scope) || ts.isSourceFile(scope))
    declaredFunctionNames(scope, names, ts.isSourceFile(scope) ? scope : undefined);
  return names;
}

function statementsOf(scope: ts.SourceFile | ts.ClassStaticBlockDeclaration): readonly ts.Statement[] {
  return ts.isSourceFile(scope) ? scope.statements : scope.body.statements;
}

/** The declarations whose bindings belong to `scope` itself: a block's, a switch's, a loop head's, a catch's. */
function lexicalDeclarations(scope: ts.Node): readonly ts.Node[] {
  if (ts.isBlock(scope) || ts.isSourceFile(scope)) return scope.statements;
  if (ts.isCaseBlock(scope)) return scope.clauses.flatMap((clause) => clause.statements);
  if (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) {
    return scope.initializer ? [scope.initializer] : [];
  }
  if (ts.isCatchClause(scope)) return scope.variableDeclaration ? [scope.variableDeclaration] : [];
  return [];
}

/** The names a lexical declaration binds; a `var` list binds none here: its names belong to the enclosing var scope. */
function addLexicalNames(declaration: ts.Node, names: Set<string>): void {
  const list = ts.isVariableStatement(declaration) ? declaration.declarationList : declaration;
  if (ts.isVariableDeclarationList(list)) {
    if (!isVarList(list)) addDeclaratorNames(list, names);
  } else if (ts.isVariableDeclaration(declaration)) addBindingNames(declaration.name, names);
  else if ((ts.isClassDeclaration(declaration) || ts.isFunctionDeclaration(declaration)) && declaration.name)
    names.add(declaration.name.text);
  else if (ts.isImportDeclaration(declaration) && declaration.importClause) {
    const { name, namedBindings } = declaration.importClause;
    if (name) names.add(name.text);
    if (namedBindings && ts.isNamespaceImport(namedBindings)) names.add(namedBindings.name.text);
    if (namedBindings && ts.isNamedImports(namedBindings)) {
      for (const element of namedBindings.elements) names.add(element.name.text);
    }
  }
}

/** Function declarations visible in the var scope, excluding cancelled script block functions. */
function declaredFunctionNames(scope: ts.Node, names: Set<string>, script?: ts.SourceFile): void {
  forEachChild(scope, (child) => {
    if (ts.isFunctionDeclaration(child) && child.name) {
      if (!script || isScriptVarFunction(script, child)) names.add(child.name.text);
    } else if (!isFunctionScopeBoundary(child)) declaredFunctionNames(child, names, script);
  });
}

/** The observations the entry must preserve. An indexed reader may also observe length. */
type ArgumentsObjectUse = "none" | "length" | "indexed" | "other";

interface ArgumentsUsePlan {
  use: ArgumentsObjectUse;
  writes: ReadonlySet<number>;
  deletes: ReadonlySet<number>;
  extras: ReadonlySet<number>;
  /** (#7717) Some read's key is evaluated at run time. */
  computedReads: boolean;
  /** (#8269) A `var` declarator or a plain `=` names the binding itself (`argumentsBindingWrite`). */
  rebinds: boolean;
}
const argumentsObjectUses = new WeakMap<ts.SignatureDeclaration, ArgumentsUsePlan>();
const argumentObjectShapes = new WeakMap<ArgumentsFrameOwner, false | ReadonlySet<string>>();

/**
 * (#8464) A function whose Prepared entry can take its invocation's arguments: a declaration, an expression, and an
 * object literal's method or accessor, a synchronous generator method (#8314), or (#8229) a class constructor or
 * ordinary method.
 */
export type ArgumentsFrameOwner =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.MethodDeclaration
  | ts.AccessorDeclaration
  | ts.ConstructorDeclaration;

export function hasArgumentsFrame(fn: ts.Node): fn is ArgumentsFrameOwner {
  return (
    ts.isFunctionDeclaration(fn) ||
    ts.isFunctionExpression(fn) ||
    (ts.isMethodDeclaration(fn) && generatorArgumentsMethod(fn)) ||
    hasClassArgumentsFrame(fn) ||
    ((ts.isMethodDeclaration(fn) || ts.isAccessor(fn)) && ts.isObjectLiteralExpression(fn.parent))
  );
}

/**
 * (#8229) A class constructor or ordinary method, whose entry takes its arguments as a function expression's does.
 * Class code is strict: no index aliases a parameter.
 */
export function hasClassArgumentsFrame(fn: ts.Node): boolean {
  if (ts.isConstructorDeclaration(fn)) return true;
  return (
    ts.isMethodDeclaration(fn) &&
    ts.isClassLike(fn.parent) &&
    !fn.asteriskToken &&
    !(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async)
  );
}

/**
 * (#8151) Whether `fn`'s entry must build its arguments object as a value: a use no entry frame serves, or for a
 * declaration nested in a function (lifted as a closure, which builds no frame) any use.
 */
function buildsArgumentsObject(fn: ArgumentsFrameOwner): boolean {
  const use = ownArgumentsObjectUse(fn);
  return use === "other" || (use !== "none" && isNestedDeclaration(fn));
}

function isNestedDeclaration(fn: ts.SignatureDeclaration): boolean {
  return ts.isFunctionDeclaration(fn) && ts.findAncestor(fn.parent, isFunctionScopeBoundary) !== undefined;
}

/**
 * The formals a materialized arguments object must alias in sloppy code. An empty set needs only ordinary storage.
 * (#8229) A constructor's object maps none; an ordinary class method's entry builds no object.
 */
export function mappedArgumentNames(fn: ts.Node): ReadonlySet<string> | false {
  if (
    !hasArgumentsFrame(fn) ||
    (ts.isMethodDeclaration(fn) && hasClassArgumentsFrame(fn)) ||
    !fn.body ||
    fn.asteriskToken ||
    fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    !buildsArgumentsObject(fn)
  )
    return false;
  const cached = argumentObjectShapes.get(fn);
  if (cached !== undefined) return cached;
  // (#8464) Only a simple list's formals are mapped (§10.2.11 step 22).
  const formals = new Set(
    isSimpleParameterList(fn.parameters) ? fn.parameters.map((p) => (p.name as ts.Identifier).text) : [],
  );
  // An unconditional deletion on entry severs this index's parameter mapping before it can be observed.
  for (const statement of fn.body.statements) {
    if (!ts.isExpressionStatement(statement)) break;
    const expr = statement.expression;
    if (ts.isStringLiteral(expr)) continue;
    if (!ts.isDeleteExpression(expr) || !ts.isElementAccessExpression(expr.expression)) break;
    const access = expr.expression;
    const index = argumentElementKey(access, fn);
    if (
      typeof index !== "number" ||
      !ts.isIdentifier(access.expression) ||
      argumentsObjectOwner(access.expression) !== fn
    )
      break;
    const param = fn.parameters[index];
    if (param) formals.delete((param.name as ts.Identifier).text);
  }
  const observed = new Set<string>();
  const visit = (node: ts.Node, nestedArguments: boolean): true | undefined => {
    // Direct eval can refer to an outer formal by name, also from inside a nested function.
    if (isDirectEval(node)) return true;
    if (ts.isIdentifier(node) && formals.has(node.text)) {
      const bodyFunction =
        ts.isFunctionDeclaration(node.parent) && node.parent.name === node && node.parent.parent === fn.body;
      if (bodyFunction || (namesBinding(node) && bindingScope(node, false) === fn)) observed.add(node.text);
    }
    if (!nestedArguments) {
      if (ts.isWithStatement(node)) return true;
      if (
        ts.isIdentifier(node) &&
        node.text === "arguments" &&
        namesBinding(node) &&
        argumentsObjectOwner(node) === fn
      ) {
        if (argumentsBindingWrite(node) === "other") return true;
        for (let ancestor = node.parent; ancestor !== fn; ancestor = ancestor.parent)
          if (ts.isArrowFunction(ancestor)) return true;
      }
    }
    const nested = nestedArguments || (isFunctionScopeBoundary(node) && !ts.isArrowFunction(node));
    // With no formals, a nested function has neither the arguments object nor a parameter binding to inspect.
    if (nested && !formals.size) return;
    return forEachChild(node, (child) => visit(child, nested));
  };
  const names = [...fn.parameters, fn.body].some((part) => visit(part, false)) ? false : observed;
  const mapped = names && ts.isConstructorDeclaration(fn) ? new Set<string>() : names;
  argumentObjectShapes.set(fn, mapped);
  return mapped;
}

/** (#8269) The entry builds `fn`'s arguments object as the binding its body's `var arguments` or `=` rebinds. */
export function rebindsStableArguments(fn: ts.Node): boolean {
  return materializesStableArguments(fn, true) && argumentsUsePlan(fn).rebinds;
}

/** The entry can build this function's own arguments object. */
export function materializesStableArguments(fn: ts.Node, supportsParameterBindings = false): fn is ArgumentsFrameOwner {
  const names = mappedArgumentNames(fn);
  return names !== false && (supportsParameterBindings || names.size === 0);
}

function isDirectEval(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false;
  const callee = skipOuterExpressions(node.expression);
  return ts.isIdentifier(callee) && callee.text === "eval";
}

export function ownArgumentsObjectUse(fn: ts.SignatureDeclaration): ArgumentsObjectUse {
  return argumentsUsePlan(fn).use;
}

/**
 * (#7562) Classify uses of the implicit arguments object in the parameters, body and nested arrows. A length
 * read can use the entry count only if no initializer or write may replace the binding or change its length.
 */
export function argumentsUsePlan(fn: ts.SignatureDeclaration): ArgumentsUsePlan {
  const cached = argumentsObjectUses.get(fn);
  if (cached !== undefined) return cached;
  let use: ArgumentsObjectUse = "none";
  let initializesArguments = false;
  let computedReads = false;
  let rebinds = false;
  const writes = new Set<number>();
  const deletes = new Set<number>();
  const extras = new Set<number>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === "arguments") {
      if (!namesBinding(node) || argumentsObjectOwner(node) !== fn) return;
      const rebinding = argumentsBindingWrite(node) === "rebind";
      rebinds ||= rebinding;
      const decl = node.parent;
      if (rebinding && ts.isVariableDeclaration(decl)) {
        // A plain var redeclaration keeps the entry value. An initializer replaces it without reading it.
        initializesArguments ||= decl.initializer !== undefined;
      } else if (use !== "other") {
        const access = node.parent;
        const key = argumentElementKey(access, fn);
        const index = typeof key === "number" ? key : undefined;
        if (index !== undefined && index >= fn.parameters.length) extras.add(index);
        const target = ts.isElementAccessExpression(access) ? outermostParenthesized(access) : access;
        const operation = target.parent;
        const deleted = ts.isDeleteExpression(operation) && operation.expression === target;
        if (withinWith(node, fn)) use = "other";
        else if (
          index !== undefined &&
          (deleted ||
            (ts.isBinaryExpression(operation) &&
              operation.left === access &&
              operation.operatorToken.kind === ts.SyntaxKind.EqualsToken))
        ) {
          (deleted ? deletes : writes).add(index);
          use = "indexed";
        } else if (occurrenceIsWriteTarget(access, false)) use = "other";
        else if (argumentsLengthReceiver(access) === node) use = use === "none" ? "length" : use;
        else if (index !== undefined || (key === "computed" && !deleted)) {
          computedReads ||= key === "computed";
          use = "indexed";
        } else use = "other";
      }
    } else if (!isFunctionScopeBoundary(node) || ts.isArrowFunction(node)) forEachChild(node, visit);
  };
  forEachChild(fn, visit);
  // (#7717) Positions are tracked for literal keys only, and only a declaration maps a written position to its
  // parameter; (#8229) a class member's frame maps none and keeps the written position to itself. A nested declaration
  // is lifted as a closure that builds no arguments frame, so no indexed read in it is served. Its literal reads stay
  // "indexed" as before #7717 (a caller's over-arity call is planned, the read aborts its body); a computed read keeps
  // the "other" it had before, the caller-side refusal and abort reason. Either symmetric rule would change existing
  // Prepared output for a shape this issue does not serve.
  const mutates = writes.size + deletes.size > 0;
  if (
    (computedReads && (mutates || isNestedDeclaration(fn))) ||
    (!(ts.isFunctionDeclaration(fn) || hasClassArgumentsFrame(fn)) && mutates)
  )
    use = "other";
  if (generatorArgumentsMethod(fn) && (computedReads || mutates)) use = "other";
  if (initializesArguments && use !== "none") use = "other";
  const plan = { use, writes, deletes, extras, computedReads, rebinds };
  argumentsObjectUses.set(fn, plan);
  return plan;
}

/** Sync generator methods can carry their entry values into a suspended body. */
export function generatorArgumentsMethod(fn: ts.SignatureDeclaration): boolean {
  return (
    ts.isMethodDeclaration(fn) &&
    !!fn.asteriskToken &&
    !fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  );
}

/**
 * (#8269) How an occurrence of a function's own `arguments` writes the binding rather than the object: `"rebind"` for a
 * `var` statement's declarator (the binding the entry made, §10.2.11 step 27; only an initializer writes it) or an
 * unparenthesized `=` target, the two forms the lowering stores; `"other"` for any other write: a compound or update
 * target, a parenthesized target, a pattern, a loop head. `undefined` when the binding keeps its value: a use of the
 * object, or the operand of `delete`, which DeleteBinding of a declarative binding answers `false` for (strict code
 * rejects the form early).
 */
function argumentsBindingWrite(node: ts.Identifier): "rebind" | "other" | undefined {
  const { parent } = node;
  if (ts.isVariableDeclaration(parent) && parent.name === node)
    return ts.isVariableStatement(parent.parent.parent) ? "rebind" : "other";
  if (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return "rebind";
  if (ts.isDeleteExpression(outermostParenthesized(node).parent)) return undefined;
  return occurrenceIsWriteTarget(node) ? "other" : undefined;
}

/**
 * (#7717) The key of an element access on `fn`'s own `arguments` that its entry frame serves: a literal array index,
 * or `"computed"` for a key evaluated at run time. The frame ({@link hasArgumentsFrame}) belongs to a function with
 * unique identifier formals and no rest element ((#7926) a default's list reads its frame unmapped: the incoming
 * arguments); a callee position (it observes the receiver) and a nested function's access are not served.
 */
export function argumentElementKey(access: ts.Node, fn: ts.SignatureDeclaration): number | "computed" | undefined {
  if (
    !hasArgumentsFrame(fn) ||
    !ts.isElementAccessExpression(access) ||
    access.questionDotToken ||
    !ts.isIdentifier(access.expression) ||
    access.expression.text !== "arguments"
  )
    return undefined;
  const target = outermostParenthesized(access);
  const user = target.parent;
  if (
    (ts.isCallExpression(user) && user.expression === target) ||
    (ts.isTaggedTemplateExpression(user) && user.tag === target)
  )
    return undefined;
  for (let parent = access.parent; parent !== fn; parent = parent.parent)
    if (isFunctionScopeBoundary(parent) || ts.isSourceFile(parent)) return undefined;
  if (!fn.parameters.every((p) => ts.isIdentifier(p.name) && !p.dotDotDotToken)) return undefined;
  const names = fn.parameters.map((p) => (p.name as ts.Identifier).text);
  if (new Set(names).size !== names.length) return undefined;
  const key = access.argumentExpression;
  if (!ts.isNumericLiteral(key) && !ts.isStringLiteralLike(key)) return "computed";
  const index = Number(key.text);
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= 0xffffffff ||
    (ts.isStringLiteralLike(key) && String(index) !== key.text)
  )
    return undefined;
  return index;
}

/** A Prepared closure that consumes its caller's actual argument count (and extras) at entry. */
export function readsOwnArgumentsEntry(fn: ts.SignatureDeclaration): boolean {
  if (ts.isFunctionDeclaration(fn) || !hasArgumentsFrame(fn)) return false;
  const use = ownArgumentsObjectUse(fn);
  return use === "length" || use === "indexed";
}

/** Whether `identifier` names a binding: a reference or a declared name, not a property name or a label. */
function namesBinding(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  if (ts.isBindingElement(parent)) return parent.propertyName !== identifier;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) return true;
  const named = parent as { name?: ts.Node; label?: ts.Node; propertyName?: ts.Node };
  return named.name !== identifier && named.label !== identifier && named.propertyName !== identifier;
}

/** Receiver of a literal length lookup on the name `arguments`. Binding resolution is separate. */
export function argumentsLengthReceiver(access: ts.Node): ts.Identifier | undefined {
  if (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) return undefined;
  const receiver = access.expression;
  if (!ts.isIdentifier(receiver) || receiver.text !== "arguments") return undefined;
  if (ts.isPropertyAccessExpression(access)) return access.name.text === "length" ? receiver : undefined;
  const key = access.argumentExpression;
  return ts.isStringLiteralLike(key) && key.text === "length" ? receiver : undefined;
}

/** A literal length read that selection can supply from this function's entry count. */
export function readsArgumentsEntryLength(access: ts.Expression, owner: ts.SignatureDeclaration | null): boolean {
  if (owner === null || (ts.isElementAccessExpression(access) && access.questionDotToken)) return false;
  const receiver = argumentsLengthReceiver(access);
  return (
    receiver !== undefined && argumentsObjectOwner(receiver) === owner && ownArgumentsObjectUse(owner) === "length"
  );
}

function withinWith(node: ts.Node, fn: ts.Node): boolean {
  for (let current = node.parent; current !== fn; current = current.parent)
    if (ts.isWithStatement(current)) return true;
  return false;
}
