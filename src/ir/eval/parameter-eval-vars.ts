// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The `var`s that a direct eval in a parameter's default declares. They live in an environment around the parameters
 * (§10.2.11 step 20): every closure of the parameters and the body sees them, but only once the eval ran, which it does
 * where the argument is missing. Until then their names mean what they mean around the function.
 *
 * Each gets a binding of its own and one that says whether the eval ran, in front of the parameters from the first
 * default on: `(a, b = D)` becomes `(a, ...{ ran, own, 0: b = D })`. A read of the name outside the text chooses.
 */
import { isDeclaredLocalName, isNonReferenceName, isStoredInto } from "../../shared/binding-writes.js";
import { sourceWritesMemberNamed } from "../../shared/intrinsic-prototype-writes.js";
import type { VarScope } from "../../shared/var-scopes.js";
import { applyEdits, insertion, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { bindsBelow, functionBodyBinds } from "../analysis/ast-scope.js";
import type { EvalRewrite } from "./eval-rewrite.js";
import { mayCallHeldEval } from "./eval-value-calls.js";
import { codeMayName, declaredNames, namesDynamicCode } from "./eval-name-places.js";
import { inPlaceOfName } from "./guarded-eval-call.js";
import type { EvalTextSite } from "./literal-eval-site.js";
import { callerScope } from "./text-at-call.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** What an eval among the parameters of `owner` gives them. */
export interface ParameterVars {
  readonly owner: ts.FunctionLikeDeclaration;
  readonly names: readonly string[];
  /** The reads of the names outside the texts. */
  readonly reads: readonly TextEdit[];
}

const ownName = (name: string): string => `${WRITTEN_NAME_PREFIX}own_${name}`;
const ranName = (name: string): string => `${WRITTEN_NAME_PREFIX}ran_${name}`;

/** What the text's `var`s need where code outside it reads one; undefined where none does, or a use has no such form. */
export function parameterVars(
  call: ts.CallExpression,
  site: EvalTextSite,
  { holders }: EvalRewrite,
): ParameterVars | undefined {
  const owner = callerScope(call);
  const parameter = ts.findAncestor(call, ts.isParameter);
  if (!site.direct || site.script.evalIsStrict || !parameter || parameter.parent !== owner) return undefined;
  const { declared, functions } = declaredNames(site);
  if (functions.size > 0) return undefined;
  const names = [...declared];
  const reads = names.map((name) => readsOutside(owner, call, name, holders));
  const isSeen = reads.some((found) => found?.length !== 0);
  if (!isSeen || !reads.every((found) => found !== undefined) || !listElements(owner, parameter)) return undefined;
  return { owner, names, reads: reads.flat() };
}

/** The text with the names of its `var`s that `vars` has replaced by those of their bindings. */
export function textWithOwnNames({ script: { sourceFile } }: EvalTextSite, { names }: ParameterVars): string {
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      names.includes(node.text) &&
      (isDeclaredLocalName(node) || !isNonReferenceName(node)) &&
      !bindsBelow(node, sourceFile)
    ) {
      const key = ts.isShorthandPropertyAssignment(node.parent) ? `${node.text}: ` : "";
      edits.push({ pos: node.getStart(sourceFile), end: node.end, text: key + ownName(node.text) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return applyEdits(sourceFile.text, edits);
}

/** `run` where its call stood, which says first that the names are declared. */
export const declaringRun = (run: string, { names }: ParameterVars): string =>
  `(${names.map((name) => `${ranName(name)} = true, `).join("")}${run})`;

/** The edits outside the texts. */
export const parameterVarEdits = (all: readonly ParameterVars[]): readonly TextEdit[] => [
  ...all.flatMap(({ reads }) => reads),
  ...[...new Set(all.map(({ owner }) => owner))].flatMap((owner) =>
    listEdits(
      owner,
      all.flatMap((vars) => (vars.owner === owner ? vars.names : [])),
    ),
  ),
];

/** The edits that give the parameters of `owner` the bindings. */
function listEdits(owner: ts.FunctionLikeDeclaration, names: readonly string[]): readonly TextEdit[] {
  const { parameters } = owner;
  const elements = listElements(owner)!;
  const rest = restPattern(parameters.at(-1)!);
  return [
    insertion(
      parameters[firstDefault(owner)]!.getStart(),
      `...{ ${names.flatMap((name) => [ranName(name), ownName(name)]).join(", ")}, `,
    ),
    ...elements.map((element, index) => insertion(element.getStart(), `${index}: `)),
    ...(rest
      ? [
          { pos: rest.parent.getStart(), end: rest.elements[0]!.getStart(), text: "" },
          { pos: rest.elements.end, end: rest.end, text: "" },
        ]
      : []),
    insertion(parameters.end, " }"),
  ];
}

const restPattern = ({ dotDotDotToken, name }: ts.ParameterDeclaration): ts.ArrayBindingPattern | undefined =>
  dotDotDotToken && ts.isArrayBindingPattern(name) ? name : undefined;

/** The parameters before it make the function's `length`. */
const firstDefault = ({ parameters }: ts.FunctionLikeDeclaration): number =>
  parameters.findIndex(({ initializer, dotDotDotToken }) => initializer || dotDotDotToken);

/**
 * What takes the arguments from the first default on, one each: the parameters and the elements of a rest pattern.
 * Undefined where they are no such list, an element could be read from a prototype, or `parameter` stands before them.
 */
function listElements(
  owner: ts.FunctionLikeDeclaration,
  parameter?: ts.ParameterDeclaration,
): readonly (ts.ParameterDeclaration | ts.BindingElement)[] | undefined {
  const first = firstDefault(owner);
  if (ts.isAccessor(owner) || first < 0 || (parameter && owner.parameters.indexOf(parameter) < first)) return undefined;
  const listed = owner.parameters.slice(first);
  if (listed.some(({ type, questionToken, modifiers }) => type || questionToken || modifiers)) return undefined;
  const file = owner.getSourceFile();
  const rest = restPattern(listed.at(-1)!);
  // A pattern in the list takes the array's elements through its iterator.
  if (rest && (rest.elements.length === 0 || file.text.includes("Symbol.iterator"))) return undefined;
  const elements = rest ? [...listed.slice(0, -1), ...rest.elements] : listed;
  const takesOne = (element: ts.ParameterDeclaration | ts.ArrayBindingElement) =>
    !ts.isOmittedExpression(element) && !element.dotDotDotToken;
  if (!elements.every(takesOne) || elements.some((_, index) => sourceWritesMemberNamed(file, String(index))))
    return undefined;
  return elements as (ts.ParameterDeclaration | ts.BindingElement)[];
}

/** Every read of `name` in `owner` that means the eval's `var` once it is there; undefined where a use is no such read. */
function readsOutside(
  owner: VarScope,
  call: ts.Node,
  name: string,
  holders: ReadonlySet<string>,
): readonly TextEdit[] | undefined {
  if (isStoredInto(owner, name)) return undefined;
  const reads: TextEdit[] = [];
  const isBound = (node: ts.Identifier, inBody: boolean): boolean =>
    bindsBelow(node, owner) || (inBody && functionBodyBinds(owner, owner.body!, name));
  const visit = (node: ts.Node, inBody: boolean): boolean => {
    if (node === call) return true;
    if (codeMayName(node, name)) return false;
    if (!ts.isIdentifier(node) || node.text !== name)
      return ts.forEachChild(node, (child) => !visit(child, inBody || node === owner.body)) !== true;
    if (isNonReferenceName(node) || isBound(node, inBody)) return true;
    if (!isRead(node) || standsInOtherCode(node, owner, holders)) return false;
    const chosen = `(${ranName(name)} ? ${ownName(name)} : ${name})`;
    reads.push({ pos: node.getStart(), end: node.end, text: inPlaceOfName(node, chosen) });
    return true;
  };
  return ts.forEachChild(owner, (child) => !visit(child, child === owner.body)) === true ? undefined : reads;
}

/** Whether an expression in place of `name` reads the same: not of `typeof`, which reads a name that nothing binds. */
function isRead(name: ts.Identifier): boolean {
  let { parent } = name;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  if (ts.isBindingElement(parent)) return parent.initializer === name;
  return !(
    ts.isTypeOfExpression(parent) ||
    ts.isDeleteExpression(parent) ||
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isTypeNode(parent)
  );
}

/** Whether a `with` may give `name` its value, or it stands in a call that the rewrite of its text may replace. */
const standsInOtherCode = (name: ts.Node, owner: ts.Node, holders: ReadonlySet<string>): boolean =>
  ts.findAncestor(name, (node) => {
    if (node === owner) return "quit";
    if (ts.isNewExpression(node)) return namesDynamicCode(node.expression);
    if (ts.isCallExpression(node)) return namesDynamicCode(node.expression) || mayCallHeldEval(node, holders);
    return ts.isWithStatement(node);
  }) !== undefined;
