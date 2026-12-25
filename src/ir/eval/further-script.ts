// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Script that the test host runs in the realm of the program, written in place of the call that asks for it. */
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { sourceWritesMemberNamed } from "../../shared/intrinsic-prototype-writes.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { ts } from "../../ts-api.js";
import type { EvalRewrite } from "./eval-rewrite.js";
import { inlinedText } from "./inlined-text.js";
import { evalTextSite, rejectsEvalSite } from "./literal-eval-site.js";

/**
 * The run of a further Script (§16.1.6), whose text is constant: that of an indirect eval, except that its global
 * properties are not deletable and that its lexical declarations stay. One that repeats a name of the program's own
 * script is a SyntaxError (§16.1.7 steps 3 and 4), any other has no place here.
 */
export function furtherScript(call: ts.CallExpression, rewrite: EvalRewrite): string | undefined {
  const text = call.arguments.length === 1 ? constantStringValue(call.arguments[0]!) : undefined;
  const site = text === undefined ? undefined : evalTextSite(call, false, text);
  if (!site) return undefined;
  const { sourceFile, statements } = site.script;
  const lexical = scriptGlobalLexicalNames(sourceFile).map((name) => name.text);
  const declared = new Set(scriptGlobalDeclarations(call.getSourceFile()).names);
  if (rejectsEvalSite(call, site) || lexical.some((name) => declared.has(name))) return INVALID_SCRIPT;
  if (lexical.length > 0 || statements.some(ts.isFunctionDeclaration)) return undefined;
  if (["constructor", "defineProperty"].some((asked) => sourceWritesMemberNamed(call.getSourceFile(), asked)))
    return undefined;
  return inlinedText(call, site, rewrite, "script");
}

/** A call that throws the realm's SyntaxError. */
const INVALID_SCRIPT = `(0, eval)("let a, a")`;
