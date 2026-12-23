// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8489) How a local that a function inside its own reads or writes is stored on the Prepared lane. A closure copies the
 * value of a binding nobody writes after its declaration; a written one lives in one cell that every function shares,
 * made where the binding is. from-ast asks it wherever it binds a local: a declaration, a pattern's leaf, a parameter, a
 * `for-of` head and a catch parameter.
 */
import { ts } from "../../ts-api.js";
import { hasDynamicScope, identifierValueSymbol } from "../../shared/binding-writes.js";
import { argumentsUsePlan } from "../analysis/ast-scope.js";
import { storesBinding } from "../bindings/const-binding-writes.js";

/** A declaration that binds a local name. */
export type LocalDeclaration = ts.VariableDeclaration | ts.BindingElement | ts.ParameterDeclaration;
/** A shared local's storage: a cell, or its value in each closure. */
export type SharedStorage = "cell" | "copy";

interface SharedSymbols {
  readonly shared: ReadonlySet<ts.Symbol>;
  readonly written: ReadonlySet<ts.Symbol>;
}

const analysed = new WeakMap<ts.Node, SharedSymbols>();

/**
 * The storage of `declaration`'s binding, or `undefined` where no function inside uses it. Also `undefined` for a written
 * head of a `for` statement, which each iteration copies (`loop-iteration-bindings.ts`).
 */
export function sharedStorage(declaration: LocalDeclaration, checker: ts.TypeChecker): SharedStorage | undefined {
  const symbol = ts.isIdentifier(declaration.name) ? checker.getSymbolAtLocation(declaration.name) : undefined;
  const owner = ts.findAncestor(declaration.parent, ownsBindings);
  if (symbol === undefined || owner === undefined) return undefined;
  const storage = storageWithin(owner, symbol, checker);
  if (storage === undefined) return undefined;
  if (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) return "copy";
  // A name declared twice (a `var` of a parameter's) counts as written.
  const mayBeWritten =
    storage === "cell" ||
    symbol.declarations?.length !== 1 ||
    (ts.isParameter(declaration) && writesThroughArguments(declaration.parent));
  if (!mayBeWritten) return "copy";
  return forStatementOf(declaration) ? undefined : "cell";
}

/** What `region` alone asks of `symbol`'s storage. A name that `eval` or a `with` body may reach counts as written. */
export function storageWithin(region: ts.Node, symbol: ts.Symbol, checker: ts.TypeChecker): SharedStorage | undefined {
  const { shared, written } = sharedSymbols(region, checker);
  if (!shared.has(symbol)) return undefined;
  return written.has(symbol) || hasDynamicScope(region) ? "cell" : "copy";
}

const ownsBindings = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node) || ts.isSourceFile(node);

function sharedSymbols(region: ts.Node, checker: ts.TypeChecker): SharedSymbols {
  const known = analysed.get(region);
  if (known !== undefined) return known;
  const [shared, written] = [new Set<ts.Symbol>(), new Set<ts.Symbol>()];
  const visit = (node: ts.Node, inside: boolean): void => {
    const symbol = ts.isIdentifier(node) ? identifierValueSymbol(checker, node) : undefined;
    if (symbol !== undefined) {
      if (inside) shared.add(symbol);
      if (storesBinding(node as ts.Identifier)) written.add(symbol);
    }
    ts.forEachChild(node, (part) => visit(part, inside || (node !== region && runsLater(part, node))));
  };
  visit(region, false);
  const symbols = { shared, written };
  analysed.set(region, symbols);
  return symbols;
}

/**
 * Whether `part` runs as a function of its own: a child of a function, a class field (§15.7.10) or a static block, but
 * not a computed key, which the code around the definition evaluates.
 */
const runsLater = (part: ts.Node, node: ts.Node): boolean =>
  !ts.isComputedPropertyName(part) &&
  (ts.isFunctionLike(node) || ts.isPropertyDeclaration(node) || ts.isClassStaticBlockDeclaration(node));

/** Whether the arguments object of `fn` may write its parameters: any use of it but its length. */
function writesThroughArguments(fn: ts.SignatureDeclaration): boolean {
  const { use } = argumentsUsePlan(fn);
  return use !== "none" && use !== "length";
}

/** The `for` statement whose head declares `declaration`. */
export function forStatementOf(declaration: ts.Node): ts.ForStatement | undefined {
  const list = ts.findAncestor(declaration.parent, ts.isVariableDeclarationList);
  return list !== undefined && ts.isForStatement(list.parent) ? list.parent : undefined;
}
