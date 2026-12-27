// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) The code a program that makes realms gives another realm as text: `new other.Function("return this;")`,
 * `other.eval("(class {})")`. Each text found for one (`realm-texts.ts`) becomes code of one function at the end of
 * the Script, `REALM_CODE(kind, count, a, b, c)`, which answers what the built-in `kind` answers for those `count`
 * arguments. The realm's built-in caller and `new` of a value call it (`program/dynamic-realm-code.ts`) in the
 * realm of the built-in, whose copy of the function makes that realm's objects (`realm-copies.ts`).
 *
 * The function holds only a text whose meaning there is proven the one it has as a Script of its own; for any other the
 * call stops the program. The realm may be the program's own (`globalThis.eval("x")`), so a name the Script binds is the
 * global object's property only where that object has it.
 */
import { isDeleteOperand, isNonReferenceName, isStoreTarget } from "../../shared/binding-writes.js";
import { fitsFunctionSourceText } from "../../shared/contracts/function-source-text.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { resolvesBelowScript } from "../analysis/ast-scope.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { realmOwnsGlobal } from "../program/builtin-prototype-keys.js";
import { CREATE_REALM_ENTRY } from "../program/host-realm-entry.js";
import {
  FUNCTION_PARENT,
  INVALID_REALM_CODE,
  REALM_CODE,
  REALM_CODE_ARGUMENTS,
  REALM_CODE_COUNT,
  UNKNOWN_REALM_CODE,
} from "../program/dynamic-realm-code.js";
import { makesRealms } from "./realm-entry.js";
import { ts } from "../../ts-api.js";
import { FUNCTION_HEADS, realmTexts, type FunctionKind } from "./realm-texts.js";

const PARAMETERS = ["kind", REALM_CODE_COUNT, ...REALM_CODE_ARGUMENTS];
/** The stop of a call whose code this function does not hold. */
const STOP = `${UNKNOWN_REALM_CODE}()`;
/** The stop in the program's own realm, which made this function: in another one a new function has another parent. */
const STOP_AT_HOME = `if (${FUNCTION_PARENT}(${REALM_CODE}) === ${FUNCTION_PARENT}(() => 0)) ${STOP};`;

/**
 * `text` parsed as sloppy code, if it is a Script without an early error (`frontend/eval/script.ts`); "error" where it
 * certainly has one, undefined where neither is proven.
 */
type ParseSloppyScript = (text: string) => ts.SourceFile | "error" | undefined;

/** The Script `text` with the function of the texts it gives other realms; itself where it gives none. */
export function withRealmCode(fileName: string, text: string, parse: ParseSloppyScript): string {
  if (!text.includes(CREATE_REALM_ENTRY)) return text;
  const script = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (!makesRealms([script])) return text;
  const bound = namesAtItsEnd(script);
  const arms = new Set<string>();
  const texts = realmTexts(script);
  // The realm's `eval` runs a Script's text too, and does not see whose it is.
  const ofScripts = new Set(texts.flatMap(({ kind, pieces }) => (kind === "evalScript" ? pieces : [])));
  // A Script's `const` is there for every later text of its realm.
  const isAlone = (name: string) => new Set(texts.flatMap((t) => t.pieces.filter((p) => p.includes(name)))).size === 1;
  for (const { kind, pieces } of texts) {
    const arm =
      kind === "%eval%" || kind === "evalScript"
        ? evalArm(bound, pieces, parse, pieces.some((piece) => ofScripts.has(piece)) ? isAlone : undefined)
        : functionArm(bound, kind, pieces, parse);
    if (arm !== undefined) arms.add(arm);
  }
  return withArms(text, [...arms]);
}

/** §19.2.1.1 PerformEval step 2: what is no string is the answer. */
const EVAL_OF_VALUE = `if (kind === "%eval%" && typeof ${REALM_CODE_ARGUMENTS[0]} !== "string") return ${REALM_CODE_ARGUMENTS[0]};`;
const HEAD = `\nfunction ${REALM_CODE}(${PARAMETERS.join(", ")}) {\n${EVAL_OF_VALUE}\n`;
const END = `return ${STOP};\n}\n`;

/** The function of the texts, which stands at the end of the Script. */
export const realmCodeFunction = (arms: readonly string[]): string => `${HEAD}${arms.join("\n")}\n${END}`;

