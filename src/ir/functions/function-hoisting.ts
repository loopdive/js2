// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 L0c) The bindings a function body creates at entry on the Prepared lane (FunctionDeclarationInstantiation,
 * §10.2.11), where from-ast's scope would otherwise bind them later or in a narrower place. from-ast binds each one to
 * the dynamic value at entry, and the provenance counts every `var` of such a name as the dynamic value, so both ask
 * here.
 */
import { irDynamic, irVal } from "../nodes.js";
import { ts, forEachChild } from "../../ts-api.js";
import {
  assignedIdentifier,
  updatedIdentifier,
  identifierValueSymbol,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isInitializerCode } from "../../shared/class-syntax.js";
import { isSimpleParameterList, isStrictContext } from "../../shared/is-strict-function.js";
import {
  isForOfVarHeadList,
  isInWithBody,
  isVarDeclarationList,
  namesSimpleCatchParameter,
  withBodyReferenceSymbol,
} from "../../shared/var-declaration-lists.js";
import { isAssignedByPatternOrForOfHead, isForInHeadName } from "../bindings/destructuring-pattern-shape.js";
import {
  argumentsUsePlan,
  collectPatternBindingNames,
  mappedArgumentNames,
  rebindsStableArguments,
} from "../analysis/ast-scope.js";
import { patternLeaves } from "../bindings/binding-pattern-plan.js";
import { isUndefinedCompareOperand } from "../analysis/operand-admissibility.js";
import type { AstToIrOptions, IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import type { InPlaceResolver } from "./in-place-callback.js";
import { enclosingFunction, enclosingFunctionBody, isFunctionLocalDeclaration } from "./function-declaration-values.js";
import { onPreparedDynamicLane, type LaneResolver } from "./function-object-lowering.js";
import { directFunctionExit, statementsThroughReturn } from "./function-returns.js";
import type { ObjectEnvironment } from "../lowering/object-environment.js";
import { parametersOf, type VarScope } from "../../shared/var-scopes.js";

/**
 * The binding in `scope` that a `var` declarator writes where it stands: its function's var ({@link bodyVarBinding}), or
 * (#8299, B.3.5) the simple catch parameter of the same name around it, a slot no function body marks. Not for
 * `arguments`: its `var` names the function's arguments object, and that declaration keeps its refusal.
 */
export function matchingVarBinding(
  declaration: ts.VariableDeclaration,
  scope: ReadonlyMap<string, ScopeBinding>,
): Extract<ScopeBinding, { kind: "local" | "slot" | "mappedParameter" }> | undefined {
  const { name, parent } = declaration;
  if (!ts.isIdentifier(name) || !ts.isVariableDeclarationList(parent) || !isVarDeclarationList(parent))
    return undefined;
  const binding = scope.get(name.text);
  return (
    bodyVarBinding(binding, enclosingFunctionBody(declaration)) ??
    (name.text !== "arguments" && namesSimpleCatchParameter(name) ? bodyVarBinding(binding, undefined) : undefined)
  );
}

/**
 * `binding` when `body`'s function made it its own `var` (`bodyVar`): a hoisted name's cell or slot, a mapped formal's
 * cell, or (#8269) an arguments object the body rebinds. A `var` of the name writes it; hoisting keeps it. With `body`
 * undefined (a script's `var`), any local, slot or mapped formal no function body marks.
 */
export function bodyVarBinding(
  binding: ScopeBinding | undefined,
  body: ts.Node | undefined,
): Extract<ScopeBinding, { kind: "local" | "slot" | "mappedParameter" }> | undefined {
  return (binding?.kind === "local" || binding?.kind === "slot" || binding?.kind === "mappedParameter") &&
    binding.bodyVar === body
    ? binding
    : undefined;
}

/**
 * Prepared lists may stop at a throw as well as a return. A with record hides its consulted names
 * from the local scope, but a var still belongs to the enclosing function, even on an untaken path.
 * Only accept slots tagged with the declaration’s own function body. Lexical declarations and
 * block functions in the suffix keep the full list and their ordinary binding checks.
 */
export function executableStatements(
  statements: readonly ts.Statement[],
  cx: {
    readonly scope: ReadonlyMap<string, ScopeBinding>;
    readonly resolver?: LaneResolver;
    readonly objectEnvironment?: ObjectEnvironment<ReadonlyMap<string, ScopeBinding>>;
  },
  nested: boolean,
): readonly ts.Statement[] {
  const prepared = onPreparedDynamicLane(cx.resolver);
  if (nested && !prepared) return statements;
  return statementsThroughReturn(
    statements,
    (d) => {
      if (matchingVarBinding(d, cx.scope)?.bodyVar !== undefined) return true;
      if (!prepared) return false;
      if (sharesSimpleParameter(d)) return true;
      for (let env = cx.objectEnvironment; env; env = env.outer)
        if (matchingVarBinding(d, env.entryScope)?.bodyVar !== undefined) return true;
      return false;
    },
    prepared ? directFunctionExit : ts.isReturnStatement,
  );
}

/** A simple formal and a same-named var share the incoming binding (§10.2.11). */
function sharesSimpleParameter(d: ts.VariableDeclaration): boolean {
  const name = d.name;
  if (!ts.isIdentifier(name) || !ts.isVariableDeclarationList(d.parent) || !isVarDeclarationList(d.parent))
    return false;
  const fn = enclosingFunctionBody(d)?.parent;
  return (
    !!fn &&
    ts.isFunctionLike(fn) &&
    isSimpleParameterList(fn.parameters) &&
    fn.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === name.text)
  );
}

