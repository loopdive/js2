// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9733) `f.caller` and `f.arguments` of a running function, which the specification leaves to the engine (§17.1), as
 * code of a script that reads one of a function: each of its functions then starts with a `using` declaration that
 * stands for its call until it ends, and the reads look for the last call of `f`. Any other script pays nothing, and
 * there a sloppy function's `caller` is `undefined` (#9217).
 *
 * Only a sloppy `function` with a simple parameter list, whose `arguments` has a `callee`, answers; `null` stands for any
 * other caller, as §17.1 and the proposal "legacy function reflection" have it for strict code. The call of a generator, an async or an arrow function and one that a built-in makes stand for
 * nothing, so the answer is the function around them.
 */
import { isDeleteOperand, isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { isSimpleParameterList, isStrictFunction } from "../../shared/is-strict-function.js";
import { objectLiteralDataPropertyName } from "../../shared/property-key-fold.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { isStringStatement } from "../../shared/use-strict-directive.js";
import { applyEdits, insertion, ownTextMark, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { bindingOf, collectFunctionOwnLocals } from "../analysis/ast-scope.js";
import { suspends } from "../analysis/loop-counter.js";
import { WRITTEN_NAME_PREFIX } from "../eval/written-names.js";

const LAST = `${WRITTEN_NAME_PREFIX}last_call`;
const ENTER = `${WRITTEN_NAME_PREFIX}enter_call`;
const LEAVE = `${WRITTEN_NAME_PREFIX}leave_call`;
const CALL_OF = `${WRITTEN_NAME_PREFIX}call_of`;
const IS_SLOPPY = `${WRITTEN_NAME_PREFIX}is_sloppy`;
const READERS = { caller: `${WRITTEN_NAME_PREFIX}caller_of`, arguments: `${WRITTEN_NAME_PREFIX}arguments_of` } as const;
const CALLER_METHOD = `${WRITTEN_NAME_PREFIX}caller_method_of`;

/**
 * What the script starts with, on one line. Each call knows the one it was made in. A sloppy function is one whose own
 * `caller` is `undefined` (#9217); any other value answers a read itself.
 */
const CALLS = `
  let ${LAST} = null;
  function ${ENTER}(callee, list) {
    return ${LAST} = { outer: ${LAST}, callee, list, [Symbol.dispose]: ${LEAVE} };
  }
  function ${LEAVE}() { ${LAST} = ${LAST}.outer; }
  function ${CALL_OF}(f) {
    let call = ${LAST};
    while (call !== null && call.callee !== f) call = call.outer;
    return call;
  }
  function ${IS_SLOPPY}(f) {
    if (typeof f !== "function") return false;
    const own = Object.getOwnPropertyDescriptor(f, "caller");
    return own !== undefined && own.get === undefined && own.value === undefined;
  }
  function ${READERS.caller}(f) {
    if (!${IS_SLOPPY}(f)) return f.caller;
    const call = ${CALL_OF}(f);
    return call === null || call.outer === null ? null : call.outer.callee;
  }
  function ${READERS.arguments}(f) {
    if (!${IS_SLOPPY}(f)) return f.arguments;
    const call = ${CALL_OF}(f);
    return call === null ? null : call.list;
  }
  function ${CALLER_METHOD}(f) {
    const caller = ${READERS.caller}(f);
    return (...list) => Reflect.apply(caller, f, list);
  }
`.replace(/\s+/g, " ");

type Member = ts.PropertyAccessExpression | ts.ElementAccessExpression;

/** What declares the value that a name, or the name of a member, stands for. */
type DeclarationOf = (name: ts.Identifier) => ts.Node | undefined;

/**
 * `text`, the declaration of a function that is a script of its own, where its functions know their callers: the program
 * around it has none of its calls. A function in it answers the text it had.
 */
export function withCallerFrames(text: string): string {
  const file = ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const { body } = file.statements[0] as Called;
  // Which reads count is a guess: the readers ask for the value.
  const functions = new Map(nodesOf(body, ts.isFunctionDeclaration).map((fn) => [fn.name?.text, fn]));
  const frames = callerFrameEdits(file, (name) => bindingOf(name) ?? functions.get(name.text), body);
  if (frames.length === 0) return text;
  return applyEdits(text, [...frames, ...nodesOf(body, ts.isFunctionLike).flatMap((fn) => ownTextMark(fn) ?? [])]);
}

/** The edits that give the functions of a script their callers and arguments; `holder` has its statements. */
export function callerFrameEdits(
  file: ts.SourceFile,
  declarationOf: DeclarationOf,
  holder: ts.SourceFile | ts.Block = file,
): readonly TextEdit[] {
  if (!/\bcaller\b|\barguments\b/.test(file.text)) return [];
  const reads = nodesOf(file, isLegacyRead);
  const start = startOf(holder.statements);
  if (start === undefined || !reads.some(({ expression }) => isFunctionBySight(expression, declarationOf))) return [];
  return [insertion(start, CALLS), ...nodesOf(file, hasCall).flatMap(callEdits), ...reads.flatMap(readEdits)];
}

/** Whether `value` is spelled as a function: `f`, `object.method`, `arguments.callee`, `Function.prototype`. */
function isFunctionBySight(value: ts.Expression, declarationOf: DeclarationOf): boolean {
  const node = skipOuterExpressions(value);
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return true;
  const isMember = ts.isPropertyAccessExpression(node);
  if (isMember && ts.isIdentifier(node.expression)) {
    const member = `${node.expression.text}.${node.name.text}`;
    if (member === "arguments.callee" || member === "Function.prototype") return true;
    if (holdsFunction(declarationOf(node.expression), node.name.text)) return true;
  }
  if (!isMember && !ts.isIdentifier(node)) return false;
  const name = isMember ? node.name : node;
  const declared = ts.isIdentifier(name) ? declarationOf(name) : undefined;
  if (!declared) return false;
  const holds =
    ts.isVariableDeclaration(declared) || ts.isPropertyAssignment(declared) ? declared.initializer : declared;
  return holds !== undefined && (ts.isFunctionLike(holds) || ts.isClassLike(holds));
}

/** A mutable binding can hide an object literal's property declaration from the checker. */
function holdsFunction(owner: ts.Node | undefined, key: string): boolean {
  if (!owner || !ts.isVariableDeclaration(owner) || !owner.initializer) return false;
  const object = skipOuterExpressions(owner.initializer);
  return (
    ts.isObjectLiteralExpression(object) &&
    object.properties.some(
      (property) =>
        ts.isPropertyAssignment(property) &&
        objectLiteralDataPropertyName(property.name) === key &&
        ts.isFunctionExpression(skipOuterExpressions(property.initializer)),
    )
  );
}

const legacyKeyOf = (node: Member): string | undefined => {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
};

/** A plain read of a `caller` or `arguments` member, or a call of a `caller`. */
const isLegacyRead = (node: ts.Node): node is Member =>
  (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
  /^(?:caller|arguments)$/.test(legacyKeyOf(node) ?? "") &&
  node.expression.kind !== ts.SyntaxKind.SuperKeyword &&
  !ts.isOptionalChain(node) &&
  !isStoreTarget(node) &&
  !isDeleteOperand(node) &&
  !(
    (isCallee(node) && (node.parent.questionDotToken || legacyKeyOf(node) !== "caller")) ||
    ts.isTaggedTemplateExpression(node.parent)
  );

const isCallee = (node: Member): node is Member & { readonly parent: ts.CallExpression } =>
  ts.isCallExpression(node.parent) && node.parent.expression === node;

function readEdits(read: Member): readonly TextEdit[] {
  // `f.caller(1)` has `f` as its receiver, and `new f.caller(1)` constructs what the read answers.
  const reader = isCallee(read) ? CALLER_METHOD : READERS[legacyKeyOf(read) as keyof typeof READERS];
  const [open, close] = isInConstructor(read) ? ["(", ")"] : ["", ""];
  return [
    insertion(read.getStart(), `${open}${reader}(`),
    { pos: read.expression.end, end: read.end, text: `)${close}` },
  ];
}

/** Whether `node` starts what a `new` constructs, whose arguments the next parentheses would be. */
function isInConstructor(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isNewExpression(parent)) return parent.expression === node;
  const isObject = ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent);
  return isObject && parent.expression === node && isInConstructor(parent);
}

type Called = ts.FunctionLikeDeclaration & { readonly body: ts.Block };

/** A function whose body runs from its call to its end. */
const hasCall = (node: ts.Node): node is Called =>
  ts.isFunctionLike(node) &&
  !ts.isArrowFunction(node) &&
  (node as ts.FunctionLikeDeclaration).body !== undefined &&
  !suspends(node as ts.FunctionLikeDeclaration);

function callEdits(fn: Called): readonly TextEdit[] {
  const made = `${ENTER}(${answersAsCaller(fn) ? "arguments.callee, arguments" : "null, null"})`;
  const frame = `using ${WRITTEN_NAME_PREFIX}call = ${made}; `;
  const start = startOf(fn.body.statements);
  // The last of the directives may have no semicolon.
  return [start === undefined ? insertion(fn.body.end - 1, `;${frame}`) : insertion(start, frame)];
}

/** Whether `fn` is a sloppy `function` whose `arguments` has the function as its `callee`. */
function answersAsCaller(fn: Called): boolean {
  if (!ts.isFunctionDeclaration(fn) && !ts.isFunctionExpression(fn)) return false;
  const names = new Set<string>();
  collectFunctionOwnLocals(fn, names);
  return !isStrictFunction(fn) && isSimpleParameterList(fn.parameters) && !names.has("arguments");
}

/** Where the first statement after the directives starts. */
const startOf = (statements: readonly ts.Statement[]): number | undefined =>
  statements.find((statement) => !isStringStatement(statement))?.getStart();
