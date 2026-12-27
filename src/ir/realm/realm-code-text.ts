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
import { sourceTextOfTexts } from "../eval/function-kinds.js";
import { declarationOfTexts } from "../eval/function-site-texts.js";
import { CREATE_REALM_ENTRY } from "../program/host-realm-entry.js";
import {
  INVALID_REALM_CODE,
  IS_NO_PROGRAM,
  REALM_CODE,
  REALM_CODE_ARGUMENTS,
  REALM_CODE_COUNT,
  REALM_CODE_PARAMETERS,
  REALM_CODE_STOP,
} from "../program/dynamic-realm-code.js";
import { ts } from "../../ts-api.js";
import { importedModule, moduleCode } from "./realm-module-code.js";
import { makesRealms, SHADOW_REALM } from "./realm-entry.js";
import { evalCode } from "./realm-eval-code.js";
import { freeNames, namesAtItsEnd, type ScriptNames } from "./realm-script-names.js";
import { FUNCTION_HEADS, realmTexts, type FunctionKind, type RealmText } from "./realm-texts.js";

/**
 * `text` parsed as sloppy code, if it is a Script without an early error (`frontend/eval/script.ts`); "error" where it
 * certainly has one, undefined where neither is proven.
 */
type ParseSloppyScript = (text: string) => ts.SourceFile | "error" | undefined;

/** The file that a specifier in the Script names, and its text; undefined where the program has none. */
type FindModule = (specifier: string) => { readonly fileName: string; readonly text: string } | undefined;

/** The Script `text` with the function of the texts it gives other realms; itself where it gives none. */
export function withRealmCode(
  fileName: string,
  text: string,
  parse: ParseSloppyScript,
  findModule: FindModule = () => undefined,
): string {
  const script = scriptWithRealms(fileName, text);
  return script ? withArms(text, armsOf(script, namesAtItsEnd(script), parse, findModule)) : text;
}