/**
 * Where a hoisted name lives: a cell when a function inside the body names it (a capture needs the cell), else a slot
 * of the function.
 */
export type HoistedStorage = "cell" | "slot";

/** Every name a list of parameters (or declarators) binds. */
export function parameterNames(formals: readonly { readonly name: ts.BindingName }[]): Set<string> {
  return new Set(formals.flatMap((formal) => [...collectPatternBindingNames(formal.name)]));
}

/**
 * Whether one of a body's function `declarations` has the name of a formal of a list that is not simple: its binding
 * is then the body's own, apart from the parameter's (§10.2.11 steps 27-28), which no entry makes.
 */
export function declaresOverNonSimpleParameters(
  formals: readonly ts.ParameterDeclaration[],
  declarations: readonly ts.FunctionDeclaration[],
): boolean {
  if (isSimpleParameterList(formals)) return false;
  const names = parameterNames(formals);
  return declarations.some((declaration) => names.has(declaration.name!.text));
}

/** Parameter bindings and admitted function declarations established at the body's entry. */
export function functionEntry(
  body: ts.Block,
  resolver: (Pick<IrFromAstResolver, "dynamicClosureSignature"> & InPlaceResolver) | undefined,
  checker: ts.TypeChecker,
) {
  const declarations = body.statements.filter(
    (statement): statement is ts.FunctionDeclaration =>
      isFunctionLocalDeclaration(statement) && resolver?.dynamicClosureSignature?.(statement) !== undefined,
  );
  const formals = parametersOf(body.parent as VarScope);
  const parameters = parameterNames(formals);
  const overlapsNonSimpleParameters = declaresOverNonSimpleParameters(formals, declarations);
  const names = new Map(hoistedBodyNames(body, checker, resolver));
  // A var retains the incoming binding. A hoisted function initializes that name before the body runs.
  for (const name of parameters) names.delete(name);
  for (const declaration of declarations) names.set(declaration.name!.text, "cell");
  return { declarations, parameters, names, overlapsNonSimpleParameters };
}

/** Statements whose bindings and values have already been established at entry. */
export function alreadyHoistedStatements(
  body: ts.Block,
  declarations: readonly ts.FunctionDeclaration[],
  names: ReadonlyMap<string, HoistedStorage>,
  parameters: ReadonlySet<string>,
): ReadonlySet<ts.Statement> {
  const hoisted = new Set<ts.Statement>(declarations);
  for (const statement of body.statements) {
    if (
      ts.isVariableStatement(statement) &&
      isVarDeclarationList(statement.declarationList) &&
      statement.declarationList.declarations.every(
        (d) => !d.initializer && ts.isIdentifier(d.name) && (names.has(d.name.text) || parameters.has(d.name.text)),
      )
    )
      hoisted.add(statement);
  }
  return hoisted;
}

/** A binding of a function that a function inside it may share: a `var`, a `let` statement's or a parameter. */
export type CapturedBinding = ts.VariableDeclaration | ts.ParameterDeclaration;

