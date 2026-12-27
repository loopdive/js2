// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9912) A bundler puts a program into one function that runs at once, `(() => { … })();`, so that its names stay out of
 * the global scope. Its variables are then captured by every function of the program, while the compiler knows the most
 * about top-level ones: which constructor, prototype or object they hold, and that they need no closure. As the function
 * runs once, its body does the same at the top level of the file, where its names stay private (`declareOnly`).
 *
 * The text keeps its length and lines, so every place in it stays the same.
 */
import { foldedEvalDeclarationNames } from "../shared/eval-declaration-names.js";
import { forEachOwnScopeUse, isOfTheCall } from "../shared/body-references-own-this.js";
import { isProvidedGlobalName } from "../shared/contracts/provided-global-name.js";
import { sourceRunsDynamicCode } from "../shared/intrinsic-prototype-writes.js";
import { hasUseStrictPrologue } from "../shared/is-strict-function.js";
import { isBindingSiteName, isNonReferenceName, skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import { lexicalNamesOf } from "../ir/analysis/ast-scope.js";

export interface OpenedFile {
  readonly text: string;
  /** For a Script: the names that it declares outside the function, which alone are global. */
  readonly globalNames?: readonly string[];
}

type CalledFunction = (ts.ArrowFunction | ts.FunctionExpression) & { readonly body: ts.Block };

const unprefixed = (node: ts.PrefixUnaryExpression | ts.VoidExpression): ts.Expression =>
  ts.isVoidExpression(node) ? node.expression : node.operand;

/** The function that `statement` makes and calls, and that nothing can call again or tell from its body alone. */
function calledFunction(statement: ts.Statement): CalledFunction | undefined {
  if (!ts.isExpressionStatement(statement)) return undefined;
  const { expression } = statement;
  // `!function () { … }()` and `void function () { … }()` only make the function an expression.
  const isPrefixed = ts.isPrefixUnaryExpression(expression) || ts.isVoidExpression(expression);
  const call = skipOuterExpressions(isPrefixed ? unprefixed(expression) : expression);
  if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length > 0) return undefined;
  const fn = skipOuterExpressions(call.expression);
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return undefined;
  const isPlain = !fn.name && !fn.asteriskToken && !fn.modifiers?.length && fn.parameters.length === 0;
  return isPlain && ts.isBlock(fn.body) ? (fn as CalledFunction) : undefined;
}

/** `text` from `start` to `end` as spaces, with its line breaks. */
const blank = (text: string, start: number, end: number): string =>
  text.slice(start, end).replace(/[^\n\r\u2028\u2029]/g, " ");

function opened(text: string, statement: ts.Statement, { body }: CalledFunction): string {
  const close = body.end - 1;
  const start = statement.getStart();
  // The statement before can lack its semicolon too. A directive of the body must stay the first statement, though.
  const isFirst = (statement.parent as ts.SourceFile).statements[0] === statement;
  return [
    text.slice(0, start),
    isFirst ? " " : ";",
    blank(text, start + 1, body.getStart() + 1),
    text.slice(body.getStart() + 1, close),
    // The last statement of the body can lack its semicolon.
    ";",
    blank(text, close + 1, statement.end),
    text.slice(statement.end),
  ].join("");
}

const returns = (node: ts.Node): boolean =>
  ts.isReturnStatement(node) ||
  (!ts.isFunctionLike(node) && !ts.isClassStaticBlockDeclaration(node) && ts.forEachChild(node, returns) === true);

/** Whether the body of `fn` asks how it was called or returns, which the code of a file cannot. */
const needsCall = ({ body }: CalledFunction): boolean =>
  forEachOwnScopeUse([body], isOfTheCall, () => true) === true || returns(body);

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

const hasParseError = (file: ts.SourceFile): boolean =>
  ((file as { readonly parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length ?? 0) > 0;

const parse = (text: string): ts.SourceFile =>
  ts.createSourceFile("file.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

/**
 * The JavaScript `text` with the body of its whole-file function at the top level, if it has one and does the same there.
 * With `isModuleOnly`, a Script stays as it is, since a bridge to the host makes a module of it.
 */
export function openWholeFileFunction(text: string, isModuleOnly: boolean): OpenedFile | undefined {
  // Most files have no such call, and need no parse.
  if (!/\}\s*\)?\s*\(\s*\)/.test(text)) return undefined;
  const given = parse(text);
  const isModule = ts.isExternalModule(given);
  if (hasParseError(given) || (isModuleOnly && !isModule) || sourceRunsDynamicCode(given)) return undefined;
  const [wrapper, ...more] = given.statements.flatMap((statement) => {
    const fn = calledFunction(statement);
    return fn ? [{ statement, fn }] : [];
  });
  if (!wrapper || more.length > 0) return undefined;
  const { statement, fn } = wrapper;
  const others = given.statements.filter((each) => each !== statement);
  const isStrict = isModule || hasUseStrictPrologue(given.statements);
  // A directive of the function's counts for the file only where nothing precedes it, and then for what follows too.
  if (!isStrict && hasUseStrictPrologue(fn.body.statements) && others.length > 0) return undefined;
  if (needsCall(fn)) return undefined;
  // A function outside is a property of the global object, by rules that a file with private names does not have.
  const mayStayOutside = (each: ts.Statement) => ts.isVariableStatement(each) || ts.isExpressionStatement(each);
  if (!isModule && !others.every(mayStayOutside)) return undefined;

  const result = opened(text, statement, fn);
  const file = parse(result);
  if (hasParseError(file)) return undefined;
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
  if (inner.blockFunctionNames.size > 0 && !isStrict) return undefined;
  const own = new Set(inner.names);
  if (others.some((each) => names(each, (name) => own.has(name)))) return undefined;
  return { text: result, ...(isModule ? {} : { globalNames: outer.names }) };
}
