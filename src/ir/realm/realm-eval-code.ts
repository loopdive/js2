// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) The code that stands for a text given to another realm's `eval`, in the function of such texts
 * (`realm-code-text.ts`): `var`s, functions and expressions, whose names are the global object's properties.
 */
import { isDeleteOperand, isStoreTarget } from "../../shared/binding-writes.js";
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { outermostTransparent } from "../../shared/transparent-expressions.js";
import { realmOwnsGlobal } from "../program/builtin-prototype-keys.js";
import { REALM_CODE_STOP } from "../program/dynamic-realm-code.js";
import { ts } from "../../ts-api.js";
import { freeNames, type ScriptNames } from "./realm-script-names.js";

/** The declarations of plain names. */
type PlainVar = ts.VariableDeclaration & { readonly name: ts.Identifier };
type PlainFunction = ts.FunctionDeclaration & { readonly name: ts.Identifier };

/** What stands for a text: its code, and whether that has the meaning only the `once`. */
interface EvalCode {
  readonly code: string;
  readonly once: boolean;
}

/**
 * §19.2.1.1 PerformEval of an indirect eval of `file`, where that is `var`s, functions and expressions ending in one.
 * What it declares is a property of the global object (CreateGlobalVarBinding), which a Script's own (`declares`: not
 * one) could not delete. `isShared` tells the names that other texts have too.
 */
export function evalCode(
  bound: ScriptNames,
  file: ts.SourceFile,
  declares: boolean,
  isShared: (name: string) => boolean,
): EvalCode | undefined {
  const parts = evalParts(file);
  if (!parts || !(declares || parts.functions.length + parts.vars.length === 0) || !mayDeclare(bound, parts))
    return undefined;
  const { functions, vars, written, answers } = parts;
  const free = freeNames(file);
  const own = free.filter((name) => functions.some((made) => made.name.text === name.text && isWithin(name, made)));
  // The function's expression binds its name for good, as its declaration does not.
  if (own.some((name) => isStoreTarget(name) || bound.mayStore(name.text) || isShared(name.text))) return undefined;
  const names = free.filter((name) => !own.includes(name));
  const scope = scopeOf(bound, file, names);
  if (!scope) return undefined;
  const hoisted = vars.map(({ name: { text: name } }) => {
    const isAbsent = `if (!(${JSON.stringify(name)} in this))`;
    // It stays absent where the global object is not extensible.
    return `${isAbsent} { this.${name} = void 0; ${isAbsent} ${REALM_CODE_STOP}; }`;
  });
  const made = functions.map((declaration) => {
    const property = `this.${declaration.name.text}`;
    // It stays another value where the property takes no store.
    return `if ((${property} = (${scope.textOf(declaration)})) !== ${property}) ${REALM_CODE_STOP};`;
  });
  const run = written.map((part) =>
    ts.isVariableDeclaration(part)
      ? `this.${part.name.text} = (${scope.textOf(part.initializer!)});`
      : `(${scope.textOf(part)});`,
  );
  const value = answers ? `return ${run.pop()}` : "return void 0;";
  return { code: [...hoisted, scope.around([...made, ...run, value].join(" "))].join(" "), once: own.length > 0 };
}

/** The declarations of a text, and what it runs: its expressions and initialized `var`s, of which the last `answers`. */
interface EvalParts {
  readonly functions: readonly PlainFunction[];
  readonly vars: readonly PlainVar[];
  readonly written: readonly (PlainVar | ts.Expression)[];
  readonly answers: boolean;
}

/** The parts of `file`, where it has no others. */
function evalParts(file: ts.SourceFile): EvalParts | undefined {
  if (hasUseStrictPrologue(file.statements)) return undefined;
  const functions: PlainFunction[] = [];
  const vars: PlainVar[] = [];
  const written: (PlainVar | ts.Expression)[] = [];
  for (const statement of file.statements) {
    if (ts.isExpressionStatement(statement)) written.push(statement.expression);
    else if (ts.isFunctionDeclaration(statement)) functions.push(statement as PlainFunction);
    else if (declaresPlainVars(statement)) {
      const declared = statement.declarationList.declarations as readonly PlainVar[];
      vars.push(...declared);
      written.push(...declared.filter(({ initializer }) => initializer !== undefined));
    } else return undefined;
  }
  const last = file.statements.at(-1);
  const answers = last !== undefined && ts.isExpressionStatement(last);
  // The value of an expression before a last declaration is the text's.
  return answers || !file.statements.some(ts.isExpressionStatement) ? { functions, vars, written, answers } : undefined;
}

/** Whether each name declared is a plain property of the global object, new or stored. */
function mayDeclare(bound: ScriptNames, { functions, vars }: EvalParts): boolean {
  const made = functions.map(({ name }) => name.text);
  return (
    // None may meet a lexical binding of the Script, and `in` would find what the global object inherits.
    [...made, ...vars.map(({ name }) => name.text)].every(
      (name) => !bound.lexical.has(name) && !bound.inherited.has(name) && !(name in Object.prototype),
    ) &&
    // A function gives a built-in's property other attributes, and only the last of a name is made.
    !made.some(realmOwnsGlobal) &&
    new Set(made).size === made.length
  );
}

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
function scopeOf(bound: ScriptNames, file: ts.SourceFile, names: readonly ts.Identifier[]): Scope | undefined {
  const reached = names.filter(({ text }) => bound.has(text));
  if (reached.every(isPlainRead)) return { textOf: (node) => withReads(file, node, reached), around: (code) => code };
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
  !isStoreTarget(name) &&
  !isDeleteOperand(name) &&
  !ts.isObjectLiteralElement(name.parent) &&
  ts.findAncestor(name, (node) => ts.isFunctionLike(node) || ts.isClassLike(node)) === undefined;

/** The text of `node`, where each of `reads` under it is the global object's property, the stop where it has none. */
function withReads(file: ts.SourceFile, node: ts.Node, reads: readonly ts.Identifier[]): string {
  let [text, at] = ["", node.getStart(file)];
  for (const read of reads) {
    const start = read.getStart(file);
    if (start < at || read.end > node.end) continue;
    text += `${file.text.slice(at, start)}(${JSON.stringify(read.text)} in this ? this.${read.text} : ${REALM_CODE_STOP})`;
    at = read.end;
  }
  return text + file.text.slice(at, node.end);
}
