// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9461) Variables that a function declares again for each use: `for (var i = 0; …) …; for (var i = 0; …) …`.
 *
 * To JavaScript this is one variable of the whole function, which holds `undefined` first. Where every use follows a
 * declaration that stores into it, no use can tell the parts apart, so each part gets a name of its own, as if it had
 * been declared with `let`. What a part holds is then known from that part alone. Only the name of a function or class
 * would tell: the variable that an anonymous one is stored into gives it.
 */
import { hasDynamicScope, isDeclaredLocalName, isNonReferenceName, isTypePosition } from "../shared/binding-writes.js";
import { isSimpleParameterList } from "../shared/is-strict-function.js";
import { isAnonymousFunctionDefinition } from "../shared/named-evaluation.js";
import { isVarDeclarationList } from "../shared/var-declaration-lists.js";
import { opensVarScope, parametersOf, type VarScope } from "../shared/var-scopes.js";
import { forEachChild, ts } from "../ts-api.js";
import { namesIn, splitVariables } from "./js-variable-split.js";

type Scope = VarScope | ts.SourceFile;
type VarDeclaration = ts.VariableDeclaration & {
  readonly name: ts.Identifier;
  readonly parent: ts.VariableDeclarationList;
};

/** The text, by its positions, in which every use of a variable runs after the declaration in front of it. */
interface Part {
  readonly start: number;
  end: number;
  readonly uses: ts.Identifier[];
}

/** Give the parts of the repeated variables of the unchecked `file` their own names. Its text stays. */
export function separateRepeatedVariables(file: ts.SourceFile): void {
  const scopes = variablesByScope(file);
  const hasRepeated = [...scopes.values()].some(({ repeated }) => repeated.size > 0);
  if (!hasRepeated || hasDynamicScope(file)) return;
  const names = new Map<number, string>();
  const freshName = freshNames(file);
  for (const scope of scopes.keys()) {
    for (const [name, uses] of usesOfRepeated(scope, scopes)) {
      for (const part of partsOf(uses)?.slice(1) ?? []) {
        const fresh = freshName(name);
        for (const use of part.uses) names.set(use.end, fresh);
      }
    }
  }
  if (names.size > 0) splitVariables(file, { names, variables: new Map() }, false);
}

interface ScopeVariables {
  /** The names that mean variables of the scope everywhere in it. */
  readonly own: ReadonlySet<string>;
  /** The names it declares with `var` more than once. */
  readonly repeated: ReadonlySet<string>;
}

type VariablesByScope = ReadonlyMap<Scope, ScopeVariables>;

function variablesByScope(file: ts.SourceFile): VariablesByScope {
  const scopes = new Map<Scope, ScopeVariables>();
  const visitScope = (scope: Scope): void => {
    const own = new Set<string>();
    const repeated = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (opensVarScope(node)) {
        visitScope(node);
        return;
      }
      if (isPlainVar(node)) {
        const { text } = node.name;
        if (own.has(text)) repeated.add(text);
        own.add(text);
      }
      forEachChild(node, visit);
    };
    forEachChild(scope, visit);
    const parameters = ts.isSourceFile(scope) ? [] : parametersOf(scope);
    // The initializers of parameters do not see the `var`s of the body.
    const isSimple = isSimpleParameterList(parameters);
    for (const { name } of parameters) if (ts.isIdentifier(name)) own.add(name.text);
    // The variables of a script are properties of the global object.
    const isGlobal = ts.isSourceFile(scope) && !ts.isExternalModule(scope);
    scopes.set(scope, { own: isSimple ? own : NO_NAMES, repeated: isGlobal ? NO_NAMES : repeated });
  };
  visitScope(file);
  return scopes;
}

const NO_NAMES: ReadonlySet<string> = new Set();

const isPlainVar = (node: ts.Node): node is VarDeclaration =>
  ts.isVariableDeclaration(node) &&
  ts.isIdentifier(node.name) &&
  ts.isVariableDeclarationList(node.parent) &&
  isVarDeclarationList(node.parent);

/** The uses of the repeated variables of `scope`, without those used in a way that needs the one variable. */
function usesOfRepeated(scope: Scope, scopes: VariablesByScope): ReadonlyMap<string, readonly ts.Identifier[]> {
  const { repeated } = scopes.get(scope)!;
  const uses = new Map([...repeated].map((name): [string, ts.Identifier[]] => [name, []]));
  // The function's entry has stored into it.
  uses.delete("arguments");
  const visit = (node: ts.Node, visible: ReadonlySet<string>, isLater: boolean): void => {
    if (ts.isIdentifier(node) && visible.has(node.text) && namesVariable(node)) {
      if (isLater || !isRenamable(node)) uses.delete(node.text);
      else uses.get(node.text)?.push(node);
    }
    const isInner = node !== scope && opensVarScope(node);
    const inside = isInner ? without(visible, scopes.get(node)!.own) : visible;
    // Inner functions and the initializers of fields run at any time, and the members of an enum have names, too.
    const runsLater = isLater || isInner || ts.isPropertyDeclaration(node) || ts.isEnumDeclaration(node);
    if (inside.size > 0) forEachChild(node, (child) => visit(child, inside, runsLater));
  };
  visit(scope, repeated, false);
  return uses;
}

