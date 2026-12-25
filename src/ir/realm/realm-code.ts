// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8781) The code a program that makes realms gives another realm as text: `new other.Function("return this;")`,
 * `other.eval("(class {})")`. Each text the source spells becomes code of one function at the end of the Script,
 * `REALM_CODE(kind, a, b, c)`, which answers what the built-in `kind` answers for those arguments. The realm's built-in
 * caller and `new` of a value call it (`program/dynamic-realm-code.ts`) in the realm of the built-in, whose copy of
 * the function makes that realm's objects (`backend/wasmgc/program/realm-copies.ts`).
 *
 * The texts are found by name, and a text that is missed, or that {@link functionArm} and {@link evalArm} do not write,
 * stops the program at the call. A name the Script binds is the global object's property in a text, whose realm is another's.
 */
import { isNonReferenceName, skipOuterExpressions } from "../../shared/binding-writes.js";
import { fitsFunctionSourceText } from "../../shared/contracts/function-source-text.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { ts } from "../../ts-api.js";
import { resolvesBelowScript } from "../analysis/ast-scope.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { REALM_CODE, REALM_CODE_ARGUMENTS, UNKNOWN_REALM_CODE, type RealmCode } from "../program/dynamic-realm-code.js";
import { makesRealms } from "./realm-entry.js";

/** The start of the function a constructor of functions makes, by the constructor's catalog id. */
const FUNCTION_HEADS = {
  "%Function%": "function",
  "%GeneratorFunction%": "function*",
  "%AsyncFunction%": "async function",
  "%AsyncGeneratorFunction%": "async function*",
} as const;
type FunctionKind = keyof typeof FUNCTION_HEADS;

/** The built-ins a member of this name may be. Only a function's `constructor` reaches the last three. */
const KINDS_OF_MEMBER: ReadonlyMap<string | undefined, readonly (FunctionKind | "%eval%")[]> = new Map([
  ["eval", ["%eval%"]],
  // `$262.evalScript` of a realm calls that realm's `eval`.
  ["evalScript", ["%eval%"]],
  ["Function", ["%Function%"]],
  ["constructor", ["%GeneratorFunction%", "%AsyncFunction%", "%AsyncGeneratorFunction%"]],
]);

/** Whether `node` is the function of the texts. */
export const isRealmCode = (node: ts.Node | undefined): node is ts.FunctionDeclaration =>
  node !== undefined && ts.isFunctionDeclaration(node) && node.name?.text === REALM_CODE;

/** What the legalization reads of the function of the texts, which stands last in `entry`, if the compiler wrote one. */
export function realmCodeOf(
  {
    unitIdByDeclaration,
    terminalByUnitId,
  }: Pick<IrPlanningIdentityContext, "unitIdByDeclaration" | "terminalByUnitId">,
  entry: ts.SourceFile,
): RealmCode | undefined {
  const last = entry.statements.at(-1);
  if (!isRealmCode(last)) return undefined;
  const unitId = unitIdByDeclaration.get(last)!;
  return {
    target: irUnitFuncRef({ unitId, name: terminalByUnitId.get(unitId)!.displayName }),
    evaluates: last.body!.statements.some(
      (statement) => ts.isIfStatement(statement) && statement.expression.getText(entry).startsWith(ofKind("%eval%")),
    ),
  };
}

/** `text` parsed as sloppy code, if it is a Script without an early error (`frontend/eval/script.ts`). */
type ParseSloppyScript = (text: string) => ts.SourceFile | undefined;

/** The Script `text` with the function of the texts it gives other realms; itself where it gives none. */
export function withRealmCode(fileName: string, text: string, parse: ParseSloppyScript): string {
  const script = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (!makesRealms([script])) return text;
  const isBound = boundAtItsEnd(script);
  const arms = new Set<string>();
  for (const { kind, pieces } of realmTexts(script)) {
    const arm = kind === "%eval%" ? evalArm(isBound, pieces[0], parse) : functionArm(isBound, kind, pieces, parse);
    if (arm !== undefined) arms.add(arm);
  }
  if (arms.size === 0) return text;
  const parameters = ["kind", ...REALM_CODE_ARGUMENTS].join(", ");
  return `${text}\nfunction ${REALM_CODE}(${parameters}) {\n${[...arms].join("\n")}\nreturn ${UNKNOWN_REALM_CODE}();\n}\n`;
}

