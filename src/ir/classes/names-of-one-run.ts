// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9658) The names of functions that run once, as in `(function () { var A = …; … })();`. There is one binding of each,
 * as of a name at the top of the file, so it can live in a global too. Then the functions inside close over nothing, and
 * can have bodies for direct calls (`sealed-callables.ts`).
 */
import { nodesOf } from "../../shared/syntax-nodes.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { usesArguments } from "../analysis/object-flow/start-up.js";
import type { SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";

export interface NameOfOneRun {
  readonly name: string;
  /** The body of the function that runs once. */
  readonly body: ts.Block;
  /** All of its declarations: `var`s, and functions that are statements of the body. */
  readonly declarations: readonly (ts.VariableDeclaration | ts.FunctionDeclaration)[];
}

/** Those that a function inside uses. A number keeps its typed cell. */
export function namesOfOneRun(
  known: KnownTypes,
  { typeOfValue }: Pick<SealedLayouts, "typeOfValue">,
): readonly NameOfOneRun[] {
  const functions = [...known.sources].flatMap((source) => nodesOf(source, isRunOnce));
  const isNumber = (declaration: ts.VariableDeclaration | ts.FunctionDeclaration): boolean =>
    api.isVariableDeclaration(declaration) && /^(int32|number)$/.test(typeOfValue(known.declared(declaration)).kind);
  return functions.flatMap((fn) =>
    [...sharedNames(fn, known)].flatMap(([name, declarations]) =>
      declarations.some(isNumber) ? [] : [{ name, body: fn.body, declarations }],
    ),
  );
}

/** Whether there is one binding of each function that is a statement of `node`. */
export const isScopeOfOneRun = (node: ts.Node): boolean =>
  api.isSourceFile(node) || (api.isFunctionExpression(node.parent) && isRunOnce(node.parent));

/** Whether the function is called where it stands, and the code around it runs once. */
function isRunOnce(node: ts.Node): node is ts.FunctionExpression {
  if (!api.isFunctionExpression(node) || node.name || node.asteriskToken || node.modifiers?.length) return false;
  let callee: ts.Node = node;
  while (api.isParenthesizedExpression(callee.parent)) callee = callee.parent;
  const call = callee.parent;
  if (!api.isCallExpression(call) || call.expression !== callee) return false;
  if (usesArguments(node)) return false;
  const around = api.findAncestor(call.parent, (at) => api.isFunctionLike(at) || api.isClassLike(at) || isLoop(at));
  return around === undefined || isRunOnce(around);
}

const isLoop = (node: ts.Node): boolean => api.isIterationStatement(node, false);

type Declared = ts.VariableDeclaration | ts.FunctionDeclaration | ts.ClassDeclaration;
const declares = (node: ts.Node): node is Declared =>
  api.isVariableDeclaration(node) || api.isFunctionDeclaration(node) || api.isClassDeclaration(node);

/** Whether the declaration does no more than to give the function a name with a value. */
function isPlain(node: Declared, body: ts.Block): node is NameOfOneRun["declarations"][number] {
  if (api.isFunctionDeclaration(node))
    return node.parent === body && !!node.body && !node.asteriskToken && !node.modifiers?.length;
  return (
    api.isVariableDeclaration(node) &&
    api.isIdentifier(node.name) &&
    api.isVariableDeclarationList(node.parent) &&
    isVarDeclarationList(node.parent) &&
    !api.isForInStatement(node.parent.parent) &&
    !api.isForOfStatement(node.parent.parent)
  );
}

/** The names that a function inside `fn` uses, and nothing but plain declarations binds in it. */
function sharedNames(fn: ts.FunctionExpression, known: KnownTypes): ReadonlyMap<string, NameOfOneRun["declarations"]> {
  const { body } = fn;
  const byName = new Map<string, NameOfOneRun["declarations"]>();
  const others = new Set<string>();
  const inBody = nodesOf(body, declares, api.isFunctionLike);
  for (const node of [...fn.parameters, ...inBody]) {
    const names = node.name ? nodesOf(node.name, api.isIdentifier).map(({ text }) => text) : [];
    if (!api.isParameter(node) && isPlain(node, body)) byName.set(names[0]!, [...(byName.get(names[0]!) ?? []), node]);
    else names.forEach((name) => others.add(name));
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
