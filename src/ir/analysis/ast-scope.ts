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
import {
  hasDynamicScope,
  identifierWritesOf,
  type IdentifierWrite,
  occurrenceIsWriteTarget,
  isDeleteOperand,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isAmbientDeclaration } from "../../shared/ambient-declarations.js";
import { isDefinitionPart } from "../../shared/class-syntax.js";
import { isModuleSourceFile, isSimpleParameterList } from "../../shared/is-strict-function.js";
import { isFunctionScopeBoundary, opensVarScope, type VarScope } from "../../shared/var-scopes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isAsyncFunction, isGeneratorFunction } from "../async/generator-selection.js";
import { isAssignmentPatternPart } from "../bindings/assignment-patterns.js";
import { argumentsAliasOf, plainArgumentRead, usesArgumentsReceiver } from "./arguments-alias.js";
import { addFunctionOwnLocals, registerOwnLocalsCollector } from "./binding-info.js";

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
  if (!opensVarScope(funcLike)) return;
  const decl = funcLike as ts.SignatureDeclaration;
  // Params (including destructuring binding identifiers)
  for (const p of decl.parameters ?? []) addBindingNames(p.name, out);
  collectBodyLocals(funcLike, out, stopsAt);
}

/** The `var`, function and class declarations of its body alone. A concise arrow body is an expression: it has none. */
export function collectBodyLocals(
  { body }: VarScope,
  out: Set<string>,
  stopsAt: (node: ts.Node) => boolean = isFunctionScopeBoundary,
): void {
  if (body && ts.isBlock(body))
    for (const statement of body.statements) collectVarAndTopLevelDecls(statement, out, true, stopsAt);
}

// (#2103) Back the shared binding-info oracle with the own-locals collector
// above. Registered once at module load; the oracle memoizes per function node
// so the repeated per-scope-boundary calls inside the identifier walks below
// (and across all other lowerings) reuse a single computed set.
registerOwnLocalsCollector(collectFunctionOwnLocals);

function isVarList(list: ts.VariableDeclarationList): boolean {
  return !(list.flags & ts.NodeFlags.BlockScoped);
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
  return bindingScope(identifier) !== undefined;
}

/** Whether `identifier` resolves to a binding its own source declares outside a script's global scope. */
export function resolvesToNonGlobalBinding(identifier: ts.Identifier): boolean {
  const scope = bindingScope(identifier);
  return scope !== undefined && (!ts.isSourceFile(scope) || isModuleSourceFile(scope));
}

const lexicalDeclarators = new WeakMap<ts.Node, ReadonlyMap<string, ts.VariableDeclaration>>();