interface BodyBindings {
  readonly hoisted: ReadonlySet<string>;
  /** Where functions inside the body name something, by that name, and where they name one of its bindings. */
  readonly namedInFunction: ReadonlyMap<string, readonly ts.Identifier[]>;
  readonly sharedBindings: ReadonlyMap<CapturedBinding, readonly ts.Identifier[]>;
  /**
   * (#8269) The names whose `var` is the binding the function's entry made before the body's hoisting: `arguments`
   * where the entry builds the object the body rebinds (`rebindsStableArguments`).
   */
  readonly entryBound: ReadonlySet<string>;
}

const analysed = new WeakMap<ts.Block, BodyBindings>();

/**
 * The names `body` binds at entry besides its top-level function declarations: a `var` that a function inside the
 * body reads or writes (one cell per activation, wherever the function is created), or that code reaches outside the
 * statement declaring it or before its declaration (from-ast binds a declaration where it stands), and the var binding
 * of each Annex B function (B.3.3.1). A `for-in` or (#8115) `for-of` head, a pattern's leaves too, writes the hoisted
 * `var`, and (#8135) so does a `with` body's initializer, through the object Environment Records past which the
 * `var` is bound. Analysed once per body.
 */
export function hoistedBodyNames(
  body: ts.Block,
  checker: ts.TypeChecker,
  resolver?: InPlaceResolver,
): ReadonlyMap<string, HoistedStorage> {
  const { hoisted, namedInFunction } = bodyBindings(body, checker);
  const storageOf = (name: string): HoistedStorage =>
    areCaptures(namedInFunction.get(name), body, resolver) ? "cell" : "slot";
  return new Map([...hoisted].map((name) => [name, storageOf(name)]));
}

/** One of `references`, which functions inside `body` make, is in a function that runs later than where it stands. */
function areCaptures(
  references: readonly ts.Identifier[] | undefined,
  body: ts.Block,
  resolver: InPlaceResolver | undefined,
): boolean {
  const isCapture = (node: ts.Node): boolean => {
    const fn = enclosingFunction(node)!;
    return fn.body !== body && (resolver?.numberVectors?.isInPlace(fn) !== true || isCapture(fn));
  };
  return references?.some(isCapture) === true;
}

/**
 * Whether a function inside `declaration`'s function reads or writes it, so it lives in one cell that function shares:
 * a parameter's made at entry, a `let` statement's where it is bound (per iteration in a loop body). A `const` (never
 * written) and a loop head's `let` (whose per-iteration copies are not modelled) have none: a closure writing such a
 * binding refuses. A `var`'s cell is a hoisted name (`hoistedBodyNames`).
 */
export function sharesCell(
  declaration: CapturedBinding,
  checker: ts.TypeChecker,
  resolver: InPlaceResolver | undefined,
): boolean {
  const body = enclosingFunctionBody(declaration);
  if (body === undefined || !ts.isBlock(body)) return false;
  return areCaptures(bodyBindings(body, checker).sharedBindings.get(declaration), body, resolver);
}

function bodyBindings(body: ts.Block, checker: ts.TypeChecker): BodyBindings {
  const known = analysed.get(body);
  if (known !== undefined) return known;
  const declarations = new Map<ts.Symbol, ts.VariableDeclaration[]>();
  const references = new Map<ts.Symbol, ts.Identifier[]>();
  const readByFunction = new Map<ts.Symbol, ts.Identifier[]>();
  const namedInFunction = new Map<string, ts.Identifier[]>();
  const hoisted = new Set<string>();
  const exits = new Map<ts.Block, ts.Statement | undefined>();
  const add = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [value]);
    else list.push(value);
  };
  const visit = (node: ts.Node, inFunction: boolean): void => {
    const symbol = ts.isIdentifier(node) ? identifierValueSymbol(checker, node) : undefined;
    if (symbol !== undefined) {
      add(references, symbol, node as ts.Identifier);
      if (inFunction) add(readByFunction, symbol, node as ts.Identifier);
    }
    if (ts.isIdentifier(node) && inFunction && !isOwnName(node)) add(namedInFunction, node.text, node);
    for (const name of bodyVarNames(node, body)) {
      // A suffix initializer never runs, but FunctionDeclarationInstantiation still creates its binding.
      const block = node.parent.parent.parent;
      if (ts.isBlock(block)) {
        if (!exits.has(block)) exits.set(block, block.statements.find(directFunctionExit));
        const exit = exits.get(block);
        if (exit && node.pos >= exit.end) hoisted.add(name.text);
      }
      // (#8135) The checker gives a `var` in a `with` body no symbol at its name; the name resolves to it there.
      const own = checker.getSymbolAtLocation(name) ?? withBodyReferenceSymbol(name, checker);
      if (own !== undefined) add(declarations, own, node as ts.VariableDeclaration);
    }
    if (ts.isFunctionDeclaration(node) && enclosingFunctionBody(node) === body && annexBApplies(node))
      hoisted.add(node.name!.text);
    ts.forEachChild(node, (child) => visit(child, inFunction || ts.isFunctionLike(node) || isInitializerCode(child)));
  };
  ts.forEachChild(body, (child) => visit(child, false));
  for (const [symbol, declared] of declarations) {
    if (
      declared.some(
        (d) => ts.isForInStatement(d.parent.parent) || ts.isForOfStatement(d.parent.parent) || isInWithBody(d),
      ) ||
      readByFunction.has(symbol) ||
      references.get(symbol)!.some((r) => declared.some((d) => outside(r, d)))
    )
      hoisted.add(symbol.name);
  }
  const sharedBindings = new Map(
    [...readByFunction].flatMap(([symbol, readers]) =>
      (symbol.declarations ?? []).filter((d) => isCellBinding(d, body)).map((d) => [d, readers] as const),
    ),
  );
  const entryBound = new Set(rebindsStableArguments(body.parent) ? ["arguments"] : []);
  const bindings = { hoisted, namedInFunction, sharedBindings, entryBound };
  analysed.set(body, bindings);
  return bindings;
}

