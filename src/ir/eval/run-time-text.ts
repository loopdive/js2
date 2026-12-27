// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10218) The calls of `eval` and `Function` whose texts only run time knows, as calls of the library that gives them to
 * QuickJS (`src/stdlib/run-time-code/`).
 */
import { globalEvalCallee } from "../../eval-call-shape.js";
import { EVAL_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { RUN_IN_FUNCTION, RUN_TEXTS } from "../../shared/contracts/engine-abi.js";
import {
  isNonReferenceName,
  outermostParenthesized,
  ownValueDeclaration,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { ownThisBinder } from "../../shared/body-references-own-this.js";
import { isModuleSourceFile, isStrictContext } from "../../shared/is-strict-function.js";
import { constantStringValue, constantTexts } from "../../shared/literal-string-value.js";
import type { TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { resolvesToSourceBinding } from "../analysis/ast-scope.js";
import { realmConstructorId } from "../program/builtin-prototype-keys.js";
import type { InlineEvalFacts } from "./eval-rewrite.js";
import { isBuiltInFunction } from "./eval-value-calls.js";
import { inPlaceOfName } from "./guarded-eval-call.js";
import { calleeIsUnshadowedGlobal } from "./literal-eval-site.js";
import { isPrivateName } from "./written-names.js";

const FUNCTION_ID = realmConstructorId("Function")!.id;

/** What stands before and after an expression, in a call that runs its value as a text of an `eval` at `site`. */
export type RunTimeText = (site: ts.CallExpression, isDirect: boolean) => readonly [before: string, after: string];

export const runTimeText =
  (checker: ts.TypeChecker): RunTimeText =>
  (site, isDirect) =>
    isDirect ? [`${RUN_IN_FUNCTION}(`, `, ${scopeOf(site, checker)})`] : [`${RUN_TEXTS}("${EVAL_ID}", [`, "])"];

/** What a direct `eval` at `site` sees around it, as the further arguments of the library's function. */
function scopeOf(site: ts.CallExpression, checker: ts.TypeChecker): string {
  const { writable, constant } = namesAround(site, checker);
  const names = [...writable, ...constant];
  const cases = (listed: readonly string[], code: (name: string) => string): string =>
    listed.map((name, place) => ` case ${place}: ${code(name)};`).join("");
  const isInFunction = ts.findAncestor(site, ts.isFunctionLike) !== undefined;
  return [
    "this",
    String(isInFunction || isModuleSourceFile(site.getSourceFile())),
    String(isStrictContext(site)),
    JSON.stringify(names),
    String(writable.length),
    `(place) => { switch (place) {${cases(names, (name) => `return ${name}`)} } }`,
    `(place, value) => { switch (place) {${cases(writable, (name) => `${name} = value; break`)} } }`,
  ].join(", ");
}

/** The program's own variables that code at `site` reaches. Other globals the engine finds on the global object. */
function namesAround(site: ts.CallExpression, checker: ts.TypeChecker) {
  const own = checker
    .getSymbolsInScope(site, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
    .filter(({ name, declarations }) => {
      const isOwn = declarations?.some((declaration) => !declaration.getSourceFile().isDeclarationFile);
      return isOwn && ts.isIdentifierStart(name.codePointAt(0)!, ts.ScriptTarget.Latest) && !isPrivateName(name);
    });
  const nameOf = ({ name }: ts.Symbol): string => name;
  return {
    writable: own.filter(isWritable).map(nameOf),
    constant: [
      ...own.filter((symbol) => !isWritable(symbol)).map(nameOf),
      ...(hasArguments(site) ? ["arguments"] : []),
    ],
  };
}

function isWritable(symbol: ts.Symbol): boolean {
  const declaration = ownValueDeclaration(symbol);
  if (!declaration || symbol.flags & ts.SymbolFlags.Alias || ts.isFunctionExpression(declaration)) return false;
  return (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Constant) === 0;
}

function hasArguments(site: ts.Node): boolean {
  const binder = ownThisBinder(site);
  return binder !== undefined && ts.isFunctionLike(binder);
}

/**
 * The edits that give the texts of `call` to the library, whatever its arguments are, which stay. None for a call of
 * another function, or where the text is known: a later stage has it.
 */
export function runTimeTextEdits(
  call: ts.CallExpression | ts.NewExpression,
  { isBuiltin, runTimeText }: InlineEvalFacts,
): readonly TextEdit[] | undefined {
  if (!runTimeText || !call.arguments?.length || constantTexts(call.arguments)) return undefined;
  const { pos } = call.arguments;
  const given = ([before, after]: readonly [string, string]): readonly TextEdit[] => [
    { pos: call.getStart(), end: pos, text: inPlaceOfName(call, before) },
    { pos: call.end - 1, end: call.end, text: after },
  ];
  if (isBuiltInFunction(call.expression, isBuiltin)) return given([`${RUN_TEXTS}("${FUNCTION_ID}", [`, "])"]);
  const callee = ts.isCallExpression(call) ? globalEvalCallee(call) : undefined;
  if (!callee || !isBuiltin(callee.evalIdentifier)) return undefined;
  if (!calleeIsUnshadowedGlobal(call, "eval", callee.evalIdentifier)) return undefined;
  const [before, after] = runTimeText(call as ts.CallExpression, callee.direct);
  return given([`${before}[`, `][0]${after}`]);
}

const COMPARISONS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.InstanceOfKeyword,
]);
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["globalThis", "window", "self", "global"]);

/** The name that `node` reads of the global object, as a global or as its property. */
function globalNameOf(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node)) return isNonReferenceName(node) || resolvesToSourceBinding(node) ? undefined : node.text;
  const name = accessedName(node);
  return name !== undefined && GLOBAL_OBJECTS.has(globalNameOf((node as ts.PropertyAccessExpression).expression) ?? "")
    ? name
    : undefined;
}