interface RealmText {
  readonly kind: FunctionKind | "%eval%";
  readonly pieces: readonly string[];
}

/** The constant arguments of every call and `new` whose callee may be such a built-in of another realm. */
function realmTexts(script: ts.SourceFile): readonly RealmText[] {
  const { kindsOf, constants } = builtinNames(script);
  const texts: RealmText[] = [];
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
    const [callee, args] = constructedByReflect(node) ?? [node.expression, node.arguments ?? []];
    const kinds = kindsOf(callee);
    const pieces = args.map((argument) => constantStringValue(argument, ({ text }) => constants.get(text)));
    if (kinds.length === 0 || pieces.length > REALM_CODE_ARGUMENTS.length || pieces.includes(undefined)) return;
    texts.push(...kinds.map((kind) => ({ kind, pieces: pieces as string[] })));
  };
  visit(script);
  return texts;
}

/** The target and the arguments of `Reflect.construct(target, [...])`. */
function constructedByReflect(
  node: ts.CallExpression | ts.NewExpression,
): readonly [ts.Expression, readonly ts.Expression[]] | undefined {
  const { expression } = node;
  if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== "construct") return undefined;
  const [target, list] = node.arguments ?? [];
  return target && list && ts.isArrayLiteralExpression(list) ? [target, list.elements] : undefined;
}

/**
 * The built-ins an expression may be: a member of their name, or a variable or parameter such a value is given to; and
 * the string each variable starts with. Both go by name alone: they say which texts to write, not what a call passes.
 */
function builtinNames(script: ts.SourceFile) {
  const constants = new Map<string, string>();
  const names = new Map<string, readonly RealmText["kind"][]>();
  const functions = new Map<string, ts.SignatureDeclaration>();
  const kindsOf = (value: ts.Expression): readonly RealmText["kind"][] => {
    const node = skipOuterExpressions(value);
    if (ts.isIdentifier(node)) return names.get(node.text) ?? [];
    const member = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
    return (member && KINDS_OF_MEMBER.get(literalFieldName(node))) || [];
  };
  let changed = true;
  const give = (name: ts.Node | undefined, value: ts.Expression): void => {
    const kinds = kindsOf(value);
    if (!name || !ts.isIdentifier(name) || kinds.length === 0 || names.has(name.text)) return;
    names.set(name.text, kinds);
    changed = true;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name) && ts.isFunctionLike(node.initializer))
        functions.set(node.name.text, node.initializer);
      const constant = constantStringValue(node.initializer);
      if (ts.isIdentifier(node.name) && constant !== undefined) constants.set(node.name.text, constant);
      give(node.name, node.initializer);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      give(node.left, node.right);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const parameters = functions.get(node.expression.text)?.parameters;
      node.arguments.forEach((argument, index) => give(parameters?.[index]?.name, argument));
    }
    ts.forEachChild(node, visit);
  };
  while (changed) {
    changed = false;
    visit(script);
  }
  return { kindsOf, constants };
}

const ofKind = (kind: RealmText["kind"]): string => `kind === ${JSON.stringify(kind)}`;

/** `if` the call is of `kind` with `pieces`, `then`. */
const arm = (kind: RealmText["kind"], pieces: readonly string[], then: string): string =>
  `if (${[
    ofKind(kind),
    ...REALM_CODE_ARGUMENTS.map((name, at) => `${name} === ${at in pieces ? JSON.stringify(pieces[at]) : "void 0"}`),
  ].join(" && ")}) ${then}`;

/** §20.2.1.1.1 CreateDynamicFunction of `pieces`, where the function reaches no binding of the program's Script. */
function functionArm(
  isBound: IsBound,
  kind: FunctionKind,
  pieces: readonly string[],
  parse: ParseSloppyScript,
): string | undefined {
  const parameters = pieces.slice(0, -1).join(",");
  const text = `${FUNCTION_HEADS[kind]} anonymous(${parameters}\n) {\n${pieces.at(-1) ?? ""}\n}`;
  const file = parse(text);
  const made = file?.statements[0];
  if (!file || !made || !ts.isFunctionDeclaration(made) || !made.body) return undefined;
  // The check is written for a text that starts `function `.
  const longer = FUNCTION_HEADS[kind].length - "function".length;
  const [bodyStart, bodyEnd] = [made.body.getStart(file) - longer, made.body.end];
  if (!fitsFunctionSourceText(text, "anonymous", parameters, file.statements.length, bodyStart, bodyEnd))
    return undefined;
  // The function's own name binds in its expression, as CreateDynamicFunction's does not.
  const reachesScript = freeNames(file).some((name) => name.text === "anonymous" || isBound(name.text));
  return reachesScript ? undefined : arm(kind, pieces, `return (${text});`);
}

