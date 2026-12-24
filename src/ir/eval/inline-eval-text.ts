// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A literal eval text written into its caller. PerformEval (§19.2.1.1) runs the text of `eval("…")` in the scopes
 * around the call, and an expression or an arrow function called at that place sees the same scopes, `this`,
 * `arguments`, `super` and `new.target`:
 *
 * - expressions only: `eval("a; b")` is `(0, a, b)`;
 * - statements: `eval("if (a) b")` is `(() => { …; return completion; })()` (`eval-completion.ts`).
 *
 * What an arrow function does not give is the caller's variable environment, in which a sloppy text declares its
 * `var`s and functions: `eval-name-places.ts` says where each of them lives instead.
 * An indirect eval runs in the global scope, so its text is taken only where no name of it means another binding at the
 * call.
 */
import { ts } from "../../ts-api.js";
import {
  collectPatternBindingNames,
  isInitializedAt,
  lexicalVariableDeclarationOf,
  namesBeforeScript,
} from "../analysis/ast-scope.js";
import { precedingStringBinding } from "../analysis/first-evaluation.js";
import { hasScriptOnlyEarlyError } from "../../frontend/eval/script.js";
import { identifierWritesOf } from "../../shared/binding-writes.js";
import { isStrictContext } from "../../shared/is-strict-function.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { insertion, type TextEdit } from "../../shared/written-over-source.js";
import { completionEdits, holdsOnlyExpressions } from "./eval-completion.js";
import { declarationEdits } from "./eval-declaration-edits.js";
import { heldString, placeNames, textMayName } from "./eval-name-places.js";
import { builtInEvalCapture, guardedEvalCall } from "./guarded-eval-call.js";
import { discardsValue, type LiteralEvalSite, literalEvalSite } from "./literal-eval-site.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** What the caller knows of the program the evals run in. */
export interface InlineEvalFacts {
  /** The callee names the global `eval`, which no code that the source spells replaces. */
  readonly isBuiltinEval: (callee: ts.Identifier) => boolean;
  /** Code may enumerate the global object or read a member of it that the source does not spell. */
  readonly observesGlobalObject: boolean;
  /** Code may replace it by a key that the source does not spell. */
  readonly mayReplaceEval: boolean;
}

/** The edits that write every literal eval of `file` that can run in its caller there. */
export function inlinedEvalEdits(file: ts.SourceFile, facts: InlineEvalFacts): readonly TextEdit[] {
  const edits: TextEdit[] = [];
  // The names the rewrite makes are no names of the program.
  if (!file.text.includes("eval") || file.text.includes(WRITTEN_NAME_PREFIX)) return edits;
  const fresh: FreshNames = new Map();
  const visit = (node: ts.Node): void => {
    const text = ts.isCallExpression(node) ? writtenCall(node) : undefined;
    if (text === undefined) {
      ts.forEachChild(node, visit);
      return;
    }
    const pos = node.getStart(file);
    // The call starts with a name, so a line break before it may end a statement. A parenthesis would continue it.
    const starts = ts.findAncestor(node, ts.isExpressionStatement)?.getStart(file) === pos;
    edits.push({ pos, end: node.end, text: starts ? `0, ${text}` : text });
  };
  const writtenCall = (call: ts.CallExpression): string | undefined => {
    const inlined = inlinedText(call, facts, fresh);
    if (!inlined || !facts.mayReplaceEval) return inlined?.text;
    return guardedEvalCall(call, inlined.text, inlined.declaresInCaller);
  };
  visit(file);
  if (facts.mayReplaceEval && edits.length > 0) edits.unshift(builtInEvalCapture(file));
  // Each function's fresh `var`s stand at the end of its body: nothing reads them before their eval.
  for (const [body, names] of fresh) edits.push(insertion(body.end - 1, `\nvar ${[...names].join(", ")};`));
  return edits;
}

/** The `var`s that the evals written so far gave a function body. */
type FreshNames = Map<ts.Node, Set<string>>;

const NONE: ReadonlySet<string> = new Set();

interface InlinedText {
  /** The expression in place of the call. */
  readonly text: string;
  /** The text's `var`s are the caller's. */
  readonly declaresInCaller: boolean;
}