const without = (names: ReadonlySet<string>, others: ReadonlySet<string>): ReadonlySet<string> =>
  new Set([...names].filter((name) => !others.has(name)));

const namesVariable = (node: ts.Identifier): boolean => isDeclaredLocalName(node) || !isNonReferenceName(node);

/**
 * Another name can take the place of `node`: it is a plain use in an expression, or the name in a `var`. The checker
 * compares the types that a source declares for one variable.
 */
function isRenamable(node: ts.Identifier): boolean {
  const { parent } = node;
  if (namesFunction(node)) return false;
  if (isDeclaredLocalName(node)) return isPlainVar(parent) && !parent.type && !hasModifiers(parent);
  if (ts.isShorthandPropertyAssignment(parent)) return parent.objectAssignmentInitializer === undefined;
  return (
    !ts.isBindingElement(parent) &&
    !ts.isExportSpecifier(parent) &&
    !ts.isImportSpecifier(parent) &&
    !ts.isJsxAttribute(parent) &&
    !ts.isJsxOpeningLikeElement(parent) &&
    !ts.isJsxClosingElement(parent) &&
    !ts.isMetaProperty(parent) &&
    !isTypePosition(node)
  );
}

/** A function or class without a name is stored into `node`, by a declaration, an assignment or a default. */
function namesFunction({ parent }: ts.Identifier): boolean {
  if (ts.isVariableDeclaration(parent))
    return !!parent.initializer && isAnonymousFunctionDefinition(parent.initializer);
  return ts.isBinaryExpression(parent) && isAnonymousFunctionDefinition(parent.right);
}

/** `export` or `declare`. */
const hasModifiers = ({ parent: { parent: statement } }: VarDeclaration): boolean =>
  ts.isVariableStatement(statement) && statement.modifiers !== undefined;

/**
 * The parts of the variable with these `uses`, in order, if each use is in one. A declaration inside a part starts none
 * of its own.
 */
function partsOf(uses: readonly ts.Identifier[]): readonly Part[] | undefined {
  const stores = new Map(uses.filter(isStoringDeclaration).map((name) => [name as ts.Identifier, name.parent]));
  const ends = endsOfParts([...stores.values()]);
  const parts: Part[] = [];
  for (const [name, store] of stores) {
    const [start, end] = [startOfPart(store), ends.get(store)!];
    const last = parts.at(-1);
    if (!last || start >= last.end) parts.push({ start, end, uses: [name] });
    else {
      last.end = Math.max(last.end, end);
      last.uses.push(name);
    }
  }
  let at = 0;
  for (const use of uses) {
    if (stores.has(use)) continue;
    while (parts[at] && parts[at]!.end <= use.pos) at++;
    const part = parts[at];
    if (!part || use.pos < part.start) return undefined;
    part.uses.push(use);
  }
  return parts;
}

/** The name in a declaration that stores a value. */
function isStoringDeclaration(name: ts.Identifier): name is ts.Identifier & { readonly parent: VarDeclaration } {
  const { parent } = name;
  if (!isPlainVar(parent) || parent.name !== name) return false;
  return isForInOrOf(parent.parent.parent) ? parent.initializer === undefined : parent.initializer !== undefined;
}

const isForInOrOf = (node: ts.Node): node is ts.ForInOrOfStatement =>
  ts.isForInStatement(node) || ts.isForOfStatement(node);

/** The object of a `for-in` or `for-of` is evaluated before the first store. */
function startOfPart(declaration: VarDeclaration): number {
  const statement = declaration.parent.parent;
  return isForInOrOf(statement) ? statement.statement.pos : declaration.end;
}

/** Where the part that each of the `stores` starts ends: with the loop, the block or the next declaration in that block. */
function endsOfParts(stores: readonly VarDeclaration[]): ReadonlyMap<VarDeclaration, number> {
  const ends = new Map<VarDeclaration, number>();
  const nextIn = new Map<ts.Node, VarDeclaration>();
  for (const store of [...stores].reverse()) {
    const statement = store.parent.parent;
    const block = ts.isVariableStatement(statement) ? statement.parent : undefined;
    if (!block) ends.set(store, statement.end);
    // The clauses of a `switch` are entered in the middle.
    else if (!ts.isBlock(block) && !ts.isSourceFile(block)) ends.set(store, store.end);
    else {
      ends.set(store, nextIn.get(block)?.end ?? block.end);
      nextIn.set(block, store);
    }
  }
  return ends;
}

/** Makes names that no identifier of `file` has. */
function freshNames(file: ts.SourceFile): (name: string) => string {
  const taken = namesIn(file);
  const counts = new Map<string, number>();
  return (name) => {
    let count = counts.get(name) ?? 1;
    do count++;
    while (taken.has(`${name}$${count}`));
    counts.set(name, count);
    return `${name}$${count}`;
  };
}
