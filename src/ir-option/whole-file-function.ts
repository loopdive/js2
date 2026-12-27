// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9912) A bundler puts a program into one function that runs at once, `(() => { … })();`, so that its names stay out of
 * the global scope. Its variables are then captured by every function of the program, while the compiler knows the most
 * about top-level ones: which constructor, prototype or object they hold, and that they need no closure. As the function
 * runs once, its body does the same at the top level of the file, where its names stay private (`declareOnly`).
 *
 * The text keeps its length and lines, so every place in it stays the same.
 */
import { parseDiagnosticsOf } from "../checker/misread-syntax.js";
import { lexicalNamesOf } from "../ir/analysis/ast-scope.js";
import { canReturn } from "../ir/analysis/object-flow/start-up.js";
import { isBindingSiteName, isNonReferenceName, skipOuterExpressions } from "../shared/binding-writes.js";
import { blankText } from "../shared/blank-text.js";
import { forEachOwnScopeUse, isOfTheCall } from "../shared/body-references-own-this.js";
import { isProvidedGlobalName } from "../shared/contracts/provided-global-name.js";
import { foldedEvalDeclarationNames } from "../shared/eval-declaration-names.js";
import { isImportExpression } from "../shared/import-calls.js";
import { sourceRunsDynamicCode } from "../shared/intrinsic-prototype-writes.js";
import { hasUseStrictPrologue } from "../shared/is-strict-function.js";
import { isResourceDeclarationList } from "../shared/var-declaration-lists.js";
import { ts } from "../ts-api.js";

export interface OpenedFile {
  readonly text: string;
  /** For a Script: the names that it declares outside the function, which alone are global. */
  readonly globalNames?: readonly string[];
}

type CalledFunction = (ts.ArrowFunction | ts.FunctionExpression) & { readonly body: ts.Block };

/** `!function () { … }()` and its like only make the function an expression. `++` would also write. */
const PREFIXES: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ExclamationToken,
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.TildeToken,
]);

function unprefixed(node: ts.Expression): ts.Expression {
  if (ts.isVoidExpression(node)) return node.expression;
  return ts.isPrefixUnaryExpression(node) && PREFIXES.has(node.operator) ? node.operand : node;
}

/** The function that `statement` makes and calls, and that nothing can call again or tell from its body alone. */
function calledFunction(statement: ts.Statement): CalledFunction | undefined {
  if (!ts.isExpressionStatement(statement)) return undefined;
  const call = skipOuterExpressions(unprefixed(statement.expression));
  if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length > 0) return undefined;
  const fn = skipOuterExpressions(call.expression);
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return undefined;
  const isPlain = !fn.name && !fn.asteriskToken && !fn.modifiers?.length && fn.parameters.length === 0;
  return isPlain && ts.isBlock(fn.body) ? (fn as CalledFunction) : undefined;
}

interface Wrapper {
  readonly statement: ts.Statement;
  readonly fn: CalledFunction;
  readonly others: readonly ts.Statement[];
}

/** The only such statement of `file`. */
function wrapperOf(file: ts.SourceFile): Wrapper | undefined {
  const [wrapper, ...more] = file.statements.flatMap((statement) => {
    const fn = calledFunction(statement);
    return fn ? [{ statement, fn, others: file.statements.filter((each) => each !== statement) }] : [];
  });
  return more.length === 0 ? wrapper : undefined;
}

function opened(text: string, { statement, fn: { body }, others }: Wrapper): string {
  const close = body.end - 1;
  const start = statement.getStart();
  // The statement before can lack its semicolon too. A directive of the body must stay the first statement, though.
  const isFirst = others.every((each) => each.pos > start);
  return [
    text.slice(0, start),
    isFirst ? " " : ";",
    blankText(text.slice(start + 1, body.getStart() + 1)),
    text.slice(body.getStart() + 1, close),
    // The last statement of the body can lack its semicolon.
    ";",
    blankText(text.slice(close + 1, statement.end)),
    text.slice(statement.end),
  ].join("");
}

const isAwait = (node: ts.Node): boolean =>
  ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier !== undefined);

const isUsing = (statement: ts.Statement): boolean =>
  ts.isVariableStatement(statement) && isResourceDeclarationList(statement.declarationList);

/** Whether the body of `fn` asks how it was called, returns, disposes of a resource or awaits. */
const needsFunction = ({ body }: CalledFunction): boolean =>
  forEachOwnScopeUse(
    [body],
    (node) => isOfTheCall(node) || isAwait(node),
    () => true,
  ) === true || body.statements.some((statement) => canReturn(statement) || isUsing(statement));

const importsLater = (node: ts.Node): boolean =>
  isImportExpression(node) || ts.forEachChild(node, importsLater) === true;

/**
 * Whether what stands around the function of `file` and its strictness allow it to go. A Script with a function outside
 * has a property of the global object by rules that a file with private names does not have; one that imports has files
 * that would see the names.
 */
function mayGo(file: ts.SourceFile, { fn, others }: Wrapper): boolean {
  if (ts.isExternalModule(file)) return true;
  const isStrict = hasUseStrictPrologue(file.statements);
  // A directive of the function's counts for the file only where nothing precedes it, and then for what follows too.
  if (!isStrict && hasUseStrictPrologue(fn.body.statements) && others.length > 0) return false;
  return !importsLater(file) && others.every((each) => ts.isVariableStatement(each) || ts.isExpressionStatement(each));
}