/** What runs in place of `call`. `fresh` gains the declarations its caller needs. */
function inlinedText(call: ts.CallExpression, facts: InlineEvalFacts, fresh: FreshNames): InlinedText | undefined {
  const site = literalEvalSite(call, (name) => heldText(name, call));
  if (!site || site.mayThrow || !facts.isBuiltinEval(site.callee)) return undefined;
  const { script } = site;
  if (hasScriptOnlyEarlyError(script.sourceFile) || hasOtherMeaningInCaller(script.sourceFile)) return undefined;
  if (!site.direct && !meansTheSameAtCall(call, site, fresh)) return undefined;
  if (namesLaterParameter(call, site.text)) return undefined;
  const body = site.direct ? callerBody(call) : undefined;
  const places = placeNames(call, site, (body && fresh.get(body)) ?? NONE, facts.observesGlobalObject);
  if (!places) return undefined;
  if (holdsOnlyExpressions(script) && !script.bodyIsStrict) {
    const values = script.statements.map((statement) => (statement as ts.ExpressionStatement).expression);
    const text = `(0, ${values.map((value) => `${value.getText(script.sourceFile)}\n`).join(", ")})`;
    return { text, declaresInCaller: false };
  }
  const declarations = declarationEdits(script, places, callerBody(call) ? "globalThis" : "this");
  if (!declarations) return undefined;
  const freshNames = [...places].filter(([, place]) => place === "fresh").map(([name]) => name);
  if (freshNames.length > 0) fresh.set(body!, new Set([...(fresh.get(body!) ?? NONE), ...freshNames]));
  const text = `(() => {${completionEdits(script, !discardsValue(call), declarations)}\n})()`;
  return { text, declaresInCaller: freshNames.length > 0 };
}

/** What the text's place gives another meaning: `await` and `yield`, a further eval. This rewrite takes the made names. */
const hasOtherMeaningInCaller = (node: ts.Node): boolean =>
  (ts.isIdentifier(node) && (/^(?:await|yield|eval)$/.test(node.text) || node.text.startsWith(WRITTEN_NAME_PREFIX))) ||
  ((ts.isYieldExpression(node) || (ts.isForOfStatement(node) && !!node.awaitModifier)) &&
    !ts.findAncestor(node, ts.isFunctionLike)) ||
  ts.forEachChild(node, hasOtherMeaningInCaller) === true;

/** The body of the function whose variable environment holds the call; undefined at script level. */
const callerBody = (call: ts.Node): ts.Node | undefined => ts.findAncestor(call, opensVarScope)?.body;

/** A default value reads its own parameter, and those after it, in their TDZ: no such read has a lowering. */
function namesLaterParameter(call: ts.Node, text: string): boolean {
  const parameter = ts.findAncestor(call, ts.isParameter);
  if (!parameter) return false;
  const { parameters } = parameter.parent;
  return parameters
    .slice(parameters.indexOf(parameter))
    .some(({ name }) => [...collectPatternBindingNames(name)].some((bound) => textMayName(text, bound)));
}

/** The string `name` holds at `call`: of a `let` or `const` nothing stores into, or of a script's first `var`s. */
function heldText(name: ts.Identifier, call: ts.CallExpression): string | undefined {
  const declaration = lexicalVariableDeclarationOf(name);
  if (!declaration) return precedingStringBinding(name, call);
  if (!isInitializedAt(declaration, name) || mayStoreInto(name.getSourceFile(), name.text)) return undefined;
  return declaration.initializer && constantStringValue(declaration.initializer);
}

/** Whether code under `node`, a string it may run as code included, may store into a variable `name`. */
function mayStoreInto(node: ts.Node, name: string): boolean {
  const text = heldString(node);
  if (text !== undefined) return textMayName(text, name);
  if (identifierWritesOf(node).some(({ target }) => target.text === name)) return true;
  return ts.forEachChild(node, (child) => mayStoreInto(child, name)) === true;
}

/** An indirect eval's text, sloppy unless it says otherwise, reads and binds in the global scope with the global `this`. */
function meansTheSameAtCall(call: ts.CallExpression, { script }: LiteralEvalSite, fresh: FreshNames): boolean {
  if (isStrictContext(call) && !script.bodyIsStrict) return false;
  const between = new Set(namesBeforeScript(call));
  for (let body = callerBody(call); body; body = callerBody(body.parent.parent)) {
    between.add("arguments");
    for (const name of fresh.get(body) ?? NONE) between.add(name);
  }
  const differs = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && between.has(node.text)) ||
    (callerBody(call) && node.kind === ts.SyntaxKind.ThisKeyword) ||
    ts.forEachChild(node, differs) === true;
  return !ts.isExternalModule(call.getSourceFile()) && !differs(script.sourceFile);
}
