// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The lexical names of the further Scripts that the test host runs (`further-script.ts`). A Script's `let` stands among
 * the program's own statements, so before the Script runs, its name means that binding in its TDZ where the realm has
 * a property of the global object: an eval before it declares the name through the global object (`eval-name-places.ts`).
 */
import { constantStringValue } from "../../shared/literal-string-value.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { ts } from "../../ts-api.js";
import { type EvalTextSite, evalTextSite } from "./literal-eval-site.js";
import { textMayName } from "./run-texts.js";

export const lexicalNames = (script: ts.SourceFile): readonly string[] =>
  scriptGlobalLexicalNames(script).map((name) => name.text);

/** The Script of a call that runs one, where its text is a constant. */
export function furtherScriptSite(call: ts.CallExpression): EvalTextSite | undefined {
  const text = call.arguments.length === 1 ? constantStringValue(call.arguments[0]!) : undefined;
  return text === undefined ? undefined : evalTextSite(call, false, text);
}

const byFile = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

/** The lexical names of the constant texts of the calls in `file` that `runsScript` says run a further Script. */
export function furtherScriptLexicalNames(
  file: ts.SourceFile,
  runsScript: (call: ts.CallExpression) => boolean,
): ReadonlySet<string> {
  let names = byFile.get(file);
  if (names) return names;
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    const site = ts.isCallExpression(node) && runsScript(node) ? furtherScriptSite(node) : undefined;
    for (const name of site ? lexicalNames(site.script.sourceFile) : []) found.add(name);
    ts.forEachChild(node, visit);
  };
  if (file.text.includes("evalScript")) visit(file);
  byFile.set(file, (names = found));
  return names;
}

/** Whether the code of `text` names `name` nowhere but where `isDeclaration` says it declares it. */
export function namesOnlyInDeclarations(
  text: ts.SourceFile,
  name: string,
  isDeclaration: (node: ts.Identifier) => boolean,
): boolean {
  const uses = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name && !isDeclaration(node)) || ts.forEachChild(node, uses) === true;
  return !uses(text);
}

/** `x` in `var x;`. */
export const isBareDeclaration = ({ parent }: ts.Identifier): boolean =>
  ts.isVariableDeclaration(parent) && !parent.initializer && ts.isVariableStatement(parent.parent.parent);

/** `x` in `var x;` or `function x() {}`: a declaration whose name no code of the text reads or stores into. */
const declaresWithoutUse = (node: ts.Identifier): boolean =>
  isBareDeclaration(node) || (ts.isFunctionDeclaration(node.parent) && node.parent.name === node);

/** Whether the text of `site` names `name` only in such declarations, and runs no eval of its own that may name it. */
export const declaresOnly = (site: EvalTextSite | undefined, name: string): boolean =>
  site !== undefined &&
  !textMayName(site.text, "eval") &&
  namesOnlyInDeclarations(site.script.sourceFile, name, declaresWithoutUse);