function accessedName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isElementAccessExpression(node) ? constantStringValue(node.argumentExpression) : undefined;
}

/** `(async () => {}).constructor`, `Object.getPrototypeOf(function* () {}).constructor`. */
function isConstructorOfFunctions(node: ts.Node): boolean {
  if (accessedName(node) !== "constructor") return false;
  const holder = skipOuterExpressions((node as ts.PropertyAccessExpression).expression);
  const made = ts.isCallExpression(holder) && accessedName(holder.expression) === "getPrototypeOf";
  const value = made ? holder.arguments[0] && skipOuterExpressions(holder.arguments[0]) : holder;
  return value !== undefined && (ts.isFunctionExpression(value) || ts.isArrowFunction(value));
}

/** Whether `node` is such a function in a place where the program may go on to call it. */
function isTextRunner(node: ts.Node): boolean {
  const name = globalNameOf(node);
  if (name !== "eval" && name !== "Function" && !isConstructorOfFunctions(node)) return false;
  const value = outermostParenthesized(node as ts.Expression);
  const { parent } = value;
  if (ts.isTypeOfExpression(parent) || (ts.isBinaryExpression(parent) && COMPARISONS.has(parent.operatorToken.kind)))
    return false;
  if (ts.isVariableDeclaration(parent)) return !(ts.isIdentifier(parent.name) && isPrivateName(parent.name.text));
  // The rewrite has seen the calls by name.
  const isCalled = (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === value;
  if (isCalled) return !ts.isIdentifier(node);
  if (name !== "Function") return true;
  // `Function` as a member of a list or a record, or as an argument, mostly names a type.
  const isStored = ts.isBinaryExpression(parent) || ts.isConditionalExpression(parent);
  return isStored || (ts.isCallExpression(parent) && ts.isArrowFunction(skipOuterExpressions(parent.expression)));
}

/**
 * Whether `source` holds the realm's `eval` or `Function` as a value, so that a call of any value may be one of a text:
 * `const run = eval`, `globalThis.Function`, `(async () => {}).constructor`.
 */
export function holdsTextRunner(source: ts.SourceFile): boolean {
  const visit = (node: ts.Node): boolean => isTextRunner(node) || ts.forEachChild(node, visit) === true;
  return /eval|Function|constructor/.test(source.text) && visit(source);
}
