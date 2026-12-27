// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) The code that stands for a text given to another realm's `eval`, in the function of such texts
 * (`realm-code-text.ts`): variables, functions, expressions, `if`, `try` and `throw`, whose names but the lexical ones are the global object's
 * properties.
 */
import { isDeleteOperand, isStoreTarget } from "../../shared/binding-writes.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { outermostTransparent } from "../../shared/transparent-expressions.js";
import { realmOwnsGlobal } from "../program/builtin-prototype-keys.js";
import {
  FUNCTION_PARENT,
  INVALID_REALM_CODE,
  REALM_CODE,
  REALM_CODE_PARAMETERS,
  REALM_CODE_STOP,
} from "../program/dynamic-realm-code.js";
import { ts } from "../../ts-api.js";
import { isTypeofOperand } from "../bindings/identifier-read.js";
import { freeNames, type ScriptNames } from "./realm-script-names.js";

/** The stop in the program's own realm, which made this function: in another one a new function has another parent. */
const STOP_AT_HOME = `if (${FUNCTION_PARENT}(${REALM_CODE}) === ${FUNCTION_PARENT}(() => 0)) ${REALM_CODE_STOP};`;

/** The declarations of plain names. */
type PlainVar = ts.VariableDeclaration & { readonly name: ts.Identifier };
type PlainFunction = ts.FunctionDeclaration & { readonly name: ts.Identifier };

/** What stands for a text: its code, and whether that has the meaning only the `once`. */
interface EvalCode {
  readonly code: string;
  readonly once: boolean;
}

/** What the other texts of the program say about one. */
interface OtherTexts {
  /** Whether another text has this name. */
  readonly isShared: (name: string) => boolean;
  /** Whether a text certainly has an early error. */
  readonly isNoProgram: (text: string) => boolean;
  /** Whether a text may give `eval` another value. */
  readonly replacesEval: boolean;
}

/** The names that code in the function of the texts sees, and what declares one in it. */
const OF_REALM_CODE = new RegExp(
  String.raw`\b(?:${[...REALM_CODE_PARAMETERS, "arguments", "var", "function"].join("|")})\b|\bnew\s*\.`,
);

/**
 * (#10175) Whether code of `node` has a direct eval, but the `failing` ones, whose text sees that function, unless a
 * literal shows otherwise.
 */
export const seesRealmCode = (node: ts.Node, failing: readonly ts.Node[] = []): boolean => {
  if (isDirectEvalCall(node) && node.arguments.length > 0 && !failing.includes(node)) {
    const [text] = node.arguments;
    if (!ts.isStringLiteralLike(text!) || OF_REALM_CODE.test(text.text)) return true;
  }
  return ts.forEachChild(node, (child) => seesRealmCode(child, failing)) === true;
};

/**
 * §19.2.1.1 PerformEval of an indirect eval of `file`, where its parts have code (`evalParts`). A `var` or function is a property of the global object (CreateGlobalVarBinding). For a Script's text
 * (`declares`: not one), which could not delete its own, none has code, and a `const` only where no other text
 * `isShared` with its name may see it.
 */
export function evalCode(
  bound: ScriptNames,
  file: ts.SourceFile,
  declares: boolean,
  { isShared, isNoProgram, replacesEval }: OtherTexts,
): EvalCode | undefined {
  const parts = evalParts(file);
  if (!parts || !mayDeclare(bound, parts)) return undefined;
  const { isStrict, functions, vars, lexicals, written, answers } = parts;
  if (functions.length > 0 && (bound.has("Object") || lexicals.includes("Object"))) return undefined;
  if (!declares && (functions.length + vars.length > 0 || lexicals.some(isShared))) return undefined;
  const free = freeNames(file);
  const own = free.filter((name) => functions.some((made) => made.name.text === name.text && isWithin(name, made)));
  // The function's expression binds its name for good, as its declaration does not.
  if (own.some((name) => isStoreTarget(name) || bound.mayStore(name.text) || isShared(name.text))) return undefined;
  const names = free.filter((name) => !own.includes(name) && !lexicals.includes(name.text));
  const failing = failingEvals(names, (text) => isNoProgram(isStrict ? `"use strict";\n${text}` : text));
  if (failing.length > 0 && (replacesEval || bound.has("eval"))) return undefined;
  if (seesRealmCode(file, failing)) return undefined;
  const scope = scopeOf(bound, file, names, isStrict, failing);
  if (!scope) return undefined;
  // §16.1.7 step 3: at home none may meet a `let` of the Script, whose type is no property's.
  const atHome = [
    ...functions.map(({ name }) => name),
    ...vars.map(({ name }) => name),
    ...names.filter(isTypeofOperand),
  ];
  const meetsLexical = atHome.some(({ text }) => bound.lexical.has(text));
  const hoisted = vars.map(({ name: { text: name } }) => {
    const isAbsent = `if (!(${JSON.stringify(name)} in this))`;
    // It stays absent where the global object is not extensible.
    return `${isAbsent} { this.${name} = void 0; ${isAbsent} ${REALM_CODE_STOP}; }`;
  });
  const made = functions.map((declaration) => {
    const name = declaration.name.text;
    // CreateGlobalFunctionBinding defines the property anew, as a store does to one with the attributes it gives.
    const own = `const own = Object.getOwnPropertyDescriptor(this, ${JSON.stringify(name)});`;
    const isPlain = "own && own.writable && own.enumerable && own.configurable";
    return `this.${name} = (${scope.textOf(declaration)}); { ${own} if (!(${isPlain})) ${REALM_CODE_STOP}; }`;
  });
  const run = written.map((part) => {
    if (ts.isVariableStatement(part)) return `${scope.textOf(part)};`;
    if (isCompound(part)) return `${scope.textOf(part)};`;
    if (ts.isThrowStatement(part)) return `throw (${scope.textOf(part.expression)});`;
    return ts.isVariableDeclaration(part)
      ? `this.${part.name.text} = (${scope.textOf(part.initializer!)});`
      : `(${scope.textOf(part)});`;
  });
  // A Script's `const` may meet no name of its realm, and a second run would find it declared.
  const isScripts = !declares && lexicals.length > 0;
  const met = isScripts ? lexicals.map((name) => `if (${JSON.stringify(name)} in this) ${REALM_CODE_STOP};`) : [];
  const value = answers ? `return ${run.pop()}` : "return void 0;";
  const body = scope.around([...made, ...run, value].join(" "));
  const code = [
    ...(meetsLexical ? [STOP_AT_HOME] : []),
    ...met,
    ...hoisted,
    isStrict ? `return (function () { "use strict"; ${body} }).call(this);` : body,
  ].join(" ");
  return { code, once: isScripts || own.length > 0 };
}

