// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8477) The `let`, `const` and (#8925) class bindings a Block or a CaseBlock makes at its entry (§14.2.3 BlockDeclarationInstantiation)
 * because code names them before the declaration ran: a function declaration of the list, or anything that stands before
 * the end of what it declares. Such a binding is a cell of the dynamic value, new at each entry, which the
 * declaration initializes. Any other binding is made where its declaration stands (`shared-bindings.ts`).
 */
import { ts } from "../../ts-api.js";
import { blockScopeStatements } from "../../shared/annexb-block-functions.js";
import { isClassDefinition } from "../../shared/class-syntax.js";
import { hasDynamicScope, identifierValueSymbol, stripParens } from "../../shared/binding-writes.js";
import { patternLeaves } from "../bindings/binding-pattern-plan.js";
import { hasNoAnnotation } from "./effective-type-annotations.js";
import { enclosingFunctionBody } from "./function-declaration-values.js";
import { runsLater } from "./shared-bindings.js";

/** A declaration that binds one lexical name. */
export type LexicalDeclaration = (ts.VariableDeclaration | ts.BindingElement | ts.ClassDeclaration) & {
  readonly name: ts.Identifier;
};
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

/**
 * Whether the statement of `declares` binds `let` or `const` names of a block, which may hide outer ones. A caller asks
 * once {@link entryLexicals} has bound the names that code of the block uses before their declaration: of the others no
 * code of the block can mean the outer binding.
 */
export function shadowsOuterBindings(declares: ts.Node): boolean {
  const statement = ts.findAncestor(declares, ts.isStatement);
  const list = lexicalListOf(statement);
  return (
    list !== undefined &&
    ts.isVariableStatement(statement!) &&
    (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0 &&
    !(ts.isBlock(list) && ts.isFunctionLike(list.parent)) &&
    !hasDynamicScope(list)
  );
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
  let calls: ReadonlyMap<ts.Node, number> | undefined;
  const refer = (declaration: LexicalDeclaration, name: ts.Identifier, fn: ts.Node | undefined): void => {
    // A clause runs without the ones before it.
    const first =
      evaluatedAt(fn ?? name, list) < declaration.end || clauseOf(name, list) !== clauseOf(declaration, list);
    // A typed function of the list is made where it stands.
    const hoisted =
      fn !== undefined && ts.isFunctionDeclaration(fn) && lexicalListOf(fn) === list && hasNoAnnotation(fn);
    if (hoisted || first) bound.add(declaration);
    if (
      hoisted
        ? ((calls ??= earliestCalls(list, checker)).get(fn) ?? Infinity) < declaration.end
        : first && (fn === undefined || fn !== functionValueOf(declaration))
    )
      mayComeFirst.add(declaration);
  };
  const visit = (node: ts.Node, fn: ts.Node | undefined): void => {
    const symbol = ts.isIdentifier(node) ? identifierValueSymbol(checker, node) : undefined;
    const declaration = symbol && declared.get(symbol);
    if (declaration !== undefined && !namesItself(node, declaration)) refer(declaration, node as ts.Identifier, fn);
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
  return blockScopeStatements(list).flatMap((statement) => {
    if (ts.isClassDeclaration(statement)) return isClassDefinition(statement) ? [statement as LexicalDeclaration] : [];
    if (!ts.isVariableStatement(statement)) return [];
    const kind = statement.declarationList.flags & ts.NodeFlags.BlockScoped;
    if (kind !== ts.NodeFlags.Let && kind !== ts.NodeFlags.Const) return [];
    return statement.declarationList.declarations.flatMap((declaration) =>
      ts.isIdentifier(declaration.name) ? [declaration as LexicalDeclaration] : [...patternLeaves(declaration.name)],
    );
  });
}

/** Whether `name` is the declared name, or stands in the class it names, whose own binding it reads (§15.7.14 step 3). */
const namesItself = (name: ts.Node, declaration: LexicalDeclaration): boolean =>
  name === declaration.name ||
  (ts.isClassDeclaration(declaration) && ts.findAncestor(name, (node) => node === declaration) !== undefined);

/** The clause of a CaseBlock `node` stands in; a Block has none. */
const clauseOf = (node: ts.Node, list: LexicalList): ts.Node | undefined =>
  ts.isCaseBlock(list) ? ts.findAncestor(node, ({ parent }) => parent === list) : undefined;

/** The function that is the whole initializer: nothing calls it before the binding has its value. */
function functionValueOf(declaration: LexicalDeclaration): ts.Node | undefined {
  return ts.isClassDeclaration(declaration) || !declaration.initializer
    ? undefined
    : stripParens(declaration.initializer);
}

/**
 * Where `node` of `list` is evaluated, as a position in the text: its own, but a pattern's initializer comes before the
 * pattern (§14.3.1.2), whose leaves are initialized one after the other.
 */
function evaluatedAt(node: ts.Node, list: LexicalList): number {
  let at = node.pos;
  for (let part = node; part !== list && !ts.isSourceFile(part); part = part.parent)
    if (ts.isVariableDeclaration(part.parent) && part === part.parent.initializer && !ts.isIdentifier(part.parent.name))
      at = part.parent.pos;
  return at;
}

/**
 * The earliest position (`evaluatedAt`) where code outside every function declaration may call each function
 * declaration around `list`, directly or through another one. Code behind the list counts as earlier than all of it:
 * the list may be left early while an Annex B `var` keeps its function.
 */
function earliestCalls(list: LexicalList, checker: ts.TypeChecker): ReadonlyMap<ts.Node, number> {
  const body = enclosingFunctionBody(list) ?? list.getSourceFile();
  const named = new Map<string, ts.FunctionDeclaration[]>();
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) append(named, node.name.text, node);
    ts.forEachChild(node, collect);
  };
  collect(body);
  const fromCode: { readonly fn: ts.Node; readonly at: number }[] = [];
  const fromFunction = new Map<ts.Node, ts.Node[]>();
  const visit = (node: ts.Node, caller: ts.Node | undefined): void => {
    if (ts.isIdentifier(node) && !isDeclaredName(node))
      for (const fn of named.get(node.text) ?? []) {
        if (!mayName(node, fn, checker)) continue;
        if (caller !== undefined) append(fromFunction, caller, fn);
        else fromCode.push({ fn, at: node.pos >= list.end ? -1 : evaluatedAt(node, list) });
      }
    ts.forEachChild(node, (part) => visit(part, ts.isFunctionDeclaration(node) ? node : caller));
  };
  visit(body, undefined);
  const earliest = new Map<ts.Node, number>();
  const reach = (fn: ts.Node, at: number): void => {
    if (earliest.has(fn)) return;
    earliest.set(fn, at);
    for (const called of fromFunction.get(fn) ?? []) reach(called, at);
  };
  for (const { fn, at } of fromCode.sort((a, b) => a.at - b.at)) reach(fn, at);
  return earliest;
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key);
  if (values === undefined) map.set(key, [value]);
  else values.push(value);
}

/** Whether `name` may mean `fn`: by its symbol, or outside `fn`'s block by the text, which an Annex B `var` shares. */
const mayName = (name: ts.Identifier, fn: ts.FunctionDeclaration, checker: ts.TypeChecker): boolean =>
  identifierValueSymbol(checker, name) === checker.getSymbolAtLocation(fn.name!) ||
  ts.findAncestor(name, (node) => node === fn.parent) === undefined;

const isDeclaredName = (name: ts.Identifier): boolean =>
  ts.isFunctionDeclaration(name.parent) && name.parent.name === name;