/** A parameter of `body`'s function, or a `let` statement's binding in it. */
function isCellBinding(declaration: ts.Declaration, body: ts.Block): declaration is CapturedBinding {
  if (ts.isParameter(declaration)) return declaration.parent === body.parent;
  const list = declaration.parent;
  return (
    ts.isVariableDeclaration(declaration) &&
    enclosingFunctionBody(declaration) === body &&
    ts.isVariableDeclarationList(list) &&
    ts.isVariableStatement(list.parent) &&
    (list.flags & ts.NodeFlags.Let) !== 0
  );
}

/** A function's own name: no reference to the binding the function is assigned to. */
function isOwnName(identifier: ts.Identifier): boolean {
  return ts.isFunctionLike(identifier.parent) && identifier.parent.name === identifier;
}

/** A `var` declaration whose function body binds its name at entry: the provenance's dynamic local. */
export function isHoistedVar(declaration: ts.VariableDeclaration, checker: ts.TypeChecker): boolean {
  const body = enclosingFunctionBody(declaration);
  if (body === undefined || !ts.isBlock(body) || !isBodyVar(declaration, body)) return false;
  const { hoisted, entryBound } = bodyBindings(body, checker);
  return hoisted.has(declaration.name.text) || entryBound.has(declaration.name.text);
}

/** The names a `var` declarator of `body`'s function binds: its plain name, or (#8115) a for-of head pattern's leaves. */
function bodyVarNames(node: ts.Node, body: ts.Block): readonly ts.Identifier[] {
  if (!isBodyVarDeclarator(node, body)) return [];
  if (ts.isIdentifier(node.name)) return [node.name];
  return isForOfVarHeadList(node.parent) ? [...patternLeaves(node.name)].map((leaf) => leaf.name) : [];
}

/** A `var` declarator with a plain name whose function is `body`'s. */
function isBodyVar(node: ts.Node, body: ts.Block): node is ts.VariableDeclaration & { name: ts.Identifier } {
  return isBodyVarDeclarator(node, body) && ts.isIdentifier(node.name);
}

/** A `var` declarator whose function is `body`'s. */
function isBodyVarDeclarator(
  node: ts.Node,
  body: ts.Block,
): node is ts.VariableDeclaration & { parent: ts.VariableDeclarationList } {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    isVarDeclarationList(node.parent) &&
    enclosingFunctionBody(node) === body
  );
}

/**
 * Whether `reference` lies before `declaration` or outside the statement from-ast binds it in: its block, case block,
 * loop or `if` arm. A declaration that is a statement of the function body itself is bound for all the code after it.
 */
function outside(reference: ts.Identifier, declaration: ts.VariableDeclaration): boolean {
  if (reference.end <= declaration.pos) return true;
  const container = bindingContainer(declaration);
  return container !== undefined && ts.findAncestor(reference, (node) => node === container) === undefined;
}

