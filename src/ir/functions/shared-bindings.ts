// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8489) How a local that a function inside its own reads or writes is stored on the Prepared lane. A closure copies the
 * value of a binding nobody writes after its declaration; a written one lives in one cell that every function shares,
 * made where the binding is. from-ast asks it wherever it binds a local: a declaration, a pattern's leaf, a parameter, a
 * `for-of` head and a catch parameter.
 */
import { ts } from "../../ts-api.js";
import { isDefinitionPart } from "../../shared/class-syntax.js";
import { hasDynamicScope, identifierValueSymbol, identifierWritesOf } from "../../shared/binding-writes.js";
import { argumentsUsePlan } from "../analysis/ast-scope.js";
import type { InPlaceResolver } from "./in-place-callback.js";
import { patternLeaves } from "../bindings/binding-pattern-plan.js";
import { storesBinding } from "../bindings/const-binding-writes.js";

/** A declaration that binds a local name. */
export type LocalDeclaration = ts.VariableDeclaration | ts.BindingElement | ts.ParameterDeclaration;
/** A shared local's storage: a cell, or its value in each closure. */
export type SharedStorage = "cell" | "copy";

interface NamedSymbols {
  /** Where functions inside name each. */
  readonly nested: ReadonlyMap<ts.Symbol, readonly ts.Identifier[]>;
  readonly written: ReadonlySet<ts.Symbol>;
}

const analysed = new WeakMap<ts.Node, NamedSymbols>();

/**
 * The storage of `declaration`'s binding, or `undefined` where no function inside uses it. Also `undefined` for a written
 * head of a `for` statement that only its body's closures share: the body has a cell of its own for each iteration
 * (`loop-iteration-bindings.ts`).
 */
export function sharedStorage(
  declaration: LocalDeclaration,
  checker: ts.TypeChecker,
  resolver: InPlaceResolver | undefined,
): SharedStorage | undefined {
  const symbol = ts.isIdentifier(declaration.name) ? checker.getSymbolAtLocation(declaration.name) : undefined;
  const owner = ts.findAncestor(declaration.parent, ownsBindings);
  if (symbol === undefined || owner === undefined) return undefined;
  if (storageWithin(owner, symbol, checker, resolver) === undefined) return undefined;
  if (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) return "copy";
  if (!mayBeWritten(declaration, checker)) return "copy";
  const loop = forStatementOf(declaration);
  return loop === undefined || sharesHead(loop, checker, resolver) ? "cell" : undefined;
}

/**
 * Whether something writes `declaration`'s binding after its declaration, not only an inner binding of its name. Counts
 * as written: a name declared twice (a `var` of a parameter's), one that `eval` or a `with` body may reach, and a
 * parameter that the arguments object may write.
 */
export function mayBeWritten(declaration: LocalDeclaration, checker: ts.TypeChecker): boolean {
  const symbol = checker.getSymbolAtLocation(declaration.name);
  const owner = ts.findAncestor(declaration.parent, ownsBindings);
  return (
    symbol?.declarations?.length !== 1 ||
    owner === undefined ||
    hasDynamicScope(owner) ||
    namedSymbols(owner, checker).written.has(symbol) ||
    (ts.isParameter(declaration) && writesThroughArguments(declaration.parent))
  );
}

/** The names a `for` head declares with `let`, whose bindings each iteration copies (§14.7.4.4). */
export function iterationNames({ initializer: list }: ts.ForStatement): readonly ts.Identifier[] {
  if (list === undefined || !ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Let)) return [];
  return list.declarations.flatMap(({ name }) =>
    ts.isIdentifier(name) ? [name] : [...patternLeaves(name)].map((leaf) => leaf.name),
  );
}

/** Whether a closure made in the head of `loop` itself captures a written name of the head. */
function sharesHead(loop: ts.ForStatement, checker: ts.TypeChecker, resolver: InPlaceResolver | undefined): boolean {
  const { nested, written } = namedSymbols(loop, checker);
  return iterationNames(loop).some((name) => {
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol === undefined || !(written.has(symbol) || hasDynamicScope(loop))) return false;
    const inHead = nested.get(symbol)?.filter((id) => !ts.findAncestor(id, (node) => node === loop.statement));
    return areCaptures(inHead, loop, resolver);
  });
}

/** What `region` alone asks of `symbol`'s storage. A name that `eval` or a `with` body may reach counts as written. */
export function storageWithin(
  region: ts.Node,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  resolver: InPlaceResolver | undefined,
): SharedStorage | undefined {
  const { nested, written } = namedSymbols(region, checker);
  if (!areCaptures(nested.get(symbol), region, resolver)) return undefined;
  return written.has(symbol) || hasDynamicScope(region) ? "cell" : "copy";
}

/**
 * Whether one of `references`, which functions inside `region` make, is a capture: it is in a function that runs later
 * than where it stands, not (#8537) only in callbacks put in place of their call.
 */
export function areCaptures(
  references: readonly ts.Identifier[] | undefined,
  region: ts.Node,
  resolver: InPlaceResolver | undefined,
): boolean {
  const isCapture = (part: ts.Node): boolean =>
    part !== region &&
    part.parent !== region &&
    ((runsLater(part, part.parent) && resolver?.numberVectors?.isInPlace(part.parent) !== true) ||
      isCapture(part.parent));
  return references?.some(isCapture) === true;
}

export const ownsBindings = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node) || ts.isSourceFile(node);

function namedSymbols(region: ts.Node, checker: ts.TypeChecker): NamedSymbols {
  const known = analysed.get(region);
  if (known !== undefined) return known;
  const [nested, written] = [new Map<ts.Symbol, ts.Identifier[]>(), new Set<ts.Symbol>()];
  const visit = (node: ts.Node, inside: boolean): void => {
    const symbol = ts.isIdentifier(node) ? identifierValueSymbol(checker, node) : undefined;
    if (symbol !== undefined) {
      if (inside) {
        const references = nested.get(symbol);
        if (references === undefined) nested.set(symbol, [node as ts.Identifier]);
        else references.push(node as ts.Identifier);
      }
      if (storesBinding(node as ts.Identifier)) written.add(symbol);
    }
    // A `var` inside a catch that stores where it stands writes the catch parameter of its name (B.3.4), not the `var`.
    for (const { target } of identifierWritesOf(node)) {
      const stored = checker.resolveName(target.text, target, ts.SymbolFlags.Value, false);
      if (stored !== undefined && stored !== identifierValueSymbol(checker, target)) written.add(stored);
    }
    ts.forEachChild(node, (part) => visit(part, inside || (node !== region && runsLater(part, node))));
  };
  visit(region, false);
  const symbols = { nested, written };
  analysed.set(region, symbols);
  return symbols;
}

/**
 * Whether `part` runs as a function of its own: a child of a function, a class field (§15.7.10) or a static block, but
 * not a computed key or a decorator, which the code around the definition evaluates.
 */
export const runsLater = (part: ts.Node, node: ts.Node): boolean =>
  !isDefinitionPart(part) &&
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
