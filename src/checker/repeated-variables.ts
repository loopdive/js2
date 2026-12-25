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
  const repeating = [...scopes].filter(([, { repeated }]) => repeated.size > 0);
  if (repeating.length === 0 || hasDynamicScope(file)) return;
  const names = new Map<number, string>();
  const freshName = freshNames(file);
  for (const [scope] of repeating) {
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
  /** The names it declares with `var`, and those it declares so more than once. */
  readonly declared: ReadonlySet<string>;
  readonly repeated: ReadonlySet<string>;
}

type VariablesByScope = ReadonlyMap<Scope, ScopeVariables>;

/** The scopes that hold a `var`. Only the nodes around one are visited: it runs for every file. */
function variablesByScope(file: ts.SourceFile): VariablesByScope {
  const scopes = new Map<Scope, ScopeVariables>();
  const holdsVar = wordFinder(file.text, /\bvar\b/g);
  const visitScope = (scope: Scope): void => {
    const declared = new Set<string>();
    const repeated = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (!holdsVar(node)) return;
      if (opensVarScope(node)) {
        visitScope(node);
        return;
      }
      // The word stands in front of the declarations, not in them.
      const declarations = ts.isVariableDeclarationList(node) ? node.declarations.filter(isPlainVar) : [];
      for (const { name } of declarations) (declared.has(name.text) ? repeated : declared).add(name.text);
      forEachChild(node, visit);
    };
    forEachChild(scope, visit);
    // The variables of a script are properties of the global object.
    const isGlobal = ts.isSourceFile(scope) && !ts.isExternalModule(scope);
    scopes.set(scope, { declared, repeated: isGlobal ? NO_NAMES : repeated });
  };
  visitScope(file);
  return scopes;
}

/** Tells whether the text of a node holds a match of `word`, in a comment perhaps. */
function wordFinder(text: string, word: RegExp): (range: ts.TextRange) => boolean {
  const places = Array.from(text.matchAll(word), ({ index }) => index);
  return ({ pos, end }) => {
    let [low, high] = [0, places.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (places[middle]! < pos) low = middle + 1;
      else high = middle;
    }
    return low < places.length && places[low]! < end;
  };
}

const NO_NAMES: ReadonlySet<string> = new Set();

/** The names that mean variables of the inner `scope` everywhere in it. */
function ownNames(scope: VarScope, scopes: VariablesByScope): ReadonlySet<string> {
  const parameters = parametersOf(scope);
  // The initializers of parameters do not see the `var`s of the body.
  if (!isSimpleParameterList(parameters)) return NO_NAMES;
  const names = parameters.flatMap(({ name }) => (ts.isIdentifier(name) ? [name.text] : []));
  return new Set([...names, ...(scopes.get(scope)?.declared ?? [])]);
}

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
    const inside = isInner ? without(visible, ownNames(node, scopes)) : visible;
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