function bindingContainer(declaration: ts.VariableDeclaration): ts.Node | undefined {
  const statement = declaration.parent.parent;
  if (ts.isForStatement(statement)) return statement;
  let container = statement.parent;
  while (ts.isLabeledStatement(container)) container = container.parent;
  if (ts.isCaseClause(container) || ts.isDefaultClause(container)) return container.parent;
  return container === enclosingFunctionBody(declaration) ? undefined : container;
}

/**
 * B.3.3.1: a function declaration in a block, a `case`/`default` clause or (B.3.4) an `if` arm of sloppy function code
 * also assigns a var binding of its name when it is evaluated, unless that `var` would be an early error (a
 * `let`/`const`/`class` or block function of the name in an enclosing scope, a `for` head or a destructuring catch
 * parameter; a plain catch parameter allows it, B.3.5) or the name is a parameter's.
 */
export function annexBApplies(declaration: ts.FunctionDeclaration): boolean {
  const body = enclosingFunctionBody(declaration);
  const name = declaration.name?.text;
  const { parent } = declaration;
  if (
    body === undefined ||
    name === undefined ||
    name === "arguments" ||
    declaration.asteriskToken !== undefined ||
    ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Async ||
    !(ts.isBlock(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent) || ts.isIfStatement(parent)) ||
    parent === body ||
    isStrictContext(parent)
  )
    return false;
  const parameters = (body.parent as ts.FunctionLikeDeclaration).parameters;
  if (parameters.some((parameter) => bindsName(parameter.name, name))) return false;
  for (let scope: ts.Node = parent; scope !== body.parent; scope = scope.parent)
    if (lexicallyDeclares(scope, name, scope === blockFunctionScope(declaration), body)) return false;
  return true;
}

/** The node whose entry binds a block function: its block, `if` arm, or the case block of its clause. */
export function blockFunctionScope(declaration: ts.FunctionDeclaration): ts.Node {
  const { parent } = declaration;
  return ts.isCaseClause(parent) || ts.isDefaultClause(parent) ? parent.parent : parent;
}

/**
 * Whether `scope` binds `name` lexically. A block function of the name is lexical in an enclosing block, not in the
 * declaration's own one (B.3.3.4 lets sloppy blocks repeat a function); the function body's own functions are vars.
 */
function lexicallyDeclares(scope: ts.Node, name: string, own: boolean, body: ts.Node): boolean {
  if (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) {
    const head = scope.initializer;
    return head !== undefined && ts.isVariableDeclarationList(head) && !isVarDeclarationList(head) && binds(head, name);
  }
  if (ts.isCatchClause(scope)) {
    const parameter = scope.variableDeclaration?.name;
    return parameter !== undefined && !ts.isIdentifier(parameter) && bindsName(parameter, name);
  }
  const statements = ts.isBlock(scope)
    ? scope.statements
    : ts.isCaseBlock(scope)
      ? scope.clauses.flatMap((clause) => [...clause.statements])
      : [];
  return statements.some(
    (statement) =>
      (ts.isVariableStatement(statement) &&
        !isVarDeclarationList(statement.declarationList) &&
        binds(statement.declarationList, name)) ||
      (ts.isClassDeclaration(statement) && statement.name?.text === name) ||
      (ts.isFunctionDeclaration(statement) && statement.name?.text === name && !own && scope !== body),
  );
}

function binds(list: ts.VariableDeclarationList, name: string): boolean {
  return list.declarations.some((declaration) => bindsName(declaration.name, name));
}

function bindsName(binding: ts.BindingName, name: string): boolean {
  return [...collectPatternBindingNames(binding)].includes(name);
}

/**
 * The names a function body writes, and which of its parameters need a slot. A parameter a function inside shares
 * lives in its body entry's cell instead (`sharesCell`), when it is written through a mapped arguments index or (#7909)
 * reassigned in a body the Prepared lane hoists (`hoistFunctionBody`, which a class constructor's `_init` body skips).
 */