/** The Script `text` whose function holds `arms` too. */
export function withArms(text: string, arms: readonly string[]): string {
  if (arms.length === 0) return text;
  return text.includes(HEAD)
    ? `${text.slice(0, -END.length)}${arms.join("\n")}\n${END}`
    : text + realmCodeFunction(arms);
}

/** The test for a call of `kind` with `pieces`. */
export const testOf = (kind: FunctionKind | "%eval%", pieces: readonly string[]): string =>
  [
    `kind === ${JSON.stringify(kind)}`,
    // `eval` reads one argument.
    ...(kind === "%eval%" ? [] : [`${REALM_CODE_COUNT} === ${pieces.length}`]),
    ...pieces.map((piece, at) => `${REALM_CODE_ARGUMENTS[at]} === ${JSON.stringify(piece)}`),
  ].join(" && ");

/** `if` the call is of `kind` with `pieces`, which `file` parses where they are a program, `then`. */
export function arm(
  kind: FunctionKind | "%eval%",
  pieces: readonly string[],
  file: ts.SourceFile | undefined,
  then: string,
): string {
  return `if (${testOf(kind, pieces)}) { ${file && holdsTaggedTemplate(file) ? onlyOnce(JSON.stringify([kind, ...pieces])) : ""}${then} }`;
}

/**
 * Each evaluation of a text has template objects of its own (§13.2.8.4 GetTemplateObject), which this one place of it has
 * not: its second evaluation stops. The function notes the first on itself, which the program cannot reach.
 */
const onlyOnce = (text: string): string => {
  const ran = `${REALM_CODE}[${JSON.stringify(text)}]`;
  return `if (${ran}) ${STOP}; ${ran} = true; `;
};

/** The arm of `pieces` that are no program. */
const throwingArm = (kind: FunctionKind | "%eval%", pieces: readonly string[]): string =>
  arm(kind, pieces, undefined, `return ${INVALID_REALM_CODE}();`);

const holdsTaggedTemplate = (node: ts.Node): boolean =>
  ts.isTaggedTemplateExpression(node) || ts.forEachChild(node, holdsTaggedTemplate) === true;

/** §20.2.1.1.1 CreateDynamicFunction of `pieces`, where the function reaches no binding of the program's Script. */
function functionArm(
  bound: ScriptNames,
  kind: FunctionKind,
  pieces: readonly string[],
  parse: ParseSloppyScript,
): string | undefined {
  const parameters = pieces.slice(0, -1).join(",");
  const text = `${FUNCTION_HEADS[kind]} anonymous(${parameters}\n) {\n${pieces.at(-1) ?? ""}\n}`;
  const file = parse(text);
  if (file === "error") return throwingArm(kind, pieces);
  const made = file?.statements[0];
  if (!file || !made || !ts.isFunctionDeclaration(made) || !made.body) return undefined;
  // The check is written for a text that starts `function `.
  const longer = FUNCTION_HEADS[kind].length - "function".length;
  const [bodyStart, bodyEnd] = [made.body.getStart(file) - longer, made.body.end];
  if (!fitsFunctionSourceText(text, "anonymous", parameters, file.statements.length, bodyStart, bodyEnd))
    return undefined;
  // The function's own name binds in its expression, as CreateDynamicFunction's does not.
  const reachesScript = freeNames(file).some((name) => name.text === "anonymous" || bound.has(name.text));
  return reachesScript ? undefined : arm(kind, pieces, file, `return (${text});`);
}

/**
 * §19.2.1.1 PerformEval of an indirect eval of its one argument, where that is declarations of variables, (#9733)
 * functions and expressions ending in one. A `var` or a function is a property of the global object
 * (CreateGlobalVarBinding). For a Script's text, whose own `var` it could not delete and whose `const` no other text may
 * see, `isAlone` says whether no other has a name.
 */
