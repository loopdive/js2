// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9658) The names of functions that run once, as in `(function () { var A = …; … })();`. There is one binding of each,
 * as of a name at the top of the file, so it can live in a global too. Then the functions inside close over nothing, and
 * can have bodies for direct calls (`sealed-callables.ts`).
 *
 * (#10754) So it is with the name that a class expression has for its own code, as in `var A = class B { … };`.
 *
 * (#10808) A `let`, a `const` or a class of the body is one of them where no code can use it before its declaration has
 * run: nothing tests it then.
 */
import { classDefinitionParts, hasDecorators, isTopLevelClass } from "../../shared/class-syntax.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { isLetOrConstDeclarationList, isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { type BindingLeaf, patternLeaves } from "../bindings/binding-pattern-plan.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isInside } from "../analysis/loop-shape.js";
import { callInPlace, isOnlyCalledInPlace } from "../analysis/object-flow/start-up.js";
import { holdsNumber, type SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";

export interface NameOfOneRun {
  readonly name: string;
  /** The body of the function that runs once, or the class expression. */
  readonly scope: ts.Block | ts.ClassExpression;
  /** All of its declarations: `var`s, and other declarations that are statements of the body, or the class. */
  readonly declarations: readonly (SharedDeclaration | ts.ClassExpression)[];
  /** (#10771) Whether every read of it finds a number. */
  readonly holdsNumber: boolean;
}

/** Those that a function inside uses. */
export function namesOfOneRun(known: KnownTypes, layouts: Pick<SealedLayouts, "typeOfValue">): readonly NameOfOneRun[] {
  const sources = [...known.sources];
  return [
    ...sources
      .flatMap((source) => nodesOf(source, (node) => isFunctionOfOneRun(node, known)))
      .flatMap((fn) => namesIn(fn, known, layouts)),
    ...sources.flatMap((source) => nodesOf(source, api.isClassExpression)).flatMap((node) => ownName(node, known)),
  ];
}

function namesIn(
  fn: FunctionOfOneRun,
  known: KnownTypes,
  { typeOfValue }: Pick<SealedLayouts, "typeOfValue">,
): readonly NameOfOneRun[] {
  const isNumber = (declaration: SharedDeclaration): boolean => {
    if (api.isFunctionDeclaration(declaration) || api.isClassDeclaration(declaration)) return false;
    const type = typeOfValue(known.declared(declaration));
    return holdsNumber(type) && type.nullable === "never";
  };
  return [...sharedNames(fn, known)].map(([name, declarations]) => ({
    name,
    scope: fn.body,
    declarations,
    holdsNumber: declarations.every(isNumber),
  }));
}

/** The name of the class expression where its code uses it, but not before the class is there. */
function ownName(node: ts.ClassExpression, known: KnownTypes): readonly NameOfOneRun[] {
  const { name } = node;
  if (!name || hasDecorators(node) || !isInOneRun(node, known)) return [];
  const uses = nodesOf(node, (each) => api.isIdentifier(each) && each !== name && known.declarationOf(each) === node);
  const isEarly = (use: ts.Node): boolean => classDefinitionParts(node).some((part) => isInside(use, part));
  return uses.length > 0 && !uses.some(isEarly)
    ? [{ name: name.text, scope: node, declarations: [node], holdsNumber: false }]
    : [];
}

/** Whether there is one binding of each function that is a statement of `node`. */
export const isScopeOfOneRun = (node: ts.Node, known: KnownTypes): boolean =>
  api.isSourceFile(node) || isFunctionOfOneRun(node.parent, known);

/** (#10754) Whether there is one class of the text. */
export const isClassOfOneRun = (node: ts.Node, known: KnownTypes): boolean =>
  isTopLevelClass(node) || (api.isClassLike(node) && isInOneRun(node, known));

type FunctionOfOneRun = (ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration) & { readonly body: ts.Block };

/** (#10771) `isCodeRunOnce`: also the code of a module that a bundler puts into a function. */
function isFunctionOfOneRun(node: ts.Node, known: KnownTypes): node is FunctionOfOneRun {
  if (isOnlyCalledInPlace(node)) return isInOneRun(callInPlace(node)!, known);
  return isFunctionValue(node) && !!node.body && api.isBlock(node.body) && known.flow.isCodeRunOnce(node);
}

const isFunctionValue = (node: ts.Node): node is ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration =>
  api.isFunctionExpression(node) ||
  api.isArrowFunction(node) ||
  (api.isMethodDeclaration(node) && api.isObjectLiteralExpression(node.parent));

/** Whether the code at `node` runs once at most: in no loop, and in no function or class but such functions. */
function isInOneRun(node: ts.Node, known: KnownTypes): boolean {
  const around = api.findAncestor(
    node.parent,
    (at) => api.isFunctionLike(at) || api.isClassLike(at) || api.isIterationStatement(at, false),
  );
  return around === undefined || isFunctionOfOneRun(around, known);
}

/** (#10771) Also a name of a pattern, as in `var { A } = load();`. */
type SharedDeclaration = BindingLeaf | Named<Declared>;
type Named<T> = T & { readonly name: ts.Identifier };
const isNamed = <T extends ts.NamedDeclaration>(node: T): node is Named<T> =>
  !!node.name && api.isIdentifier(node.name);

type Declared = ts.VariableDeclaration | ts.FunctionDeclaration | ts.ClassDeclaration;
const declares = (node: ts.Node): node is Declared =>
  api.isVariableDeclaration(node) || api.isFunctionDeclaration(node) || api.isClassDeclaration(node);

/** What binds a name in the declaration, if that does no more than to give each of its names a value. */
function plainBindings(node: Declared, body: ts.Block, known: KnownTypes): readonly SharedDeclaration[] {
  if (api.isFunctionDeclaration(node)) {
    const isPlain = node.parent === body && node.body && !node.asteriskToken && !node.modifiers?.length;
    return isPlain && isNamed(node) ? [node] : [];
  }
  if (api.isClassDeclaration(node)) return node.parent === body && isNamed(node) && known.runsFirst(node) ? [node] : [];
  const list = node.parent;
  if (!api.isVariableDeclarationList(list) || api.isForInStatement(list.parent) || api.isForOfStatement(list.parent))
    return [];
  const names = isNamed(node) ? [node] : [...patternLeaves(node.name as ts.BindingPattern)];
  if (isVarDeclarationList(list)) return names;
  const isOfBody = list.parent.parent === body && api.isVariableStatement(list.parent);
  return isOfBody && isLetOrConstDeclarationList(list) && names.every(known.runsFirst) ? names : [];
}

/** The names that a function inside `fn` uses, and nothing but plain declarations binds in it. */
function sharedNames(fn: FunctionOfOneRun, known: KnownTypes): ReadonlyMap<string, readonly SharedDeclaration[]> {
  const { body } = fn;
  const byName = new Map<string, readonly SharedDeclaration[]>();
  const others = new Set<string>();
  const inBody = nodesOf(body, declares, api.isFunctionLike);
  for (const node of [...fn.parameters, ...inBody]) {
    const plain = api.isParameter(node) ? [] : plainBindings(node, body, known);
    for (const each of plain) byName.set(each.name.text, [...(byName.get(each.name.text) ?? []), each]);
    if (plain.length === 0 && node.name) nodesOf(node.name, api.isIdentifier).forEach(({ text }) => others.add(text));
  }
  const used = new Set(
    nodesOf(body, api.isIdentifier)
      .filter((name) => api.findAncestor(name, api.isFunctionLike) !== fn)
      .flatMap((name) => known.declarationOf(name) ?? []),
  );
  return new Map(
    [...byName].filter(([name, declarations]) => !others.has(name) && declarations.some((each) => used.has(each))),
  );
}