export function functionMutations(
  fn: ts.FunctionLikeDeclaration,
  options: Pick<
    AstToIrOptions,
    "unselected" | "functionCodeStrict" | "checker" | "resolver" | "constructorInitClassShape"
  >,
) {
  const mutatedLets = collectMutatedLetNames(fn.body, options.unselected, options.resolver);
  const mapped = new Set<string>();
  // (#7926) Only a simple parameter list's arguments object is mapped (`argumentsUnmapped`).
  if (
    options.unselected &&
    options.functionCodeStrict === false &&
    isSimpleParameterList(fn.parameters) &&
    ts.isFunctionDeclaration(fn)
  ) {
    const { use, writes } = argumentsUsePlan(fn);
    if (use === "indexed") {
      for (const index of writes)
        if (index < fn.parameters.length) mapped.add((fn.parameters[index]!.name as ts.Identifier).text);
    }
  }
  const hoistedBody = onPreparedDynamicLane(options.resolver) && options.constructorInitClassShape === undefined;
  // A formal a sloppy arguments object maps lives in its cell (`entryArgumentsObject`), not in a slot.
  const objectMapped = options.unselected && options.functionCodeStrict === false && mappedArgumentNames(fn);
  return {
    mutatedLets,
    mutableParameter(parameter: ts.ParameterDeclaration, name: string): boolean {
      if (objectMapped && objectMapped.has(name)) return false;
      if (!mapped.has(name) && !mutatedLets.has(name)) return false;
      const inCell = mapped.has(name) || hoistedBody;
      return !inCell || !options.checker || !sharesCell(parameter, options.checker, options.resolver);
    },
  };
}

/**
 * An effect-free nullish receiver exits before evaluating an identifier target.
 * Declaration instantiation has already established the body's hoisted bindings.
 */
export function hasEmptyForInIteration(
  stmt: ts.ForInStatement,
  isGlobalUndefined: (id: ts.Identifier) => boolean,
): boolean {
  return (
    ts.isIdentifier(stmt.initializer) &&
    (skipOuterExpressions(stmt.expression).kind === ts.SyntaxKind.NullKeyword ||
      isUndefinedCompareOperand(stmt.expression, (_, id) => !isGlobalUndefined(id)))
  );
}

/** Whether a Prepared for-in can write a key to this hoisted binding. */
export function isDynamicForInBinding(binding: ScopeBinding): boolean {
  return binding.kind === "slot"
    ? !binding.i32Storage && (binding.asType ?? binding.type).kind === "dynamic"
    : binding.kind === "local" && binding.type.kind === "boxed" && binding.type.inner.kind === "dynamic";
}

/**
 * Locals and parameters explicitly assigned within this body, excluding nested functions but (#8537) for those lowered
 * in place. (#7377, #8113) On the Prepared lane also a for-in head's name and a for-of head's or an assignment pattern's
 * target names.
 */
export function collectMutatedLetNames(
  body: ts.ConciseBody | undefined,
  prepared = false,
  resolver?: InPlaceResolver,
): Set<string> {
  const writes = new Set<string>();
  if (!body) return writes;
  const visit = (node: ts.Node): void => {
    // Skip nested function bodies — their writes belong to their own
    // scope. The outer `mutatedLets` only governs outer-scope `let`s.
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ((ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && !resolver?.numberVectors?.isInPlace(node)) ||
      // (#8329) A class's constructor and accessors are closures as its methods are.
      (prepared && ts.isClassElement(node) && ts.isFunctionLike(node)) ||
      // (#8336) So is the code of an initializer.
      (prepared && node !== body && isInitializerCode(node))
    ) {
      return;
    }
    if (prepared && ts.isIdentifier(node) && (isForInHeadName(node) || isAssignedByPatternOrForOfHead(node)))
      writes.add(node.text);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (
        op === ts.SyntaxKind.EqualsToken ||
        (op >= ts.SyntaxKind.PlusEqualsToken && op <= ts.SyntaxKind.CaretEqualsToken)
      ) {
        const target = assignedIdentifier(node);
        if (target) writes.add(target.text);
      }
    }
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      const target = updatedIdentifier(node);
      if (target) writes.add(target.text);
    }
    forEachChild(node, visit);
  };
  visit(body);
  return writes;
}

/** (#8282) The simple catch binding hides the body var for ordinary reads and writes.
 * Preserve the original target through nested catches for Annex B copies only. */
export function catchParameterSlot(
  hidden: ScopeBinding | undefined,
  payloadSlot: number,
  carrier: boolean,
): ScopeBinding {
  const catchBodyVar =
    hidden?.kind === "slot" && hidden.catchBodyVar
      ? hidden.catchBodyVar
      : (hidden?.kind === "slot" || hidden?.kind === "local") && hidden.bodyVar
        ? hidden
        : undefined;
  return {
    ...(catchBodyVar ? { catchBodyVar } : {}),
    kind: "slot",
    slotIndex: payloadSlot,
    type: irVal({ kind: "externref" }),
    ...(carrier ? { asType: irDynamic() } : {}),
  };
}
