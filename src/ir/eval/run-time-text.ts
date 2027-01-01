// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10218) The calls of `eval` and `Function` whose texts only run time knows, as calls of the library that gives them to
 * QuickJS (`src/stdlib/run-time-code/`).
 */
import { globalEvalCallee } from "../../eval-call-shape.js";
import { EVAL_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { RUN_IN_FUNCTION, RUN_TEXTS, SCRIPT_SCOPE } from "../../shared/contracts/engine-abi.js";
import {
  hasDynamicScope,
  isNonReferenceName,
  outermostParenthesized,
  ownValueDeclaration,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { EQUALITY_OPERATORS } from "../../shared/ambient-intrinsics.js";
import { referencesTo } from "../../shared/callee-name-index.js";
import { ownThisBinder } from "../../shared/body-references-own-this.js";
import { classHeritage } from "../../shared/class-syntax.js";
import { isModuleSourceFile, isStrictContext } from "../../shared/is-strict-function.js";
import { constantStringValue, constantTexts } from "../../shared/literal-string-value.js";
import type { TextEdit } from "../../shared/written-over-source.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { ts } from "../../ts-api.js";
import {
  bindingScope,
  resolvesBelow,
  resolvesToNonGlobalBinding,
  resolvesToSourceBinding,
} from "../analysis/ast-scope.js";
import { realmConstructorId } from "../program/builtin-prototype-keys.js";
import type { InlineEvalFacts } from "./eval-rewrite.js";
import { isBuiltInFunction } from "./eval-value-calls.js";
import { inPlaceOfName } from "./guarded-eval-call.js";
import { calleeIsUnshadowedGlobal } from "./literal-eval-site.js";
import { isPrivateName, WRITTEN_PLACE, WRITTEN_VALUE } from "./written-names.js";

const FUNCTION_ID = realmConstructorId("Function")!.id;

export interface RunTimeText {
  /** What stands before and after an expression, in a call that runs its value as a text of an `eval` at `site`. */
  readonly around: (site: ts.CallExpression, isDirect: boolean) => readonly [before: string, after: string];
  /** The statement that gives the library the globals of the program's one `script`, for the texts that see only those. */
  readonly scriptScope: (script: ts.SourceFile) => string;
}

export const runTimeText = (checker: ts.TypeChecker): RunTimeText => ({
  around: (site, isDirect) =>
    isDirect ? [`${RUN_IN_FUNCTION}(`, `, ${scopeOf(site, checker)})`] : [`${RUN_TEXTS}("${EVAL_ID}", [`, "])"],
  // Code that reads every key of the global object, and never runs, makes the other globals its properties.
  scriptScope: (script) => {
    const names = scriptGlobalLexicalNames(script).map(({ text }) => text);
    return `void (() => ({ ...globalThis })); ${SCRIPT_SCOPE}(${variablesOf(byStores(names, script, checker))}); `;
  },
});

/** Whether `code` of a rewrite gives a text to the library. */
export const asksForRunTimeText = (code: string): boolean => code.includes(RUN_TEXTS) || code.includes(RUN_IN_FUNCTION);

/** What a direct `eval` at `site` sees around it, as the further arguments of the library's function. */
function scopeOf(site: ts.CallExpression, checker: ts.TypeChecker): string {
  const isInFunction = ts.findAncestor(site, ts.isFunctionLike) !== undefined;
  return [
    thisAt(site),
    String(isInFunction || isModuleSourceFile(site.getSourceFile())),
    String(isStrictContext(site)),
    variablesOf(namesAround(site, checker)),
  ].join(", ");
}

/** The variables as arguments of the library's functions: their names, how many it may store into, and what does both. */
function variablesOf({ writable, constant }: NamesAround): string {
  const names = [...writable, ...constant];
  const cases = (listed: readonly string[], code: (name: string) => string): string =>
    listed.map((name, place) => ` case ${place}: ${code(name)};`).join("");
  return [
    JSON.stringify(names),
    String(writable.length),
    `(${WRITTEN_PLACE}) => { switch (${WRITTEN_PLACE}) {${cases(names, (name) => `return ${name}`)} } }`,
    `(${WRITTEN_PLACE}, ${WRITTEN_VALUE}) => { switch (${WRITTEN_PLACE}) {${cases(writable, (name) => `${name} = ${WRITTEN_VALUE}; break`)} } }`,
  ].join(", ");
}

/** The constructor of a derived class has no `this` before its `super()`, and reading it throws. */
function thisAt(site: ts.Node): string {
  const binder = ownThisBinder(site);
  const isDerived = binder && ts.isConstructorDeclaration(binder) && classHeritage(binder.parent);
  return isDerived ? "(() => { try { return this; } catch {} })()" : "this";
}

interface NamesAround {
  readonly writable: readonly string[];
  readonly constant: readonly string[];
}

/** The program's own variables that code at `site` reaches. Other globals the engine finds on the global object. */
function namesAround(site: ts.CallExpression, checker: ts.TypeChecker): NamesAround {
  const own = checker
    .getSymbolsInScope(site, VARIABLES)
    .filter(({ name, declarations }) => {
      const isOwn = declarations?.some((declaration) => !declaration.getSourceFile().isDeclarationFile);
      return isOwn && ts.isIdentifierStart(name.codePointAt(0)!, ts.ScriptTarget.Latest) && !isPrivateName(name);
    })
    .map(({ name }) => name);
  const { writable, constant } = byStores(own, site, checker);
  return { writable, constant: [...constant, ...(hasArguments(site) ? ["arguments"] : [])] };
}

const VARIABLES = ts.SymbolFlags.Value | ts.SymbolFlags.Alias;

/** `names` of variables that code at `site` reaches, by whether it may store into them. */
function byStores(names: readonly string[], site: ts.Node, checker: ts.TypeChecker): NamesAround {
  // What a module exports has a symbol inside of it that does not say how it is declared.
  const isVariable = (name: string): boolean => {
    const symbol = checker.resolveName(name, site, VARIABLES, false);
    return symbol !== undefined && isWritable(symbol);
  };
  return { writable: names.filter(isVariable), constant: names.filter((name) => !isVariable(name)) };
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
): readonly TextEdit[] {
  if (!runTimeText || !call.arguments?.length || constantTexts(call.arguments)) return [];
  const { pos } = call.arguments;
  const given = ([before, after]: readonly [string, string]): readonly TextEdit[] => [
    { pos: call.getStart(), end: pos, text: inPlaceOfName(call, before) },
    { pos: call.end - 1, end: call.end, text: after },
  ];
  if (isBuiltInFunction(call.expression, isBuiltin)) return given([`${RUN_TEXTS}("${FUNCTION_ID}", [`, "])"]);
  const callee = ts.isCallExpression(call) ? globalEvalCallee(call) : undefined;
  if (!callee || !isBuiltin(callee.evalIdentifier)) return [];
  if (!calleeIsUnshadowedGlobal(call, "eval", callee.evalIdentifier)) return [];
  const [before, after] = runTimeText.around(call as ts.CallExpression, callee.direct);
  return given([`${before}[`, `][0]${after}`]);
}

const COMPARISONS: ReadonlySet<ts.SyntaxKind> = new Set([...EQUALITY_OPERATORS, ts.SyntaxKind.InstanceOfKeyword]);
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

/** The names that `source` reads of the global object. */
export function globalNamesIn(source: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    const name = globalNameOf(node);
    if (name !== undefined) names.add(name);
    if (ts.isRegularExpressionLiteral(node)) names.add("RegExp");
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** `(async () => {}).constructor`, `Object.getPrototypeOf(function* () {}).constructor`. */
function isConstructorOfFunctions(node: ts.Node): boolean {
  if (accessedName(node) !== "constructor") return false;
  const holder = skipOuterExpressions((node as ts.PropertyAccessExpression).expression);
  const made = ts.isCallExpression(holder) && accessedName(holder.expression) === "getPrototypeOf";
  const value = made ? holder.arguments[0] && skipOuterExpressions(holder.arguments[0]) : holder;
  return value !== undefined && (ts.isFunctionExpression(value) || ts.isArrowFunction(value));
}

/** Whether the program does no more with `value` there than ask what it is. */
function isOnlyAsked({ parent }: ts.Node): boolean {
  if (ts.isTypeOfExpression(parent) || ts.isExpressionStatement(parent)) return true;
  return ts.isBinaryExpression(parent) && COMPARISONS.has(parent.operatorToken.kind);
}

/**
 * (#10274) Whether every use of the variable only asks what it is: `value instanceof AsyncFunction`. A variable that other
 * code can see has more uses than these. A namesake counts too unless a scope certainly binds it.
 */
function isVariableOnlyAsked(declaration: ts.VariableDeclaration): boolean {
  const { name } = declaration;
  const file = declaration.getSourceFile();
  if (!ts.isIdentifier(name) || !resolvesToNonGlobalBinding(name) || hasDynamicScope(file)) return false;
  if (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export) return false;
  const scope = bindingScope(name)!;
  const isInScope = (use: ts.Identifier): boolean => ts.findAncestor(use, (node) => node === scope) !== undefined;
  const uses = referencesTo(name.text, file).filter((use) => isInScope(use) && !resolvesBelow(use, scope));
  return uses.every((use) => isOnlyAsked(outermostParenthesized(use)));
}

/** Whether `node` is such a function in a place where the program may go on to call it. */
function isTextRunner(node: ts.Node): boolean {
  const name = globalNameOf(node);
  if (name !== "eval" && name !== "Function" && !isConstructorOfFunctions(node)) return false;
  const value = outermostParenthesized(node as ts.Expression);
  const { parent } = value;
  if (ts.isExpressionWithTypeArguments(parent)) return true;
  if (isOnlyAsked(value)) return false;
  if (ts.isVariableDeclaration(parent))
    return !(ts.isIdentifier(parent.name) && isPrivateName(parent.name.text)) && !isVariableOnlyAsked(parent);
  // The rewrite has seen the calls by name.
  const isCalled = (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === value;
  if (isCalled) return !ts.isIdentifier(node);
  if (name !== "Function") return true;
  // `Function` as a member of a list or a record, or as an argument, mostly names a type.
  const isStored = ts.isBinaryExpression(parent) || ts.isConditionalExpression(parent);
  return isStored || (ts.isCallExpression(parent) && callsArgument(parent));
}

/** Whether what `call` calls is known to call its argument: an arrow function of the rewrite, or a method of `Reflect`. */
function callsArgument({ expression }: ts.CallExpression): boolean {
  const callee = skipOuterExpressions(expression);
  return (
    ts.isArrowFunction(callee) ||
    (ts.isPropertyAccessExpression(callee) && globalNameOf(callee.expression) === "Reflect")
  );
}

function firstNode(source: ts.SourceFile, is: (node: ts.Node) => boolean): ts.Node | undefined {
  const visit = (node: ts.Node): ts.Node | undefined => (is(node) ? node : ts.forEachChild(node, visit));
  return /eval|Function|constructor/.test(source.text) ? visit(source) : undefined;
}

/**
 * Whether `source` holds the realm's `eval` or `Function` as a value, so that a call of any value may be one of a text:
 * `const run = eval`, `globalThis.Function`, `(async () => {}).constructor`.
 */
export const holdsTextRunner = (source: ts.SourceFile): boolean => firstNode(source, isTextRunner) !== undefined;

/** Where `source` may run a text that only run time knows. The rewrite still finds that it knows some of them. */
export const runTimeTextIn = (source: ts.SourceFile): ts.Node | undefined =>
  firstNode(source, (node) => {
    if (isTextRunner(node)) return true;
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return false;
    const name = globalNameOf(skipOuterExpressions(node.expression));
    return (name === "eval" || name === "Function") && !!node.arguments?.length && !constantTexts(node.arguments);
  });