/** The `let` or `const` declaration `identifier` names, when a declarator binds that name by itself. */
export function lexicalVariableDeclarationOf(identifier: ts.Identifier): ts.VariableDeclaration | undefined {
  const scope = bindingScope(identifier);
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
  const scope = bindingScope(identifier);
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

/** (#9843) All possible stores to an ordinary local var, including namesakes and nested writers.
 * A parameter initializer can read the outer name, before the body's variables exist. */
export function localVarStores(key: ts.Identifier): readonly ScopeStore[] | undefined {
  const scope = bindingScope(key);
  if (!scope || !isFunctionScopeBoundary(scope) || !scope.body) return;
  const { text } = key;
  if (text === "arguments" || headBinds(scope, text) || hasDynamicScope(scope)) return;
  if (!ts.findAncestor(key, (ancestor) => ancestor === scope.body)) return;
  const { variables, stores } = storesOf(scope);
  const declaration = variables.get(text);
  // A nested static block owns its vars, even inside a function that mentions the same name.
  if (declaration?.parent.parent.parent === scope.body) return stores.get(text);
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
 * (#9360) Whether nothing stores into the function that a declaration at the top of the function body `body` binds to
 * `name`: no write, no `var` and no other function declaration of the name. One below another function has a binding of
 * its own.
 */
export function isUnwrittenFunction(name: ts.Identifier, body: ts.Node): boolean {
  const isOther = (node: ts.Node): boolean =>
    ts.isFunctionDeclaration(node) && ts.findAncestor(node.parent, opensVarScope) !== body.parent;
  return storesInto(body, name.text, name.parent)?.every((node) => node === name.parent || isOther(node)) === true;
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
  const parameter = parameters.find((parameter) => !parameter.dotDotDotToken && isNamed(parameter.name));
  if (parameter) return parameter;
  const variable = storesOf(scope).variables.get(name);
  return variable?.initializer ? variable : undefined;
}

type ScopeStore = { readonly node: ts.Node; readonly write?: IdentifierWrite };

/** By name: every store in a scope, with the name it writes to, and a `var` declarator, preferring the first with a value. */
interface ScopeStores {
  readonly stores: ReadonlyMap<string, readonly ScopeStore[]>;
  readonly variables: ReadonlyMap<string, ts.VariableDeclaration>;
}

const scopeStores = new WeakMap<ts.Node, ScopeStores>();

/** Walks `scope` once for all of its names. */
function storesOf(scope: ts.Node): ScopeStores {
  const known = scopeStores.get(scope);
  if (known) return known;
  const stores = new Map<string, ScopeStore[]>();
  const variables = new Map<string, ts.VariableDeclaration>();
  const add = (name: string, node: ts.Node, write?: IdentifierWrite): void => {
    const found = stores.get(name);
    if (found) found.push({ node, write });
    else stores.set(name, [{ node, write }]);
  };
  const visit = (node: ts.Node, nested: boolean): void => {
    if (ts.isFunctionDeclaration(node) && node !== scope && node.name) add(node.name.text, node);
    for (const write of identifierWritesOf(node)) add(write.target.text, node, write);
    if (!nested && ts.isVariableDeclaration(node) && isVarDeclarator(node)) {
      if (ts.isIdentifier(node.name) && !variables.get(node.name.text)?.initializer)
        variables.set(node.name.text, node);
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
    .filter(({ node, write }) => !write || (node !== declaration && !bindsBelow(write.target, scope)))
    .map(({ node }) => node);
}

/**
 * Whether a scope strictly inside `boundary` binds `identifier`: a `let`, `const`, class or catch parameter of a block
 * between the two. A `with` body's reference consults the statement's object Environment Record only past those.
 */
export const bindsBelow = (identifier: ts.Identifier, boundary: ts.Node): boolean =>
  nameBoundBelow(identifier, identifier.text, boundary);

/** {@link bindsBelow} of a name that code at `node` would use; without a `boundary`, one of the file counts too. */
export function nameBoundBelow(node: ts.Node, name: string, boundary: ts.Node | undefined): boolean {
  for (let child = node, scope = child.parent; scope !== boundary; child = scope, scope = child.parent)
    if (ts.isParameter(child) ? headBinds(child.parent, name) : scopeNames(scope).has(name)) return true;
  return false;
}

/**
 * Whether code at `node` reaches no `name` of the variable environment of `owner` past a scope in between. The block of
 * a function's body is none for the functions at its top: they are of that environment (§10.2.11).
 */
export function isHiddenBelow(node: ts.Node, name: string, owner: ts.Node): boolean {
  const body = opensVarScope(owner) && owner.body && ts.isBlock(owner.body) ? owner.body : undefined;
  return nameBoundBelow(node, name, body && ts.findAncestor(node, (around) => around === body) ? body : owner);
}

/** Whether `name` in a parameter of `fn` is one of its parameters or its own name: a default sees no body (§10.2.11). */
const headBinds = (fn: ts.SignatureDeclaration, name: string): boolean =>
  (ts.isFunctionExpression(fn) && fn.name?.text === name) ||
  fn.parameters.some((parameter) => [...collectPatternBindingNames(parameter.name)].includes(name));

/** Names that could bind a reference between this call site and the global environment; a module's own are among them. */
export const namesBeforeGlobal = (site: ts.Node, file = site.getSourceFile()): ReadonlySet<string> =>
  ts.isExternalModule(file) ? new Set([...namesBeforeScript(site), ...scopeNames(file)]) : namesBeforeScript(site);

/** Names that could bind a reference between this call site and the top level of its file. */
export function namesBeforeScript(site: ts.Node): ReadonlySet<string> {
  const names = new Set<string>();
  for (let scope = site.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    const clauseFunction = ifClauseFunctionName(scope);
    if (clauseFunction !== undefined) names.add(clauseFunction);
    for (const name of scopeNames(scope)) names.add(name);
  }
  return names;
}

/** The name the implicit block of an `if` clause's function binds (B.3.4). */
function ifClauseFunctionName(scope: ts.Node): string | undefined {
  return ts.isFunctionDeclaration(scope) && annexBDeclaringRange(scope) === scope ? scope.name?.text : undefined;
}

/**
 * Whether `scope` is a function or static block whose variable environment binds `name` for the code in `child`, which
 * must be its body.
 */
export function functionBodyBinds(scope: ts.Node, child: ts.Node, name: string): boolean {
  return opensVarScope(scope) && scope.body === child && functionVarEnvironment(scope).has(name);
}

/**
 * (#7980) Whether `identifier` names a binding a scope below its script declares: a block's, switch's, loop head's,
 * catch's or static block's own declaration, the implicit block of an `if` clause's function (B.3.4), or an enclosing
 * function's variable environment ({@link functionBodyBinds}; a parameter sees only {@link headBinds}) or its arguments
 * object. Unlike {@link resolvesToSourceBinding} it never over-approximates, so a store it rejects may
 * reach the script's binding or the global object.
 */
export const resolvesBelowScript = (identifier: ts.Identifier): boolean =>
  resolvesBelow(identifier, identifier.getSourceFile());

/** {@link resolvesBelowScript}, for a scope below `top`, which has `identifier` in it. */
export function resolvesBelow(identifier: ts.Identifier, top: ts.Node): boolean {
  const { text } = identifier;
  for (let child: ts.Node = identifier, scope = child.parent; scope; child = scope, scope = child.parent) {
    if (scope === top) return false;
    if (functionBodyBinds(scope, child, text) || bindsArgumentsObject(scope, child, text)) return true;
    if (ts.isParameter(child) && headBinds(child.parent, text)) return true;
    if (ifClauseFunctionName(scope) === text) return true;
    // The `scopeNames` of a function or static block over-approximate its variable environment.
    if (!opensVarScope(scope) && scopeNames(scope).has(text)) return true;
  }
  return false;
}

/**
 * (#8806) Whether `identifier` names a binding below the global environment: {@link resolvesBelowScript}, or a binding
 * of its module's top level. Never over-approximates either, but for a type-only import, whose write is a type error.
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

/** The names the body of `scope` binds itself, by its variable environment or a lexical declaration at its top. */
export const namesBoundInBody = (scope: VarScope): readonly string[] =>
  scope.body ? [...functionVarEnvironment(scope), ...scopeNames(scope.body)] : [];

const functionVarEnvironments = new WeakMap<VarScope, ReadonlySet<string>>();

function functionVarEnvironment(fn: VarScope): ReadonlySet<string> {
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
 * (#7562) The function whose own arguments object `reference` names, as `arguments` or (#10811) as its alias. `undefined`
 * when a declaration binds the name first, or when nothing does (a global read).
 *
 * (#9100) Of the function's own declarations, only a parameter named `arguments` replaces the object everywhere. A
 * function declaration of that name replaces it in the body alone, where the walk meets the body's block first.
 */
export function argumentsObjectOwner(reference: ts.Identifier): ts.SignatureDeclaration | undefined {
  if (reference.text !== "arguments") return argumentsAliasOwner(reference);
  const scope = bindingScope(reference);
  if (!scope || !hasArgumentsFrame(scope)) return undefined;
  const bindsName = ({ name }: ts.ParameterDeclaration) => [...collectPatternBindingNames(name)].includes("arguments");
  return scope.parameters.some(bindsName) ? undefined : scope;
}

/** (#10811) The function whose arguments object the variable `reference` is, as its frame serves it ({@link ArgumentsUsePlan}). */
export function argumentsAliasOwner(reference: ts.Identifier): ts.SignatureDeclaration | undefined {
  const fn = ts.findAncestor(reference, isFunctionScopeBoundary);
  const alias = fn && hasArgumentsFrame(fn) && argumentsUsePlan(fn).alias;
  return alias && alias.text === reference.text && alias.pos <= reference.pos ? fn : undefined;
}

/**
 * The nearest scope around `identifier` that binds its name, or `undefined` for none. Every non-arrow function binds
 * `arguments` itself (§10.2.11): the walk for that name ends there.
 */
export function bindingScope(identifier: ts.Identifier): ts.Node | undefined {
  for (let child: ts.Node = identifier, scope = child.parent; scope; child = scope, scope = child.parent)
    if (bindsArgumentsObject(scope, child, identifier.text) || scopeNames(scope).has(identifier.text)) return scope;
  return undefined;
}

/** Whether `name` is `arguments` and `scope` a function that binds it for the code in `child`. */
const bindsArgumentsObject = (scope: ts.Node, child: ts.Node, name: string): scope is ArgumentsFrameOwner =>
  name === "arguments" && isArgumentsObjectScope(scope, child);

/** Whether `child` of `scope` is code of a function with an arguments object: not a method's computed name or decorator. */
const isArgumentsObjectScope = (scope: ts.Node, child: ts.Node): scope is ArgumentsFrameOwner =>
  hasArgumentsFrame(scope) && !isDefinitionPart(child);

/**
 * The names `scope` binds itself; empty for a node that opens no scope. A function, a class static block or the file
 * binds its `var`s and function declarations (`declaredFunctionNames` adds block-nested ones by name); a block,
 * switch, loop head or catch binds its lexical declarations.
 */
function scopeNames(scope: ts.Node): ReadonlySet<string> {
  const known = ownScopeNames.get(scope);
  if (known) return known;
  const own = collectScopeNames(scope);
  const names = own.size > 0 ? own : NO_NAMES;
  ownScopeNames.set(scope, names);
  return names;
}

/** (#10717) Whoever looks a name up asks every node above it, and nearly all of those open no scope. */
const NO_NAMES: ReadonlySet<string> = new Set();

const ownScopeNames = new WeakMap<ts.Node, ReadonlySet<string>>();

function collectScopeNames(scope: ts.Node): ReadonlySet<string> {
  const names = new Set<string>();
  collectFunctionOwnLocals(scope, names);
  if ((ts.isFunctionExpression(scope) || ts.isClassExpression(scope)) && scope.name) names.add(scope.name.text);
  if (ts.isSourceFile(scope))
    for (const statement of scope.statements) collectVarAndTopLevelDecls(statement, names, true);
  for (const name of lexicalNamesOf(scope)) names.add(name);
  if (opensVarScope(scope) || ts.isSourceFile(scope))
    declaredFunctionNames(scope, names, ts.isSourceFile(scope) ? scope : undefined);
  return names;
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

/** The names of the declarations in `scope` itself, a `var` list's left out, that `counts` accepts. */
export function lexicalNamesOf(scope: ts.Node, counts: (declaration: ts.Node) => boolean = () => true): Set<string> {
  const names = new Set<string>();
  for (const declaration of lexicalDeclarations(scope)) if (counts(declaration)) addLexicalNames(declaration, names);
  return names;
}

/** The names a lexical declaration binds; a `var` list binds none here: its names belong to the enclosing var scope. */
function addLexicalNames(declaration: ts.Node, names: Set<string>): void {
  const list = ts.isVariableStatement(declaration) ? declaration.declarationList : declaration;
  if (ts.isVariableDeclarationList(list)) {
    if (!isVarList(list)) addDeclaratorNames(list, names);
  } else if (ts.isVariableDeclaration(declaration)) addBindingNames(declaration.name, names);
  else if ((ts.isClassDeclaration(declaration) || ts.isFunctionDeclaration(declaration)) && declaration.name)
    names.add(declaration.name.text);
  // (#9100) `l: function f() {}` binds as `f` alone does.
  else if (ts.isLabeledStatement(declaration)) addLexicalNames(declaration.statement, names);
  else if (ts.isImportDeclaration(declaration)) for (const name of importedNames(declaration)) names.add(name);
}

/** The local names an import declaration binds. */
export function importedNames({ importClause }: ts.ImportDeclaration): readonly string[] {
  const bindings = importClause?.namedBindings;
  const named = !bindings ? [] : ts.isNamespaceImport(bindings) ? [bindings] : bindings.elements;
  return [...(importClause?.name ? [importClause.name] : []), ...named].map((bound) =>
    ts.isIdentifier(bound) ? bound.text : bound.name.text,
  );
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
  /** A nested declaration only reads its length and positions known to be present. */
  boundedReads: boolean;
  /** (#8269) A `var` declarator, a plain `=` or a pattern names the binding itself (`argumentsBindingWrite`). */
  rebinds: boolean;
  /** (#8900) An arrow names the object. */
  inArrow: boolean;
  /** (#10811) The variable that the other fields count as the object, whose declaration then needs no code. */
  alias?: ts.Identifier;
}
const argumentsObjectUses = new WeakMap<ts.SignatureDeclaration, ArgumentsUsePlan>();
const argumentObjectShapes = new WeakMap<ArgumentsFrameOwner, false | ReadonlySet<string>>();

/**
 * (#8464) A function that has an arguments object, every one but an arrow. Its Prepared entry can take its invocation's
 * arguments.
 */
export type ArgumentsFrameOwner = Exclude<ts.FunctionLikeDeclaration, ts.ArrowFunction>;

export const hasArgumentsFrame = (fn: ts.Node): fn is ArgumentsFrameOwner =>
  isFunctionScopeBoundary(fn) && !ts.isArrowFunction(fn);

/**
 * (#8229, #8885, #9100) A class's constructor, method or accessor, whose entry takes its arguments as a function
 * expression's does. Class code is strict: no index aliases a parameter.
 */
export const hasClassArgumentsFrame = (fn: ts.Node): boolean => hasArgumentsFrame(fn) && ts.isClassLike(fn.parent);

/**
 * (#8151) Whether `fn`'s entry must build its arguments object as a value: a use no entry frame serves, (#8900) one in an
 * arrow, which captures the object, or for a declaration nested in a function or block any use. Its closure entry
 * can replace the object with a frame once strictness and the entry bindings are known (#9874).
 */
export function needsArgumentsObject(fn: ts.SignatureDeclaration): boolean {
  const { use, inArrow } = argumentsUsePlan(fn);
  return use === "other" || inArrow || (use !== "none" && isNestedDeclaration(fn));
}

function isNestedDeclaration(fn: ts.SignatureDeclaration): boolean {
  return ts.isFunctionDeclaration(fn) && !ts.isSourceFile(fn.parent);
}

/**
 * The formals a materialized arguments object must alias in sloppy code. An empty set needs only ordinary storage.
 * (#8229) A class member's object maps none: class code is strict. (#8900) An async function's or a generator's entry
 * builds its object as any other's does: its frame carries it (`async/generator-closures.ts`).
 */
export function mappedArgumentNames(fn: ts.Node): ReadonlySet<string> | false {
  if (!hasArgumentsFrame(fn) || !fn.body || !needsArgumentsObject(fn)) return false;
  const cached = argumentObjectShapes.get(fn);
  if (cached !== undefined) return cached;
  // (#8464) Only a simple list's formals are mapped (§10.2.11 step 22), and none in class code.
  const formals = new Set(
    !hasClassArgumentsFrame(fn) && isSimpleParameterList(fn.parameters)
      ? fn.parameters.map((p) => (p.name as ts.Identifier).text)
      : [],
  );
  // An unconditional deletion on entry severs this index's parameter mapping before it can be observed.
  for (const statement of fn.body.statements) {
    if (!ts.isExpressionStatement(statement)) break;
    const expr = statement.expression;
    if (ts.isStringLiteral(expr)) continue;
    if (!ts.isDeleteExpression(expr) || !ts.isElementAccessExpression(expr.expression)) break;
    const access = expr.expression;
    if (!ts.isIdentifier(access.expression) || argumentsObjectOwner(access.expression) !== fn) break;
    const index = argumentElementKey(access.expression, fn);
    if (typeof index !== "number") break;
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
      if (bodyFunction || (namesBinding(node) && bindingScope(node) === fn)) observed.add(node.text);
    }
    if (
      !nestedArguments &&
      ts.isIdentifier(node) &&
      node.text === "arguments" &&
      namesBinding(node) &&
      argumentsObjectOwner(node) === fn &&
      argumentsBindingWrite(node) === "other"
    )
      return true;
    return forEachChild(node, (child) => {
      const nested = nestedArguments || isArgumentsObjectScope(node, child);
      // With no formals, a nested function has neither the arguments object nor a parameter binding to inspect.
      return nested && !formals.size ? undefined : visit(child, nested);
    });
  };
  const names = [...fn.parameters, fn.body].some((part) => visit(part, false)) ? false : observed;
  argumentObjectShapes.set(fn, names);
  return names;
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

/** If a conjunction is true, each conjunct is true. Only a count of the same invocation proves presence. */
function provesPosition(condition: ts.Expression, fn: ts.SignatureDeclaration, index: number): boolean {
  const test = skipOuterExpressions(condition);
  if (!ts.isBinaryExpression(test)) return false;
  const { left, operatorToken, right } = test;
  if (operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return provesPosition(left, fn, index) || provesPosition(right, fn, index);
  const greater = operatorToken.kind === ts.SyntaxKind.GreaterThanToken;
  if (!greater && operatorToken.kind !== ts.SyntaxKind.LessThanToken) return false;
  const bound = skipOuterExpressions(greater ? right : left);
  if (!ts.isNumericLiteral(bound) || !(Number(bound.text) >= index)) return false;
  const receiver = argumentsLengthReceiver(skipOuterExpressions(greater ? left : right));
  return receiver?.text === "arguments" && argumentsObjectOwner(receiver) === fn;
}

/** Missing positions can have inherited getters which receive and can retain the real arguments object. */
function guardedPosition(access: ts.Node, fn: ts.SignatureDeclaration, index: number): boolean {
  for (let child = access; child !== fn; child = child.parent) {
    const parent = child.parent;
    if (
      ts.isBinaryExpression(parent) &&
      parent.right === child &&
      parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      provesPosition(parent.left, fn, index)
    )
      return true;
    if (ts.isConditionalExpression(parent) && parent.whenTrue === child && provesPosition(parent.condition, fn, index))
      return true;
    if (ts.isIfStatement(parent) && parent.thenStatement === child && provesPosition(parent.expression, fn, index))
      return true;
  }
  return false;
}

/**
 * (#7562) Classify uses of the implicit arguments object in the parameters, body and nested arrows. A length
 * read can use the entry count only if no initializer or write may replace the binding or change its length.
 */
export function argumentsUsePlan(fn: ts.SignatureDeclaration): ArgumentsUsePlan {
  const cached = argumentsObjectUses.get(fn);
  if (cached !== undefined) return cached;
  const own = argumentsUsesOf(fn);
  const mayAlias = own.use === "other" && hasArgumentsFrame(fn) && !isNestedDeclaration(fn);
  const alias = mayAlias ? argumentsAliasOf(fn) : undefined;
  const aliased = alias && argumentsUsesOf(fn, alias);
  const plan = aliased && aliased.use !== "other" && !aliased.inArrow && !aliased.rebinds ? aliased : own;
  argumentsObjectUses.set(fn, plan);
  return plan;
}

function argumentsUsesOf(fn: ts.SignatureDeclaration, alias?: ts.Identifier): ArgumentsUsePlan {
  let use: ArgumentsObjectUse = "none";
  let initializesArguments = false;
  let computedReads = false;
  let bounded = fn.parent !== undefined && isNestedDeclaration(fn);
  let rebinds = false;
  let inArrow = false;
  const writes = new Set<number>();
  const deletes = new Set<number>();
  const extras = new Set<number>();
  const visit = (node: ts.Node, arrowCode: boolean): void => {
    if (alias && node === alias.parent) return;
    if (ts.isIdentifier(node) && (node.text === "arguments" || node.text === alias?.text)) {
      if (!namesBinding(node) || (node.text === "arguments" && argumentsObjectOwner(node) !== fn)) return;
      inArrow ||= arrowCode;
      const rebinding = argumentsBindingWrite(node) === "rebind";
      rebinds ||= rebinding;
      const decl = node.parent;
      if (rebinding && ts.isVariableDeclaration(decl)) {
        // A plain var redeclaration keeps the entry value. An initializer replaces it without reading it.
        initializesArguments ||= decl.initializer !== undefined;
      } else if (use !== "other") {
        const access = node.parent;
        const key = argumentElementKey(node, fn);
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
        else if (argumentsLengthReceiver(access) === node) {
          bounded &&= plainArgumentRead(access);
          use = use === "none" ? "length" : use;
        } else if (index !== undefined || (key === "computed" && !deleted)) {
          computedReads ||= key === "computed";
          bounded &&= index !== undefined && plainArgumentRead(access) && guardedPosition(access, fn, index);
          use = "indexed";
        } else use = "other";
      }
    } else
      forEachChild(node, (child) =>
        isArgumentsObjectScope(node, child) ? undefined : visit(child, arrowCode || ts.isArrowFunction(node)),
      );
  };
  forEachChild(fn, (child) => visit(child, false));
  // (#10096) `{ function arguments() {} }` assigns the function to the entry's binding (B.3.3.1).
  if (annexBBlockFunctions(fn).some((entry) => entry.writesVar && entry.declaration.name.text === "arguments"))
    rebinds = initializesArguments = true;
  // (#7717) Positions are tracked for literal keys only, and only a declaration maps a written position to its
  // parameter; (#8229) a class member's frame maps none and keeps the written position to itself. A nested declaration
  // can use the entry frame only for bounded reads (#9874). Its literal reads stay "indexed" so the caller plans
  // for over-arity calls. A computed read keeps
  // the "other" it had before, the caller-side refusal and abort reason. Either symmetric rule would change existing
  // Prepared output for a shape this issue does not serve.
  const mutates = writes.size + deletes.size > 0;
  if (
    (computedReads && (mutates || isNestedDeclaration(fn))) ||
    (!(ts.isFunctionDeclaration(fn) || hasClassArgumentsFrame(fn)) && mutates)
  )
    use = "other";
  // (#8900) Such a body runs in a frame, which carries its entry's values, not its slots.
  if ((isAsyncFunction(fn) || isGeneratorFunction(fn)) && (computedReads || mutates)) use = "other";
  if (initializesArguments && use !== "none") use = "other";
  const boundedReads =
    bounded &&
    use !== "none" &&
    use !== "other" &&
    !mutates &&
    !rebinds &&
    !inArrow &&
    !isAsyncFunction(fn) &&
    !isGeneratorFunction(fn) &&
    isSimpleParameterList(fn.parameters);
  return { use, writes, deletes, extras, computedReads, rebinds, inArrow, boundedReads, alias };
}

/**
 * (#8269) How an occurrence of a function's own `arguments` writes the binding rather than the object: `"rebind"` for a
 * `var` statement's declarator (the binding the entry made, §10.2.11 step 27; only an initializer writes it) or an
 * unparenthesized target of `=`, of an assignment pattern or of a loop head, the forms the lowering stores; `"other"`
 * for any other write: a compound or update target, a parenthesized one outside a pattern, a declaration in a loop head.
 * `undefined` when the binding keeps its value: a use of the object, or the operand of `delete`, which DeleteBinding of
 * a declarative binding answers `false` for (strict code rejects the form early).
 */
function argumentsBindingWrite(node: ts.Identifier): "rebind" | "other" | undefined {
  const { parent } = node;
  if (ts.isVariableDeclaration(parent) && parent.name === node)
    return ts.isVariableStatement(parent.parent.parent) ? "rebind" : "other";
  if (isDeleteOperand(node) || !occurrenceIsWriteTarget(node)) return undefined;
  const readsFirst = ts.isBinaryExpression(parent)
    ? parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken
    : ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent);
  // A parenthesized element of a pattern is its target all the same (#9215).
  const isLoneTarget = ts.isParenthesizedExpression(parent) && !isAssignmentPatternPart(node);
  return readsFirst || isLoneTarget ? "other" : "rebind";
}

/**
 * (#7717) The key of the element that code reads from `receiver`, `fn`'s own arguments, where its entry frame serves it: a
 * literal array index, or `"computed"` for a key evaluated at run time. The frame ({@link hasArgumentsFrame}) belongs to a function with
 * unique identifier formals and no rest element ((#7926) a default's list reads its frame unmapped: the incoming
 * arguments); a callee position (it observes the receiver) and a nested function's access are not served.
 */
export function argumentElementKey(
  receiver: ts.Identifier,
  fn: ts.SignatureDeclaration,
): number | "computed" | undefined {
  const access = receiver.parent;
  if (
    !hasArgumentsFrame(fn) ||
    !ts.isElementAccessExpression(access) ||
    access.questionDotToken ||
    access.expression !== receiver
  )
    return undefined;
  if (usesArgumentsReceiver(outermostParenthesized(access))) return undefined;
  for (let parent = access.parent; parent !== fn; parent = parent.parent)
    if (isFunctionScopeBoundary(parent) || ts.isSourceFile(parent)) return undefined;
  if (!fn.parameters.every((p) => ts.isIdentifier(p.name) && !p.dotDotDotToken)) return undefined;
  const names = fn.parameters.map((p) => (p.name as ts.Identifier).text);
  if (new Set(names).size !== names.length) return undefined;
  const key = access.argumentExpression;
  // `arguments[Symbol.iterator]` is no position; the object answers it, and any other value a shadowed `Symbol` gives.
  if (ts.isPropertyAccessExpression(key) && ts.isIdentifier(key.expression) && key.expression.text === "Symbol")
    return undefined;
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

/** Receiver of a literal length lookup on a name. Binding resolution is separate. */
export function argumentsLengthReceiver(access: ts.Node): ts.Identifier | undefined {
  if (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) return undefined;
  const receiver = access.expression;
  if (!ts.isIdentifier(receiver)) return undefined;
  if (ts.isPropertyAccessExpression(access)) return access.name.text === "length" ? receiver : undefined;
  const key = access.argumentExpression;
  return ts.isStringLiteralLike(key) && key.text === "length" ? receiver : undefined;
}

/** Whether a `with` statement of `fn` holds `node`, so that its object may bind the name first. */
export function withinWith(node: ts.Node, fn: ts.Node): boolean {
  for (let current = node.parent; current !== fn; current = current.parent)
    if (ts.isWithStatement(current)) return true;
  return false;
}
