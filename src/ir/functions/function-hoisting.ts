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
  hasWithStatement,
  updatedIdentifier,
  identifierValueSymbol,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { annexBBlockFunctions } from "../../shared/annexb-block-functions.js";
import { definitionParts, isInitializerCode } from "../../shared/class-syntax.js";
import { isDescendantOf, isNonPropertyIdentifier } from "../../shared/identifier-positions.js";
import { isSimpleParameterList } from "../../shared/is-strict-function.js";
import {
  isInWithBody,
  isLetOrConstDeclarationList,
  isVarDeclarationList,
  namesSimpleCatchParameter,
  withBodyReferenceSymbol,
} from "../../shared/var-declaration-lists.js";
import { isAssignedByPatternOrForOfHead, isForInHeadName } from "../bindings/destructuring-pattern-shape.js";
import {
  argumentsUsePlan,
  collectPatternBindingNames,
  collectReferencedIdentifiers,
  mappedArgumentNames,
  rebindsStableArguments,
} from "../analysis/ast-scope.js";
import {
  bindingDeclarationList,
  isBindingLeaf,
  patternLeaves,
  patternRootDeclaration,
  type BindingLeaf,
} from "../bindings/binding-pattern-plan.js";
import { isUndefinedCompareOperand } from "../analysis/operand-admissibility.js";
import type { AstToIrOptions, IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import type { InPlaceResolver } from "./in-place-callback.js";
import { enclosingFunctionBody, isFunctionLocalDeclaration } from "./function-declaration-values.js";
import { isGlobalConstantVar } from "../modules/module-init-vars.js";
import { sharesFunctionBinding } from "../modules/script-function-bindings.js";
import { onPreparedDynamicLane, type LaneResolver } from "./function-object-lowering.js";
import { holdsDirectEval } from "../eval/text-at-call.js";
import { isEntryLexical } from "./entry-lexicals.js";
import { isRepeatedVarBinding } from "./function-local-var.js";
import { areCaptures, mayBeWritten, sharedStorage } from "./shared-bindings.js";
import { directFunctionExit, statementsThroughReturn } from "../../shared/function-returns.js";
import type { ObjectEnvironment } from "../lowering/object-environment.js";
import { isFunctionScopeBoundary, parametersOf, type VarScope } from "../../shared/var-scopes.js";

/**
 * The binding in `scope` that a `var` declarator or a leaf of its pattern writes where it stands: its function's var ({@link bodyVarBinding}), or
 * (#8299, B.3.5) the simple catch parameter of the same name around it, a slot no function body marks. Not for
 * `arguments`: its `var` names the function's arguments object, and that declaration keeps its refusal.
 */
export function matchingVarBinding(
  declaration: ts.VariableDeclaration | BindingLeaf,
  scope: ReadonlyMap<string, ScopeBinding>,
): Extract<ScopeBinding, { kind: "local" | "slot" | "mappedParameter" }> | undefined {
  const { name } = declaration;
  const list = bindingDeclarationList(declaration);
  if (!ts.isIdentifier(name) || !list || !isVarDeclarationList(list)) return undefined;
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

type HomeResolver = Pick<IrFromAstResolver, "createsFunctionObjects" | "oneRunHome">;

/** (#9658) Whether the `var` is one of a function that runs once, whose entry has set the global that holds it. */
function livesInGlobal(declaration: ts.VariableDeclaration | BindingLeaf, resolver: HomeResolver | undefined): boolean {
  const { name } = declaration;
  const list = bindingDeclarationList(declaration);
  if (!ts.isIdentifier(name) || !list || !isVarDeclarationList(list)) return false;
  const body = enclosingFunctionBody(list);
  return body !== undefined && resolver?.oneRunHome?.(name.text, body) !== undefined;
}

/**
 * Prepared lists may stop at a throw as well as a return. A with record hides its consulted names
 * from the local scope, but a var still belongs to the enclosing function, even on an untaken path.
 * Only accept slots tagged with the declaration’s own function body. Observable lexical declarations
 * and block functions in the suffix keep the full list and their ordinary binding checks.
 */
export function executableStatements(
  statements: readonly ts.Statement[],
  cx: {
    readonly scope: ReadonlyMap<string, ScopeBinding>;
    readonly resolver?: HomeResolver;
    readonly checker?: ts.TypeChecker;
    readonly objectEnvironment?: ObjectEnvironment<ReadonlyMap<string, ScopeBinding>>;
  },
  nested: boolean,
): readonly ts.Statement[] {
  const prepared = onPreparedDynamicLane(cx.resolver);
  if (nested && !prepared) return statements;
  // A direct lexical in this body's unreachable suffix cannot be observed when no earlier
  // code or hoisted declaration needs its entry cell. Dynamic lookup can name it unseen.
  let staticScope: boolean | undefined;
  const unobserved = (d: ts.VariableDeclaration): boolean => {
    const { checker } = cx;
    if (nested || !checker || cx.objectEnvironment) return false;
    const statement = d.parent.parent;
    if (!ts.isVariableStatement(statement) || statement.parent !== enclosingFunctionBody(d)) return false;
    const names = ts.isIdentifier(d.name) ? [d] : [...patternLeaves(d.name)];
    return (
      names.every((name) => checker.getSymbolAtLocation(name.name) !== undefined && !isEntryLexical(name, checker)) &&
      (staticScope ??= !hasWithStatement(statement.parent) && !holdsDirectEval(statement.parent))
    );
  };
  return statementsThroughReturn(
    statements,
    (d) => {
      if (matchingVarBinding(d, cx.scope)?.bodyVar !== undefined || livesInGlobal(d, cx.resolver)) return true;
      if (!prepared) return false;
      if (ts.isVariableDeclarationList(d.parent) && isLetOrConstDeclarationList(d.parent)) {
        return unobserved(d);
      }
      if (sharesParameter(d)) return true;
      for (let env = cx.objectEnvironment; env; env = env.outer)
        if (matchingVarBinding(d, env.entryScope)?.bodyVar !== undefined) return true;
      return false;
    },
    prepared ? directFunctionExit : ts.isReturnStatement,
  );
}

/**
 * Whether the `var` declarator or leaf `d` makes no binding of its own, so that its value is an assignment. On the Prepared
 * lane that is also (#8232, #8300) one of a Script function's or an undeletable global's name, and (#8952) one of a
 * formal's.
 */
export function writesExistingBinding(
  d: ts.VariableDeclaration | BindingLeaf,
  { scope, resolver }: { readonly scope: ReadonlyMap<string, ScopeBinding>; readonly resolver?: HomeResolver },
): boolean {
  if (matchingVarBinding(d, scope) || livesInGlobal(d, resolver)) return true;
  return onPreparedDynamicLane(resolver) && (sharesFunctionBinding(d) || isGlobalConstantVar(d) || sharesParameter(d));
}

/**
 * Whether the `var` has the name of a formal, whose binding it shares (§10.2.11); a var that stands apart from it
 * (`functionEntry`) has a binding of the body's own.
 */
function sharesParameter(d: ts.VariableDeclaration | BindingLeaf): d is typeof d & { readonly name: ts.Identifier } {
  const { name } = d;
  const list = bindingDeclarationList(d);
  if (!ts.isIdentifier(name) || !list || !isVarDeclarationList(list)) return false;
  const fn = enclosingFunctionBody(d)?.parent;
  return !!fn && ts.isFunctionLike(fn) && parameterNames(fn.parameters).has(name.text);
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

/** What functions in the parameter list name. */
export function namedInListClosures(parameters: readonly ts.ParameterDeclaration[]): ReadonlySet<string> {
  const named = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (isFunctionScopeBoundary(node)) collectReferencedIdentifiers(node, named);
    else ts.forEachChild(node, collect);
  };
  parameters.forEach(collect);
  return named;
}

/**
 * Parameter bindings and admitted function declarations established at the body's entry. The `var`s that stand `apart`
 * from the parameter of their name start with its value (§10.2.11 step 28): the others can share its binding, as no
 * code sees the two. The `var` of an eval is not one of the body's (`bindsInListAlone`).
 */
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
  const names = new Map(hoistedBodyNames(body, checker, resolver));
  // A var retains the incoming binding. A hoisted function initializes that name before the body runs.
  for (const name of parameters) names.delete(name);
  for (const declaration of declarations) names.set(declaration.name!.text, "cell");
  const { vars } = bodyBindings(body, checker);
  const inClosures = namedInListClosures(formals);
  const entryNames = rebindsStableArguments(body.parent) ? [...parameters, "arguments"] : [...parameters];
  const apart = entryNames.filter((name) => inClosures.has(name) && vars.has(name) && !names.has(name));
  return { declarations, parameters, names, apart };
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

interface BodyBindings {
  readonly hoisted: ReadonlySet<string>;
  /** Every name a `var` of the body declares. */
  readonly vars: ReadonlySet<string>;
  /** Where functions inside the body name something, by that name. */
  readonly namedInFunction: ReadonlyMap<string, readonly ts.Identifier[]>;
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
 * statement declaring it or before its declaration (from-ast binds a declaration where it stands), or (#9101) whose
 * name another declaration of the body has too, and the var binding of each Annex B function (B.3.3.1). A `for-in` or
 * (#8115) `for-of` head, a pattern's leaves too, writes the hoisted `var`, and (#8135) so does a `with` body's
 * initializer, through the object Environment Records past which the `var` is bound. Analysed once per body.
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

function bodyBindings(body: ts.Block, checker: ts.TypeChecker): BodyBindings {
  const known = analysed.get(body);
  if (known !== undefined) return known;
  const declarations = new Map<ts.Symbol, ts.VariableDeclaration[]>();
  const references = new Map<ts.Symbol, ts.Identifier[]>();
  const readByFunction = new Set<ts.Symbol>();
  const namedInFunction = new Map<string, ts.Identifier[]>();
  const hoisted = new Set<string>();
  const vars = new Set<string>();
  const exits = new Map<ts.Block, ts.Statement | undefined>();
  const add = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [value]);
    else list.push(value);
  };
  const visit = (node: ts.Node, inFunction: boolean): void => {
    if (isNonPropertyIdentifier(node)) {
      const symbol = identifierValueSymbol(checker, node);
      if (symbol !== undefined) {
        add(references, symbol, node);
        if (inFunction) readByFunction.add(symbol);
      }
      if (inFunction && !isOwnName(node)) add(namedInFunction, node.text, node);
    }
    for (const name of bodyVarNames(node, body)) {
      vars.add(name.text);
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
      declared.some((d) => isRepeatedVarBinding(d, symbol.name)) ||
      references.get(symbol)!.some((r) => declared.some((d) => outside(r, d)))
    )
      hoisted.add(symbol.name);
  }
  const entryBound = new Set(rebindsStableArguments(body.parent) ? ["arguments"] : []);
  const bindings = { hoisted, vars, namedInFunction, entryBound };
  analysed.set(body, bindings);
  return bindings;
}

/** A function's own name: no reference to the binding the function is assigned to. */
function isOwnName(identifier: ts.Identifier): boolean {
  return ts.isFunctionLike(identifier.parent) && identifier.parent.name === identifier;
}

/** A name of a `var` declaration whose function body binds it at entry: the provenance's dynamic local. */
export function isHoistedVar({ name }: ts.VariableDeclaration | ts.BindingElement, checker: ts.TypeChecker): boolean {
  if (!ts.isIdentifier(name)) return false;
  const body = enclosingFunctionBody(name.parent);
  const root = ts.isBindingElement(name.parent) ? patternRootDeclaration(name.parent) : name.parent;
  if (body === undefined || !ts.isBlock(body) || !isBodyVarDeclarator(root, body)) return false;
  const { hoisted, entryBound } = bodyBindings(body, checker);
  return hoisted.has(name.text) || entryBound.has(name.text);
}

/** The names a `var` declarator of `body`'s function binds: its plain name, or the leaves of its pattern. */
function bodyVarNames(node: ts.Node, body: ts.Block): readonly ts.Identifier[] {
  if (!isBodyVarDeclarator(node, body)) return [];
  return ts.isIdentifier(node.name) ? [node.name] : [...patternLeaves(node.name)].map((leaf) => leaf.name);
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
 * Whether `reference` lies before `declaration`, (#9687) in its initializer (`var ns = ns || {}`), or outside the
 * code from-ast binds it for: its block, loop, `if` arm, or clause of a `switch`, since a later clause also runs without
 * it. A declaration that is a statement of the function body itself is bound for all the code after it.
 */
function outside(reference: ts.Identifier, declaration: ts.VariableDeclaration): boolean {
  const { initializer } = declaration;
  if (reference.end <= declaration.pos || (initializer && isDescendantOf(reference, initializer))) return true;
  const container = bindingContainer(declaration);
  return container !== undefined && !isDescendantOf(reference, container);
}

function bindingContainer(declaration: ts.VariableDeclaration): ts.Node | undefined {
  const statement = declaration.parent.parent;
  if (ts.isForStatement(statement)) return statement;
  let container = statement.parent;
  while (ts.isLabeledStatement(container)) container = container.parent;
  return container === enclosingFunctionBody(declaration) ? undefined : container;
}

/**
 * B.3.3.1: whether a block function of function code also assigns a var binding of its name when it is evaluated.
 */
export function annexBApplies(declaration: ts.FunctionDeclaration): boolean {
  const body = enclosingFunctionBody(declaration);
  return (
    body !== undefined &&
    annexBBlockFunctions(body.parent).some((entry) => entry.declaration === declaration && entry.writesVar)
  );
}

/** The node whose entry binds a block function: its block, `if` arm, or the case block of its clause. */
export function blockFunctionScope(declaration: ts.FunctionDeclaration): ts.Node {
  const { parent } = declaration;
  return ts.isCaseClause(parent) || ts.isDefaultClause(parent) ? parent.parent : parent;
}

/**
 * The names a function body writes, and which of its parameters need a slot. A parameter a function inside shares
 * lives in its body entry's cell instead (`sharedStorage`), when it is written through a mapped arguments index or (#7909)
 * reassigned in a body the Prepared lane hoists (`hoistFunctionBody`, which a class constructor's `_init` body skips).
 */
export function functionMutations(
  fn: ts.FunctionLikeDeclaration,
  options: Pick<
    AstToIrOptions,
    "unselected" | "functionCodeStrict" | "checker" | "resolver" | "constructorInitClassShape"
  >,
) {
  const mutatedLets = collectMutatedLetNames(fn.body, options.unselected, options.resolver, fn.parameters);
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
  // Without a checker every inner binding of the name counts.
  const written = (parameter: ts.ParameterDeclaration): boolean =>
    !options.checker || mayBeWritten(parameter, options.checker);
  const hoistedBody = onPreparedDynamicLane(options.resolver) && options.constructorInitClassShape === undefined;
  // A formal a sloppy arguments object maps lives in its cell (`entryArgumentsObject`), not in a slot.
  const objectMapped = options.unselected && options.functionCodeStrict === false && mappedArgumentNames(fn);
  return {
    mutatedLets,
    mutableParameter(parameter: ts.ParameterDeclaration, name: string): boolean {
      if (objectMapped && objectMapped.has(name)) return false;
      if (!mapped.has(name) && !(mutatedLets.has(name) && written(parameter))) return false;
      const inCell = mapped.has(name) || hoistedBody;
      return !inCell || !options.checker || sharedStorage(parameter, options.checker, options.resolver) === undefined;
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

/** Whether `node` declares a name together with a value for it: a declarator with an initializer, or a pattern's leaf. */
const declaresValue = (node: ts.Node): node is ts.VariableDeclaration | BindingLeaf =>
  ts.isBindingElement(node) ? isBindingLeaf(node) : ts.isVariableDeclaration(node) && node.initializer !== undefined;

/**
 * Locals and parameters explicitly assigned within this body, excluding nested functions but (#8537) for those lowered
 * in place. (#7377, #8113) On the Prepared lane also a for-in head's name and a for-of head's or an assignment pattern's
 * target names, (#8521) the assignments of the `parameters` before it (`(p, a = (p = 5)) => p`), and (#8952) a `var`
 * that gives a formal a value.
 */
export function collectMutatedLetNames(
  body: ts.Node | undefined,
  prepared = false,
  resolver?: InPlaceResolver,
  parameters: readonly ts.ParameterDeclaration[] = [],
): Set<string> {
  const writes = new Set<string>();
  const visit = (node: ts.Node): void => {
    // Skip nested function bodies — their writes belong to their own
    // scope. The outer `mutatedLets` only governs outer-scope `let`s.
    if (ts.isFunctionDeclaration(node)) return;
    if (ts.isFunctionExpression(node) || ts.isArrowFunction(node))
      if (!resolver?.numberVectors?.isInPlace(node)) return;
    // (#8329) A class's constructor and accessors are closures as its methods are.
    if (ts.isMethodDeclaration(node) || (prepared && ts.isClassElement(node) && ts.isFunctionLike(node))) {
      // (#8489) A computed key runs in this scope, (#9161) and so does a decorator.
      if (prepared) definitionParts(node).forEach(visit);
      return;
    }
    // (#8336) So is the code of an initializer.
    if (prepared && node !== body && isInitializerCode(node)) {
      return;
    }
    if (prepared && ts.isIdentifier(node) && (isForInHeadName(node) || isAssignedByPatternOrForOfHead(node)))
      writes.add(node.text);
    if (prepared && declaresValue(node) && sharesParameter(node)) writes.add(node.name.text);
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
  if (prepared) parameters.forEach(visit);
  if (body) visit(body);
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