/** The names that `statements` at the top of `file` declare, one twice where two declarations cannot share it. */
function declaredNames(file: ts.SourceFile, statements: readonly ts.Statement[]) {
  const functions = statements.filter(ts.isFunctionDeclaration);
  const others = statements.filter((statement) => !ts.isFunctionDeclaration(statement));
  const { varNames, blockFunctionNames } = foldedEvalDeclarationNames(file, others);
  const isOther = new Set<ts.Node>(others);
  const declared = [
    ...varNames,
    ...functions.flatMap(({ name }) => (name ? [name.text] : [])),
    ...lexicalNamesOf(file, (declaration) => isOther.has(declaration)),
  ];
  return { names: declared, blockFunctionNames };
}

/** Whether `node` declares or reads a name for which `isOne` holds. */
const names = (node: ts.Node, isOne: (name: string) => boolean): boolean =>
  (ts.isIdentifier(node) && isOne(node.text) && (isBindingSiteName(node) || !isNonReferenceName(node))) ||
  ts.forEachChild(node, (child) => names(child, isOne)) === true;

/**
 * Whether code that runs once in `node` uses the `module` or `exports` of a CommonJS file, which a Script has not. At the
 * top level TypeScript takes a write to them for an export, and the error for the unknown name would be lost.
 */
function usesCommonJs(node: ts.Node, isDeclared: (name: string) => boolean): boolean {
  if (ts.isFunctionLike(node) || (ts.isTypeOfExpression(node) && ts.isIdentifier(node.expression))) return false;
  if (!ts.isIdentifier(node)) return ts.forEachChild(node, (child) => usesCommonJs(child, isDeclared)) === true;
  const isCommonJsName = node.text === "module" || node.text === "exports";
  return isCommonJsName && !isDeclared(node.text) && !isNonReferenceName(node);
}

/**
 * Whether each loop that `node` runs itself is there to call functions: a statement of the loop's body is a call by a
 * name. A loop that computes is faster in a function, where its variables are locals.
 */
function onlyLoopsOverCalls(node: ts.Node): boolean {
  const isCall = (each: ts.Statement): boolean =>
    ts.isExpressionStatement(each) &&
    ts.isCallExpression(each.expression) &&
    ts.isIdentifier(each.expression.expression);
  if (ts.isFunctionLike(node)) return true;
  if (ts.isIterationStatement(node, false)) {
    const { statement } = node;
    if (!(ts.isBlock(statement) ? statement.statements : [statement]).some(isCall)) return false;
  }
  return ts.forEachChild(node, (child) => !onlyLoopsOverCalls(child)) !== true;
}

/** The names that `file`, opened, declares outside of what `statement` was; undefined if one would mean another thing. */
function namesOutside(file: ts.SourceFile, { statement, others }: Wrapper): readonly string[] | undefined {
  const from = statement.getStart();
  const isInside = (each: ts.Node) => each.getStart(file) >= from && each.getStart(file) < statement.end;
  const inner = declaredNames(file, file.statements.filter(isInside));
  const outer = declaredNames(
    file,
    file.statements.filter((each) => !isInside(each)),
  );
  const all = [...inner.names, ...outer.names];
  if (new Set(all).size < all.length || inner.names.some(isProvidedGlobalName)) return undefined;
  // Outside strict code a function in a block is also a variable around it.
  const isStrict = ts.isExternalModule(file) || hasUseStrictPrologue(file.statements);
  if (inner.blockFunctionNames.size > 0 && !isStrict) return undefined;
  const own = new Set(inner.names);
  const isOwn = (name: string) => own.has(name);
  if (others.some((each) => names(each, isOwn))) return undefined;
  return usesCommonJs(file, (name) => all.includes(name)) ? undefined : outer.names;
}

const parse = (text: string): ts.SourceFile | undefined => {
  const file = ts.createSourceFile("file.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return parseDiagnosticsOf(file).length === 0 ? file : undefined;
};

/**
 * The JavaScript `text` with the body of its whole-file function at the top level, if it has one and does the same there.
 * With `isModuleOnly`, a Script stays as it is, since a bridge to the host makes a module of it.
 */
export function openWholeFileFunction(text: string, isModuleOnly: boolean): OpenedFile | undefined {
  // Most files have no such call, and need no parse. `f.caller` tells a function from the top level.
  if (!/\}\s*\)?\s*\(\s*\)/.test(text) || /\bcaller\b/.test(text)) return undefined;
  const given = parse(text);
  if (!given || (isModuleOnly && !ts.isExternalModule(given)) || sourceRunsDynamicCode(given)) return undefined;
  const wrapper = wrapperOf(given);
  if (!wrapper || !onlyLoopsOverCalls(wrapper.fn.body) || needsFunction(wrapper.fn) || !mayGo(given, wrapper))
    return undefined;
  const result = opened(text, wrapper);
  const file = parse(result);
  const globalNames = file && namesOutside(file, wrapper);
  return globalNames && { text: result, ...(!ts.isExternalModule(given) && { globalNames }) };
}
