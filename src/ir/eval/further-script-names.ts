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

export const lexicalNames = (script: ts.SourceFile): readonly string[] =>
  scriptGlobalLexicalNames(script).map((name) => name.text);

/** The Script of a call that runs one, where its text is a constant. */
export function furtherScriptSite(call: ts.CallExpression): EvalTextSite | undefined {
  const text = call.arguments.length === 1 ? constantStringValue(call.arguments[0]!) : undefined;
  return text === undefined ? undefined : evalTextSite(call, false, text);
}

type RunsScript = (call: ts.CallExpression) => boolean;

const byFile = new WeakMap<ts.SourceFile, { readonly runsScript: RunsScript; readonly names: ReadonlySet<string> }>();

/** The lexical names of the constant texts of the calls in `file` that `runsScript` says run a further Script. */
export function furtherScriptLexicalNames(file: ts.SourceFile, runsScript: RunsScript): ReadonlySet<string> {
  const cached = byFile.get(file);
  if (cached?.runsScript === runsScript) return cached.names;
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    const site = ts.isCallExpression(node) && runsScript(node) ? furtherScriptSite(node) : undefined;
    for (const name of site ? lexicalNames(site.script.sourceFile) : []) names.add(name);
    ts.forEachChild(node, visit);
  };
  if (file.text.includes("evalScript")) visit(file);
  byFile.set(file, { runsScript, names });
  return names;
}