/**
 * §19.2.1.1 PerformEval of an indirect eval of `text`, where it is declarations and expressions ending in one: its
 * `var`s and the Script's names are written as properties of the global object, `this` as that object.
 */
function evalArm(isBound: IsBound, text: string | undefined, parse: ParseSloppyScript): string | undefined {
  const file = text === undefined ? undefined : parse(text);
  if (text === undefined || !file) return undefined;
  const statements = [...file.statements];
  const last = statements.at(-1);
  const answers = last !== undefined && ts.isExpressionStatement(last);
  if (!statements.every((statement) => ts.isExpressionStatement(statement) || declaresPlainVars(statement)))
    return undefined;
  // The value of an expression before a declaration is the text's.
  if (!answers && statements.some(ts.isExpressionStatement)) return undefined;
  const vars = new Set(
    statements.flatMap((statement) =>
      ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.map(({ name }) => (name as ts.Identifier).text)
        : [],
    ),
  );
  const onGlobalObject = freeNames(file).filter(({ text: name }) => vars.has(name) || isBound(name));
  // A function answers the text it was written as.
  if (onGlobalObject.some((name) => ts.findAncestor(name, ts.isFunctionLike) || ts.isObjectLiteralElement(name.parent)))
    return undefined;
  const edits = new Map<ts.Node, string>(onGlobalObject.map((name) => [name, `globalThis.${name.text}`]));
  for (const node of ownThis(file)) edits.set(node, "globalThis");
  const written = statements.map((statement) => {
    if (ts.isExpressionStatement(statement))
      return `${statement === last ? "return " : ""}(${withEdits(file, statement.expression, edits)});`;
    const { declarations } = (statement as ts.VariableStatement).declarationList;
    return declarations.map(({ name, initializer }) => {
      const property = `globalThis.${(name as ts.Identifier).text}`;
      const value = initializer
        ? withEdits(file, initializer, edits)
        : `${JSON.stringify((name as ts.Identifier).text)} in globalThis ? ${property} : void 0`;
      return `${property} = (${value});`;
    });
  });
  return arm("%eval%", [text], `{ ${written.flat().join(" ")} ${answers ? "" : "return void 0; "}}`);
}

const declaresPlainVars = (statement: ts.Statement): boolean =>
  ts.isVariableStatement(statement) &&
  (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0 &&
  statement.declarationList.declarations.every(({ name }) => ts.isIdentifier(name));

/** The references of `file` to no binding below its top level. */
function freeNames(file: ts.SourceFile): readonly ts.Identifier[] {
  const names: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !isNonReferenceName(node) && !resolvesBelowScript(node)) names.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** The `this` of the text's own code. */
function ownThis(node: ts.Node): readonly ts.Node[] {
  if (node.kind === ts.SyntaxKind.ThisKeyword) return [node];
  if ((ts.isFunctionLike(node) && !ts.isArrowFunction(node)) || ts.isClassLike(node)) return [];
  const found: ts.Node[] = [];
  ts.forEachChild(node, (child) => void found.push(...ownThis(child)));
  return found;
}

/** Whether a name in {@link REALM_CODE} is a binding of the Script or of that function. */
type IsBound = (name: string) => boolean;

function boundAtItsEnd(script: ts.SourceFile): IsBound {
  const { names, exact } = scriptGlobalDeclarations(script);
  const lexical = scriptGlobalLexicalNames(script).map(({ text }) => text);
  const bound = new Set([...names, ...lexical, REALM_CODE, "arguments", "kind", ...REALM_CODE_ARGUMENTS]);
  return (name) => !exact || bound.has(name);
}

/** The text of `node` with the `edits` under it. */
function withEdits(file: ts.SourceFile, node: ts.Node, edits: ReadonlyMap<ts.Node, string>): string {
  let [text, at] = ["", node.getStart(file)];
  for (const [edited, replacement] of [...edits].sort(([a], [b]) => a.pos - b.pos)) {
    const start = edited.getStart(file);
    if (start < at || edited.end > node.end) continue;
    text += file.text.slice(at, start) + replacement;
    at = edited.end;
  }
  return text + file.text.slice(at, node.end);
}