/** (#10175) A Script with the function of the texts that the module `text` gives its ShadowRealms; none without any. */
export function realmCodeFile(
  fileName: string,
  text: string,
  parse: ParseSloppyScript,
  findModule: FindModule,
): string | undefined {
  const module = text.includes(SHADOW_REALM) ? scriptWithRealms(fileName, text) : undefined;
  if (!module) return undefined;
  // A module's names are not the global object's, and its texts do not see them.
  const nothing = ts.createSourceFile(fileName, "", ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return realmCodeFunction(armsOf(module, namesAtItsEnd(nothing), parse, findModule));
}

function scriptWithRealms(fileName: string, text: string): ts.SourceFile | undefined {
  if (!text.includes(CREATE_REALM_ENTRY) && !text.includes(SHADOW_REALM)) return undefined;
  const script = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return makesRealms([script]) ? script : undefined;
}

/** The arms of the function for the texts that `source` gives other realms, whose names mean what `bound` says. */
function armsOf(
  source: ts.SourceFile,
  bound: ScriptNames,
  parse: ParseSloppyScript,
  findModule: FindModule,
): readonly string[] {
  const texts = realmTexts(source);
  const arms = new Set<string>();
  // The realm's `eval` runs a Script's text too, and does not see whose it is.
  const ofScripts = new Set(texts.flatMap(({ kind, pieces }) => (kind === "evalScript" ? pieces : [])));
  if (source.text.includes(SHADOW_REALM)) {
    const evaluated = new Set(texts.flatMap(({ kind, pieces }) => (isForEval(kind) ? pieces : [])));
    arms.add(noProgramArm([...evaluated].filter((it) => parse(it) === "error")));
  }
  const imported = texts.flatMap(({ kind, pieces }) => (kind === "importValue" ? pieces.slice(0, 1) : []));
  for (const made of moduleArms(bound, new Set(imported), findModule)) arms.add(made);
  for (const { kind, pieces } of texts) {
    if (kind === "importValue") continue;
    const made = isForEval(kind)
      ? evalArm(bound, pieces, parse, !pieces.some((piece) => ofScripts.has(piece)), texts)
      : functionArm(bound, kind, pieces);
    if (made !== undefined) arms.add(made);
  }
  return [...arms];
}

/** Whether the realm's `eval` takes the text. */
const isForEval = (kind: RealmText["kind"]): kind is "%eval%" | "evalScript" | "evaluate" =>
  kind === "%eval%" || kind === "evalScript" || kind === "evaluate";

/** §19.2.1.1 PerformEval step 2: what is no string is the answer. */
const EVAL_OF_VALUE = `if (kind === "%eval%" && typeof ${REALM_CODE_ARGUMENTS[0]} !== "string") return ${REALM_CODE_ARGUMENTS[0]};`;

const HEAD = `\nfunction ${REALM_CODE}(${REALM_CODE_PARAMETERS.join(", ")}) {\n${EVAL_OF_VALUE}\n`;
const END = `return ${REALM_CODE_STOP};\n}\n`;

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

/** `if` the call is of `kind` with `pieces`, `then`; the second time a stop where it has its meaning only the `once`. */
export function arm(kind: FunctionKind | "%eval%", pieces: readonly string[], then: string, once: boolean): string {
  return `if (${testOf(kind, pieces)}) { ${once ? onlyOnce(JSON.stringify([kind, ...pieces])) : ""}${then} }`;
}

/**
 * Each evaluation of a text has template objects of its own (§13.2.8.4 GetTemplateObject), which this one place of it has
 * not: its second evaluation stops. The function notes the first on itself, which the program cannot reach.
 */
const onlyOnce = (text: string): string => {
  const ran = `${REALM_CODE}[${JSON.stringify(text)}]`;
  return `if (${ran}) ${REALM_CODE_STOP}; ${ran} = true; `;
};

/** What `ShadowRealm.prototype.evaluate` asks of its text before it runs it: whether it is one of `texts`. */
const noProgramArm = (texts: readonly string[]): string => {
  const isOne = texts.map((text) => `${REALM_CODE_ARGUMENTS[0]} === ${JSON.stringify(text)}`).join(" || ");
  return `if (kind === ${JSON.stringify(IS_NO_PROGRAM)}) return ${isOne || "false"};`;
};

/** The arms of the modules `specifiers`: a second name of one file, which a realm runs only once, has none. */
function moduleArms(bound: ScriptNames, specifiers: ReadonlySet<string>, findModule: FindModule): readonly string[] {
  const files = new Set<string>();
  return [...specifiers].flatMap((specifier) => {
    const module = findModule(specifier);
    if (!module || files.has(module.fileName)) return [];
    files.add(module.fileName);
    const code = moduleCode(bound, module.fileName, module.text);
    return code === undefined ? [] : [arm("%eval%", [importedModule(specifier)], code, false)];
  });
}

/** The arm of `pieces` that are no program. */
const throwingArm = (kind: FunctionKind | "%eval%", pieces: readonly string[]): string =>
  arm(kind, pieces, `return ${INVALID_REALM_CODE}();`, false);

export const holdsTaggedTemplate = (node: ts.Node): boolean =>
  ts.isTaggedTemplateExpression(node) || ts.forEachChild(node, holdsTaggedTemplate) === true;

/** §20.2.1.1.1 CreateDynamicFunction of `pieces`, where the function reaches no binding of the program's Script. */
function functionArm(bound: ScriptNames, kind: FunctionKind, pieces: readonly string[]): string | undefined {
  const keyword = FUNCTION_HEADS[kind];
  const made = declarationOfTexts(pieces, keyword);
  if (made === undefined) return undefined;
  if (made === "error") return throwingArm(kind, pieces);
  const file = made.getSourceFile();
  // The function's own name binds in its expression, as CreateDynamicFunction's does not.
  const reachesScript = freeNames(file).some((name) => name.text === "anonymous" || bound.has(name.text));
  // A text with an HTML-like comment was parsed as another.
  const isParsed = file.text === sourceTextOfTexts(pieces, keyword);
  return reachesScript || !isParsed
    ? undefined
    : arm(kind, pieces, `return (${file.text});`, holdsTaggedTemplate(file));
}

/** {@link evalCode} of a call's one argument, one of `texts`; `declares`: no Script's text too. */
function evalArm(
  bound: ScriptNames,
  pieces: readonly string[],
  parse: ParseSloppyScript,
  declares: boolean,
  texts: readonly RealmText[],
): string | undefined {
  const [text] = pieces;
  const file = text === undefined || pieces.length !== 1 ? undefined : parse(text);
  if (file === "error") return throwingArm("%eval%", pieces);
  if (!file) return undefined;
  const isShared = (name: string) => texts.some((other) => other.pieces.some((it) => it !== text && it.includes(name)));
  const made = evalCode(bound, file, declares, {
    isShared,
    isNoProgram: (it) => parse(it) === "error",
    replacesEval: texts.some(({ pieces }) => pieces.some((it) => /\beval\b(?!\s*\()/.test(it))),
  });
  return made && arm("%eval%", pieces, made.code, made.once || holdsTaggedTemplate(file));
}