type WrittenPart = PlainVar | ts.VariableStatement | CompoundStatement | ts.ThrowStatement | ts.Expression;

/** The declarations of a text, and what it runs, in order, of which the last may be an expression that `answers`. */
interface EvalParts {
  readonly isStrict: boolean;
  readonly functions: readonly PlainFunction[];
  readonly vars: readonly PlainVar[];
  /** The names of its `let` and `const`. */
  readonly lexicals: readonly string[];
  readonly written: readonly WrittenPart[];
  readonly answers: boolean;
}

/** The parts of `file`, where it has no others. */
function evalParts(file: ts.SourceFile): EvalParts | undefined {
  const isStrict = hasUseStrictPrologue(file.statements);
  const functions: PlainFunction[] = [];
  const vars: PlainVar[] = [];
  const lexicals: string[] = [];
  const written: WrittenPart[] = [];
  const statements = file.statements.filter((statement) => !isEmpty(statement));
  for (const statement of statements) {
    if (ts.isExpressionStatement(statement)) written.push(statement.expression);
    else if (ts.isThrowStatement(statement) || isCompound(statement)) written.push(statement);
    // Strict code has its `var`s and functions for itself (§19.2.1.3 step 2).
    else if (isStrict && !declaresPlainLexicals(statement)) return undefined;
    else if (ts.isFunctionDeclaration(statement)) functions.push(statement as PlainFunction);
    else if (declaresPlainLexicals(statement)) {
      lexicals.push(...(statement.declarationList.declarations as readonly PlainVar[]).map(({ name }) => name.text));
      written.push(statement);
    } else if (declaresPlainVars(statement)) {
      const declared = statement.declarationList.declarations as readonly PlainVar[];
      vars.push(...declared);
      written.push(...declared.filter(({ initializer }) => initializer !== undefined));
    } else return undefined;
  }
  const last = statements.at(-1);
  const answers = last !== undefined && ts.isExpressionStatement(last);
  const declared = [...functions, ...vars].map(({ name }) => name.text);
  if (scriptGlobalDeclarations(file).names.some((name) => !declared.includes(name))) return undefined;
  // The value of an expression before a last declaration is the text's.
  const hasValue = (statement: ts.Statement) => ts.isExpressionStatement(statement) || isCompound(statement);
  return answers || (last && ts.isThrowStatement(last)) || !statements.some(hasValue)
    ? { isStrict, functions, vars, lexicals, written, answers }
    : undefined;
}

type CompoundStatement = ts.IfStatement | ts.TryStatement;

/** (#10175) A statement that holds others, whose blocks have `let`s and `const`s of their own. */
const isCompound = (node: ts.Node): node is CompoundStatement => ts.isIfStatement(node) || ts.isTryStatement(node);

/** `;` and `{}`, whose value is that of the statement before. */
const isEmpty = (statement: ts.Statement): boolean =>
  ts.isEmptyStatement(statement) || (ts.isBlock(statement) && statement.statements.every(isEmpty));

