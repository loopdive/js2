// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Script that the test host runs in the realm of the program, written in place of the call that asks for it. */
import { GLOBAL_CONSTANTS } from "../../shared/ambient-intrinsics.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { ts } from "../../ts-api.js";
import { realmGlobalMayHold } from "../program/builtin-prototype-keys.js";
import { ownDescriptor } from "./eval-declaration-edits.js";
import { codeMayName, namedOnlyAfter, makesPropertyOnly, statementRunningOnce } from "./eval-name-places.js";
import { type EvalRewrite, type InlineEvalFacts, heldBuiltin } from "./eval-rewrite.js";
import { ABORT } from "./guarded-eval-call.js";
import { inlinedText, meansTheSameInCaller } from "./inlined-text.js";
import { type EvalTextSite, evalTextSite, rejectsEvalSite } from "./literal-eval-site.js";

/** What the written code holds of the realm. */
const HELD_GLOBALS = ["Object", "SyntaxError", "TypeError"];

/**
 * The run of a further Script (§16.1.6), whose text is constant: that of an indirect eval, except that its global
 * properties are not deletable and that its lexical declarations stay. One that repeats a name of the program's own
 * script is a SyntaxError (§16.1.7 steps 3 and 4).
 */
export function furtherScript(call: ts.CallExpression, rewrite: EvalRewrite): string | undefined {
  const site = scriptSite(call);
  if (!site) return undefined;
  const program = call.getSourceFile();
  const lexical = lexicalNames(site.script.sourceFile);
  const names = scriptGlobalDeclarations(site.script.sourceFile).names;
  const declared = scriptGlobalDeclarations(program);
  const taken = new Set([...declared.names, ...lexicalNames(program)]);
  if (HELD_GLOBALS.some((name) => taken.has(name))) return undefined;
  if (rejectsEvalSite(call, site) || lexical.some((name) => GLOBAL_CONSTANTS.has(name))) return invalidScript(rewrite);
  if (lexical.some((name) => taken.has(name))) return declared.exact ? invalidScript(rewrite) : undefined;
  // A block function whose name the program has as a lexical one declares no `var` (B.3.2.2).
  if (names.some((name) => lexicalNames(program).includes(name))) return undefined;
  // Which of two further Scripts that repeat a lexical name throws depends on the order they run in.
  const { byScripts } = rewrite;
  if (lexical.some((name) => byScripts.has(name)) || names.some((name) => byScripts.get(name) === "lexical"))
    return undefined;
  for (const name of names) byScripts.set(name, "var");
  for (const name of lexical) byScripts.set(name, "lexical");
  return lexical.length > 0 ? lexicalScript(call, site, lexical, rewrite) : inlinedText(call, site, rewrite, "script");
}

function scriptSite(call: ts.CallExpression): EvalTextSite | undefined {
  const text = call.arguments.length === 1 ? constantStringValue(call.arguments[0]!) : undefined;
  return text === undefined ? undefined : evalTextSite(call, false, text);
}

/** The lexical names that the further Scripts of `file` declare. */
export function letsOfScripts(file: ts.SourceFile, { isOnlyScript, runsScript }: InlineEvalFacts): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    const site = ts.isCallExpression(node) && runsScript(node) ? scriptSite(node) : undefined;
    if (site) for (const name of lexicalNames(site.script.sourceFile)) names.add(name);
    ts.forEachChild(node, visit);
  };
  if (isOnlyScript) visit(file);
  return names;
}

const lexicalNames = (script: ts.SourceFile): readonly string[] =>
  scriptGlobalLexicalNames(script).map((name) => name.text);

/** A call that throws the realm's SyntaxError. */
const invalidScript = (rewrite: EvalRewrite): string =>
  `(() => { throw new ${heldBuiltin(rewrite, "SyntaxError")}("Invalid script"); })()`;

/**
 * A Script with lexical declarations. Its SyntaxError for a global property of such a name that is not configurable
 * (HasRestrictedGlobalProperty, §9.1.1.4.14) can be thrown anywhere. Its declarations can only stand among the
 * program's own, where the call is a statement there and no code before it names them; elsewhere the program ends.
 */
function lexicalScript(
  call: ts.CallExpression,
  site: EvalTextSite,
  lexical: readonly string[],
  rewrite: EvalRewrite,
): string {
  const held = (path: string) => heldBuiltin(rewrite, path);
  const restricted = lexical
    .map((name) => `(${ownDescriptor(name, "globalThis", held)})?.configurable === false`)
    .join(" || ");
  const canStand = mayStandInProgram(call, site, lexical, rewrite);
  const checked = `(${restricted} ? ${invalidScript(rewrite)} : ${canStand ? "0" : ABORT})`;
  return canStand ? `${checked};\n${site.text}\n` : checked;
}

function mayStandInProgram(
  call: ts.CallExpression,
  site: EvalTextSite,
  lexical: readonly string[],
  rewrite: EvalRewrite,
): boolean {
  const program = call.getSourceFile();
  const { runsScript, isHostsEval } = rewrite.facts;
  // An `eval` before the Script that only declares the name makes a property, which the binding then hides.
  const passesOver = (node: ts.Node, name: string): boolean =>
    isHostsEval(node) ||
    (ts.isCallExpression(node) &&
      node.end <= call.pos &&
      statementRunningOnce(program, node) !== undefined &&
      makesPropertyOnly(node, name));
  // Whether a text other than a further Script's names `name`: an `eval` may declare it, too.
  const evalNames = (node: ts.Node, name: string): boolean =>
    !(ts.isCallExpression(node) && runsScript(node)) &&
    !passesOver(node, name) &&
    (codeMayName(node, name) || ts.forEachChild(node, (child) => evalNames(child, name)) === true);
  return (
    meansTheSameInCaller(call, site, rewrite) &&
    !site.script.bodyIsStrict &&
    ts.isExpressionStatement(call.parent) &&
    ts.isSourceFile(call.parent.parent) &&
    scriptGlobalDeclarations(site.script.sourceFile).names.length === 0 &&
    lexical.every(
      (name) =>
        !realmGlobalMayHold(name) &&
        namedOnlyAfter(program, call, name, (node) => passesOver(node, name)) &&
        !evalNames(program, name),
    )
  );
}
