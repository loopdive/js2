// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8477) The `let` and `const` bindings a Block or a CaseBlock makes at its entry (§14.2.3 BlockDeclarationInstantiation)
 * because code names them before the declaration ran: a function declaration of the list, or anything that stands before
 * the declaration's end. Such a binding is a cell of the dynamic value, new at each entry, which the
 * declaration initializes. Any other binding is made where its declaration stands (`shared-bindings.ts`).
 */
import { ts } from "../../ts-api.js";
import { hasDynamicScope, identifierValueSymbol, stripParens } from "../../shared/binding-writes.js";
import { patternLeaves } from "../bindings/binding-pattern-plan.js";
import { enclosingFunctionBody } from "./function-declaration-values.js";
import { runsLater } from "./shared-bindings.js";

/** A declaration that binds one lexical name. */
export type LexicalDeclaration = (ts.VariableDeclaration | ts.BindingElement) & { readonly name: ts.Identifier };
type LexicalList = ts.Block | ts.CaseBlock;

/** How a binding made at entry is read: `checked` where a read or write may come before the initialization. */
export interface EntryLexical {
  readonly checked: boolean;
}

const NONE: ReadonlyMap<LexicalDeclaration, EntryLexical> = new Map();
const analysed = new WeakMap<LexicalList, ReadonlyMap<LexicalDeclaration, EntryLexical>>();

/** The list whose entry binds what `statement` declares. */
export function lexicalListOf(statement: ts.Node | undefined): LexicalList | undefined {
  const parent = statement?.parent;
  if (parent === undefined || ts.isBlock(parent)) return parent;
  return ts.isCaseOrDefaultClause(parent) ? parent.parent : undefined;
}

/** Whether the entry of its block or function body binds `declaration`. */
export function isEntryLexical(declaration: ts.VariableDeclaration, checker: ts.TypeChecker): boolean {
  const list = lexicalListOf(declaration.parent.parent);
  return list !== undefined && entryLexicals(list, checker).has(declaration as LexicalDeclaration);
}

export function entryLexicals(
  list: LexicalList,
  checker: ts.TypeChecker,
): ReadonlyMap<LexicalDeclaration, EntryLexical> {
  const known = analysed.get(list);
  if (known !== undefined) return known;
  const declared = new Map(
    lexicalNames(list).map((declaration) => [checker.getSymbolAtLocation(declaration.name), declaration]),
  );
  const found = declared.size === 0 ? NONE : madeAtEntry(list, declared, checker);
  analysed.set(list, found);
  return found;
}

function madeAtEntry(
  list: LexicalList,
  declared: ReadonlyMap<ts.Symbol | undefined, LexicalDeclaration>,
  checker: ts.TypeChecker,
): ReadonlyMap<LexicalDeclaration, EntryLexical> {
  const bound = new Set<LexicalDeclaration>();
  const mayComeFirst = new Set<LexicalDeclaration>();
  const refer = (declaration: LexicalDeclaration, name: ts.Identifier, fn: ts.Node | undefined): void => {
    const variable = ts.findAncestor(declaration, ts.isVariableDeclaration)!;
    // A clause runs without the ones before it.
    const first = (fn ?? name).pos < variable.end || clauseOf(name, list) !== clauseOf(declaration, list);
    const hoisted = fn !== undefined && ts.isFunctionDeclaration(fn) && lexicalListOf(fn) === list;
    if (hoisted || first) bound.add(declaration);
    if (hoisted ? runsBefore(fn, variable.end, list) : first && (fn === undefined || fn !== functionValueOf(variable)))
      mayComeFirst.add(declaration);
  };
  const visit = (node: ts.Node, fn: ts.Node | undefined): void => {
    const symbol = ts.isIdentifier(node) ? identifierValueSymbol(checker, node) : undefined;
    const declaration = symbol && declared.get(symbol);
    if (declaration !== undefined && node !== declaration.name) refer(declaration, node as ts.Identifier, fn);
    ts.forEachChild(node, (part) => visit(part, fn ?? (runsLater(part, node) ? node : undefined)));
  };
  visit(list, undefined);
  // `eval` and a `with` body name bindings no identifier shows, and the global object holds a script's block functions.
  const reachable = ts.isCaseBlock(list) || hasDynamicScope(list) || enclosingFunctionBody(list) === undefined;
  return new Map(
    [...bound].map((declaration) => [declaration, { checked: reachable || mayComeFirst.has(declaration) }]),
  );
}

function lexicalNames(list: LexicalList): LexicalDeclaration[] {
  const statements = ts.isBlock(list) ? list.statements : list.clauses.flatMap((clause) => [...clause.statements]);
  return statements.flatMap((statement) => {
    if (!ts.isVariableStatement(statement)) return [];
    const kind = statement.declarationList.flags & ts.NodeFlags.BlockScoped;
    if (kind !== ts.NodeFlags.Let && kind !== ts.NodeFlags.Const) return [];
    return statement.declarationList.declarations.flatMap((declaration) =>
      ts.isIdentifier(declaration.name) ? [declaration as LexicalDeclaration] : [...patternLeaves(declaration.name)],
    );
  });
}

/** The clause of a CaseBlock `node` stands in; a Block has none. */
const clauseOf = (node: ts.Node, list: LexicalList): ts.Node | undefined =>
  ts.isCaseBlock(list) ? ts.findAncestor(node, ({ parent }) => parent === list) : undefined;

/** The function that is the whole initializer: nothing calls it before the binding has its value. */
function functionValueOf({ initializer }: ts.VariableDeclaration): ts.Node | undefined {
  return initializer && stripParens(initializer);
}

/**
 * Whether code may call the function declaration `fn` of `list` before the declaration that stops at `end` ran: code
 * that stands before `end`, or behind the list, which may be left early while an Annex B `var` keeps the function. The
 * code names `fn`, or a declaration of the same function that does.
 */
function runsBefore(fn: ts.FunctionDeclaration, end: number, list: LexicalList): boolean {
  const callers = new Set([fn.name!.text]);
  const names = (node: ts.Node, by: string | undefined): boolean => {
    if (ts.isIdentifier(node) && callers.has(node.text) && !isDeclaredName(node)) {
      if (by === undefined) return node.pos < end || node.pos >= list.end;
      callers.add(by);
    }
    const inside = ts.isFunctionDeclaration(node) ? node.name!.text : by;
    return ts.forEachChild(node, (child) => names(child, inside) || undefined) === true;
  };
  const body = enclosingFunctionBody(fn) ?? fn.getSourceFile();
  for (let known = 0; known !== callers.size; ) {
    known = callers.size;
    if (names(body, undefined)) return true;
  }
  return false;
}

const isDeclaredName = (name: ts.Identifier): boolean =>
  ts.isFunctionDeclaration(name.parent) && name.parent.name === name;