/** The direct evals of `names` that throw a SyntaxError wherever they run, outside a function, whose text would show it. */
const failingEvals = (names: readonly ts.Identifier[], isNoProgram: (text: string) => boolean): readonly ts.Node[] =>
  names.flatMap(({ parent, text }) => {
    if (text !== "eval" || !isDirectEvalCall(parent) || isInFunction(parent)) return [];
    const [argument] = parent.arguments;
    return argument && ts.isStringLiteralLike(argument) && isNoProgram(argument.text) ? [parent] : [];
  });

/** Whether each name declared is a plain property of the global object, new or stored. */
function mayDeclare(bound: ScriptNames, { functions, vars }: EvalParts): boolean {
  const made = functions.map(({ name }) => name.text);
  return (
    // `in` would find what the global object inherits.
    [...made, ...vars.map(({ name }) => name.text)].every(
      (name) => !bound.inherited.has(name) && !(name in Object.prototype),
    ) &&
    // A function gives a built-in's property other attributes, and only the last of a name is made.
    !made.some(realmOwnsGlobal) &&
    new Set(made).size === made.length
  );
}

/** `const` and `let` of plain names. */
const declaresPlainLexicals = (statement: ts.Statement): statement is ts.VariableStatement =>
  ts.isVariableStatement(statement) &&
  [ts.NodeFlags.Let, ts.NodeFlags.Const].includes(statement.declarationList.flags & ts.NodeFlags.BlockScoped) &&
  statement.declarationList.declarations.every(({ name }) => ts.isIdentifier(name));

/** `var`s of plain names, none of which names its function (§8.4.5 NamedEvaluation). */
const declaresPlainVars = (statement: ts.Statement): statement is ts.VariableStatement =>
  ts.isVariableStatement(statement) &&
  (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0 &&
  statement.declarationList.declarations.every(
    ({ name, initializer }) =>
      ts.isIdentifier(name) && !(initializer !== undefined && isAnonymousFunctionDefinition(initializer)),
  );

/** How the text's code reaches the names the Script binds: the global object's properties of these names. */
interface Scope {
  readonly textOf: (node: ts.Node) => string;
  readonly around: (code: string) => string;
}

/**
 * The scope of the text's `names`. A read outside a function is written as the property's. A function shows its own
 * text, so for one that has such a name all of the code stands in a `with` of the global object, which holds the name
 * from the start and for good.
 */
function scopeOf(
  bound: ScriptNames,
  file: ts.SourceFile,
  names: readonly ts.Identifier[],
  isStrict: boolean,
  failing: readonly ts.Node[],
): Scope | undefined {
  const reached = names.filter(({ text }) => bound.has(text));
  if (reached.every(isPlainRead))
    return { textOf: (node) => withReads(file, node, [...reached, ...failing]), around: (code) => code };
  if (failing.length > 0 || isStrict) return undefined;
  // A call by a name of a `with` passes its object as `this`.
  if (names.some((name) => isCallee(name) || isDeleteOperand(name) || bound.mayDelete(name.text))) return undefined;
  const present = [...new Set(reached.map(({ text }) => `${JSON.stringify(text)} in this`))].join(" && ");
  return {
    textOf: (node) => node.getText(file),
    around: (code) => `if (!(${present})) ${REALM_CODE_STOP}; with (this) { ${code} }`,
  };
}

const isWithin = (node: ts.Node, outer: ts.Node): boolean =>
  ts.findAncestor(node, (above) => above === outer) !== undefined;

const isCallee = (name: ts.Identifier): boolean => {
  const callee = outermostTransparent(name);
  const { parent } = callee;
  return (
    (ts.isCallExpression(parent) && parent.expression === callee) ||
    (ts.isTaggedTemplateExpression(parent) && parent.tag === callee)
  );
};

/** Whether another expression can stand for the read `name`: no write, and in no function, whose text would show it. */
const isPlainRead = (name: ts.Identifier): boolean =>
  !isStoreTarget(name) && !isDeleteOperand(name) && !ts.isObjectLiteralElement(name.parent) && !isInFunction(name);

const isInFunction = (node: ts.Node): boolean =>
  ts.findAncestor(node, (above) => ts.isFunctionLike(above) || ts.isClassLike(above)) !== undefined;

/** What {@link withReads} writes for `read`: the global object's property, for an eval a throw. */
function insteadOf(read: ts.Node): string {
  if (!ts.isIdentifier(read)) return `${INVALID_REALM_CODE}()`;
  const { text } = read;
  return isTypeofOperand(read)
    ? `this.${text}`
    : `(${JSON.stringify(text)} in this ? this.${text} : ${REALM_CODE_STOP})`;
}

/**
 * The text of `node`, where each name of `reads` under it is the global object's property, the stop where it has none,
 * and each eval of them throws.
 */
function withReads(file: ts.SourceFile, node: ts.Node, reads: readonly ts.Node[]): string {
  let [text, at] = ["", node.getStart(file)];
  for (const read of [...reads].sort((a, b) => a.pos - b.pos)) {
    const start = read.getStart(file);
    if (start < at || read.end > node.end) continue;
    text += file.text.slice(at, start) + insteadOf(read);
    at = read.end;
  }
  return text + file.text.slice(at, node.end);
}