function evalArm(
  bound: ScriptNames,
  pieces: readonly string[],
  parse: ParseSloppyScript,
  isAlone: ((name: string) => boolean) | undefined,
): string | undefined {
  const [text] = pieces;
  const file = text === undefined || pieces.length !== 1 ? undefined : parse(text);
  if (file === "error") return throwingArm("%eval%", pieces);
  if (!file || hasUseStrictPrologue(file.statements)) return undefined;
  const statements = [...file.statements];
  const last = statements.at(-1);
  const answers = last !== undefined && ts.isExpressionStatement(last);
  // The value of an expression before a last declaration is the text's.
  if (!answers && statements.some(ts.isExpressionStatement)) return undefined;
  const isWritten = (statement: ts.Statement): boolean =>
    ts.isExpressionStatement(statement) ||
    declaresPlainLexicals(statement) ||
    (!isAlone && (declaresPlainVars(statement) || declaresPlainFunction(statement)));
  if (!statements.every(isWritten)) return undefined;
  const lexicals = new Set(namesOf(statements.filter(declaresPlainLexicals)));
  if (isAlone && ![...lexicals].every(isAlone)) return undefined;
  const functions = statements.filter(ts.isFunctionDeclaration);
  const functionNames = functions.map(({ name }) => name!.text);
  const varNames = new Set(namesOf(statements.filter((statement) => !declaresPlainLexicals(statement))));
  const vars = new Set([...varNames, ...functionNames]);
  const declaresFunctionTwice = vars.size < varNames.size + functionNames.length;
  if (declaresFunctionTwice || (functions.length > 0 && (bound.has("Object") || lexicals.has("Object"))))
    return undefined;
  // `in` would find what the global object inherits.
  if ([...vars].some((name) => bound.inherited.has(name) || name in Object.prototype)) return undefined;
  const reads = freeNames(file).filter(({ text: name }) => !lexicals.has(name) && (vars.has(name) || bound.has(name)));
  if (!reads.every(isPlainRead)) return undefined;
  const made = functions.map(
    (declared) => `${stopUnlessPlain(declared.name!)} ${storeOf(declared.name!, declared.getText(file))}`,
  );
  const run = statements.flatMap((statement) => {
    if (ts.isExpressionStatement(statement))
      return `${statement === last ? "return " : ""}(${withReads(file, statement.expression, reads)});`;
    if (declaresPlainLexicals(statement)) return `${withReads(file, statement, reads)};`;
    return plainVarsOf(statement)
      .filter(({ initializer }) => initializer)
      .map(({ name, initializer }) => storeOf(name, withReads(file, initializer!, reads)));
  });
  // A Script's `const` may meet no name of its realm, and a second run would find it declared: that one stops in any realm.
  const met = [...lexicals].map((name) => `if (${JSON.stringify(name)} in globalThis) ${STOP};`);
  const alone = isAlone && lexicals.size > 0 ? [...met, onlyOnce(JSON.stringify(pieces))] : [];
  const code = [...alone, ...hoistedVars(bound, vars), ...made, ...run, ...(answers ? [] : ["return void 0;"])];
  return arm("%eval%", pieces, file, code.join(" "));
}

/** What makes the `vars` of a text of `eval` properties of the global object before the text runs. */
function hoistedVars(bound: ScriptNames, vars: ReadonlySet<string>): readonly string[] {
  // §16.1.7 step 3: at home a `var` may not meet a `let` of the Script.
  const atHome = [...vars].some((name) => bound.lexical.has(name)) ? [STOP_AT_HOME] : [];
  const created = [...vars].map((name) => {
    const isAbsent = `if (!(${JSON.stringify(name)} in globalThis))`;
    // It stays absent where the global object is not extensible.
    return `${isAbsent} { globalThis.${name} = void 0; ${isAbsent} ${STOP}; }`;
  });
  return [...atHome, ...created];
}

/** CreateGlobalFunctionBinding defines the property anew, as a store does to one with the attributes it gives. */
const stopUnlessPlain = ({ text }: ts.Identifier): string =>
  `{ const own = Object.getOwnPropertyDescriptor(globalThis, ${JSON.stringify(text)}); ` +
  `if (!(own && own.writable && own.enumerable && own.configurable)) ${STOP}; }`;

const storeOf = (name: ts.Identifier, value: string): string => `globalThis.${name.text} = (${value});`;

type PlainVar = ts.VariableDeclaration & { readonly name: ts.Identifier };

/** The variables of plain names that `statement` declares. */
const plainVarsOf = (statement: ts.Statement): readonly PlainVar[] =>
  ts.isVariableStatement(statement) ? (statement.declarationList.declarations as readonly PlainVar[]) : [];

const namesOf = (statements: readonly ts.Statement[]): readonly string[] =>
  statements.flatMap(plainVarsOf).map(({ name }) => name.text);

/** `const` and `let` of plain names. */
const declaresPlainLexicals = (statement: ts.Statement): boolean =>
  ts.isVariableStatement(statement) &&
  [ts.NodeFlags.Let, ts.NodeFlags.Const].includes(statement.declarationList.flags & ts.NodeFlags.BlockScoped) &&
  statement.declarationList.declarations.every(({ name }) => ts.isIdentifier(name));

/** `var`s of plain names, none of which names its function (§8.4.5 NamedEvaluation). */
const declaresPlainVars = (statement: ts.Statement): boolean =>
  ts.isVariableStatement(statement) &&
  (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0 &&
  statement.declarationList.declarations.every(
    ({ name, initializer }) =>
      ts.isIdentifier(name) && !(initializer !== undefined && isAnonymousFunctionDefinition(initializer)),
  );

/** A function whose expression means the same: that binds its name inside, so no code of it may name it. */
const declaresPlainFunction = (statement: ts.Statement): boolean =>
  ts.isFunctionDeclaration(statement) &&
  !nodesOf(statement, ts.isIdentifier).some(
    (name) => name !== statement.name && name.text === statement.name!.text && !isNonReferenceName(name),
  );

/** Whether another expression can stand for the read `name`: no write, and in no function, whose text would show it. */
const isPlainRead = (name: ts.Identifier): boolean =>
  !isStoreTarget(name) &&
  !isDeleteOperand(name) &&
  !ts.isObjectLiteralElement(name.parent) &&
  ts.findAncestor(name, (node) => ts.isFunctionLike(node) || ts.isClassLike(node)) === undefined;

/** The references of `file` to no binding below its top level. */
export function freeNames(file: ts.SourceFile): readonly ts.Identifier[] {
  const names: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !isNonReferenceName(node) && !resolvesBelowScript(node)) names.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** The names a name of the function's own code may mean: the Script's, the function's and the built-ins' it stores to. */
interface ScriptNames {
  readonly has: (name: string) => boolean;
  /** Those but the stored members, which code that runs before the Script does not meet. */
  readonly binds: (name: string) => boolean;
  /** The Script's `let`, `const` and classes. */
  readonly lexical: ReadonlySet<string>;
  /** The members it stores in a prototype. */
  readonly inherited: ReadonlySet<string>;
}

export function namesAtItsEnd(script: ts.SourceFile): ScriptNames {
  const { names, exact } = scriptGlobalDeclarations(script);
  const lexical = new Set(scriptGlobalLexicalNames(script).map(({ text }) => text));
  const { stored, inherited } = storedMembers(script);
  // The compiler takes a built-in's plain name for the realm's own value, which `other.Map = f` replaces.
  const isReplaced = (name: string): boolean => stored.has(name) && realmOwnsGlobal(name);
  const bound = new Set([...names, ...lexical, REALM_CODE, "arguments", ...PARAMETERS]);
  const binds = (name: string): boolean => !exact || bound.has(name);
  return { has: (name) => binds(name) || isReplaced(name), binds, lexical, inherited };
}

/** The literal member names that `script` writes, deletes or defines on any object, and those on a `prototype`. */
function storedMembers(script: ts.SourceFile) {
  const [stored, inherited] = [new Set<string>(), new Set<string>()];
  const note = (object: ts.Expression, name: string | undefined): void => {
    if (name === undefined) return;
    stored.add(name);
    if (isMember(object) && literalFieldName(object) === "prototype") inherited.add(name);
  };
  const visit = (node: ts.Node): void => {
    if (isMember(node) && (isStoreTarget(node) || isDeleteOperand(node))) note(node.expression, literalFieldName(node));
    // `Object.defineProperty(object, "name", …)` and its like in `Reflect`.
    if (ts.isCallExpression(node)) {
      const [object, key] = node.arguments;
      if (object && key && ts.isStringLiteralLike(key)) note(object, key.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(script);
  return { stored, inherited };
}

const isMember = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/** The text of `node`, where each of `reads` under it is the global object's property, the stop where it has none. */
function withReads(file: ts.SourceFile, node: ts.Node, reads: readonly ts.Identifier[]): string {
  let [text, at] = ["", node.getStart(file)];
  for (const read of reads) {
    const start = read.getStart(file);
    if (start < at || read.end > node.end) continue;
    text += `${file.text.slice(at, start)}(${JSON.stringify(read.text)} in globalThis ? globalThis.${read.text} : ${STOP})`;
    at = read.end;
  }
  return text + file.text.slice(at, node.end);
}
