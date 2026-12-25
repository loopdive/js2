// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The static half of a literal eval: parsing its Script and the SyntaxErrors PerformEval raises before running it.
 * Pure syntax over a foreign SourceFile; the legacy fold, the runtime-eval provider and the IR read it.
 */
import { ts } from "../typescript.js";
import { evalBodyHasUseStrictDirective } from "../../shared/use-strict-directive.js";
import type { FoldedEvalDeclarationNames } from "../../shared/eval-declaration-names.js";
import { isResourceDeclarationList } from "../../shared/var-declaration-lists.js";
import { identifierWritesOf } from "../../shared/binding-writes.js";
import { isValidRegExpLiteral } from "../../shared/regexp-static.js";
import { privateNameDeclaration, refersToPrivateName } from "../../shared/private-names.js";
import { engineParses } from "./engine-parse.js";
import {
  evalCallerCapabilities,
  SLOPPY_SCRIPT_GOAL,
  staticEarlyError,
  type StaticEarlyErrorGoal,
} from "./early-errors.js";

/**
 * Synthetic file name for the foreign `SourceFile` an eval source is parsed into. Nodes in this file are absent from
 * the enclosing TypeScript Program, so checker queries that require bindings must not run on them.
 */
export const EVAL_SOURCE_FILENAME = "<eval>.ts";

/** A literal eval source parsed as PerformEval parses it (§19.2.1.1 steps 4–11). */
export interface ParsedEvalScript {
  /** Parent pointers are set: nested codegen paths walk upward via `node.parent`. */
  readonly sourceFile: ts.SourceFile;
  /** The Script's statements, without a directive injected for inherited strictness. */
  readonly statements: ts.NodeArray<ts.Statement>;
  readonly bodyIsStrict: boolean;
  /** A direct eval also inherits its caller's strictness; an indirect one does not. */
  readonly evalIsStrict: boolean;
}

/**
 * Parse `source` as PerformEval does (§19.2.1.1 steps 4–11). `inheritedStrict`: the caller's strictness a direct eval
 * inherits, injected as a directive so nested nodes observe it; `callerStrict`: the caller's strictness as the eval's
 * own strictness reads it (legacy infers module strictness for it, not for the directive).
 */
export function parseEvalSource(source: string, inheritedStrict: boolean, callerStrict: boolean): ParsedEvalScript {
  // Foreign eval nodes have no parent chain back to the caller. A directive is
  // equivalent to inherited strictness and lets every nested emitter observe it.
  // A `#!` comment is one only at the start of a text.
  const text = inheritedStrict ? `"use strict";\n${source.replace(/^#!/, "//")}` : source;
  const sourceFile = ts.createSourceFile(EVAL_SOURCE_FILENAME, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  // The synthetic directive is not source text and cannot become a completion value.
  const statements = inheritedStrict
    ? ts.factory.createNodeArray(sourceFile.statements.slice(1))
    : sourceFile.statements;
  const bodyIsStrict = evalBodyHasUseStrictDirective(statements);
  return { sourceFile, statements, bodyIsStrict, evalIsStrict: bodyIsStrict || callerStrict };
}

// A line that may begin, after white space and comments, with Annex B's `-->`. The optional prefix up to a comment's
// end lets a comment opened on an earlier line count as well.
const HTML_CLOSE_COMMENT_LINE = /^(?:.*\*\/)?(?:\s|\/\*.*?\*\/)*-->/;

/**
 * The text may hold an Annex B (B.1.1) HTML-like comment: `<!--` anywhere, or `-->` at the start of a line. TypeScript
 * does not implement them, so it parses `a <!--b` as `a < !(--b)`. A consumer that runs such a text from its parse
 * refuses it. Conservative: an occurrence in a string or a comment counts too, which only refuses.
 */
export function hasHtmlLikeComment(text: string): boolean {
  return (
    text.includes("<!--") || text.split(/\r\n?|[\n\u2028\u2029]/).some((line) => HTML_CLOSE_COMMENT_LINE.test(line))
  );
}

/** A line's start, then white space and `-->`: an HTML close comment (B.1.1) where the line starts in code. */
const HTML_CLOSE_COMMENT_START = /(^|[\n\r\u2028\u2029])([^\S\n\r\u2028\u2029]*)-->/g;

/**
 * (#8141) The text with its Annex B HTML-like comments spelled as `//` comments of the same length, which TypeScript
 * parses as the spec parses the originals: `<!--` anywhere, and `-->` after only white space at the start of a line,
 * the text's own start included when `startsLine`. Only a text that holds no quote, backtick, slash or backslash is
 * rewritten: no string, template, regular expression or comment can then hold one of them or span a line. Undefined
 * for another text with an HTML-like comment; the text itself when it has none.
 */
export function htmlCommentsAsLineComments(text: string, startsLine: boolean): string | undefined {
  if (!hasHtmlLikeComment(text)) return text;
  if (/['"`/\\]/.test(text)) return undefined;
  const lines = startsLine ? text : text.replace(/^[^\n\r\u2028\u2029]*/, "");
  const firstLine = text.slice(0, text.length - lines.length);
  return (firstLine + lines.replace(HTML_CLOSE_COMMENT_START, "$1$2//>")).replace(/<!--/g, "//--");
}

/**
 * (#7487) Whether a Script text has a static SyntaxError: a parse failure or an early error of the shared check. The
 * goal is that of a sloppy global one, such as a dynamic function's assembled declaration, if none is given.
 */
export function scriptHasStaticSyntaxError(sourceFile: ts.SourceFile, goal = SLOPPY_SCRIPT_GOAL): boolean {
  return (
    hasParseDiagnostics(sourceFile) ||
    hasUnfinishedVarList(sourceFile) ||
    staticEarlyError(sourceFile, goal) !== undefined
  );
}

/**
 * An `import` or `export` declaration or `import.meta`, a `return` outside every function of the text, an `await`
 * outside every async one, an invalid regular expression, or (#8591) a `using` declaration no block or function holds
 * (§14.3.1.1): Script early errors
 * the shared check does not report. TypeScript parses all of them and reports them only as semantic diagnostics, which
 * no compile gate refuses. Adding the `return` rule to the shared check would change the legacy fold's output for
 * `eval("return;")` (parse-failure-5.js).
 */
export function hasScriptOnlyEarlyError(sourceFile: ts.SourceFile): boolean {
  const declaresResource = sourceFile.statements.some(
    (statement) => ts.isVariableStatement(statement) && isResourceDeclarationList(statement.declarationList),
  );
  return ts.isExternalModule(sourceFile) || declaresResource || scriptOnlyEarlyError(sourceFile, undefined);
}

/** `async`: undefined at the top level, else whether the nearest enclosing function is async. */
function scriptOnlyEarlyError(node: ts.Node, async: boolean | undefined): boolean {
  if ((ts.isReturnStatement(node) && async === undefined) || (ts.isAwaitExpression(node) && async !== true))
    return true;
  if (ts.isRegularExpressionLiteral(node) && !isValidRegExpLiteral(node.text)) return true;
  const inner = ts.isFunctionLike(node)
    ? (ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Async) !== 0
    : async;
  return ts.forEachChild(node, (child) => scriptOnlyEarlyError(child, inner)) === true;
}

/**
 * A `var`/`let`/`const` list or a class anywhere under `node`, a store into an identifier, or the name `eval`. A text
 * run as a separate script of the program may hold none (#7363 RV7432 B2 fix (b)): a store could rewrite a binding of
 * its caller, and the proofs over a script binding see only the writes in its own file. A store into the text's own
 * parameter or local counts too: no scope walk tells it from a caller binding.
 */
export function bindsOrEvaluates(node: ts.Node): boolean {
  if (
    ts.isVariableDeclarationList(node) ||
    ts.isClassDeclaration(node) ||
    (ts.isIdentifier(node) && node.text === "eval") ||
    identifierWritesOf(node).length > 0
  )
    return true;
  return ts.forEachChild(node, bindsOrEvaluates) === true;
}

/**
 * Octal literals and escapes, and the decimals and escapes like them (`010`, `08`, `"\\010"`, `"\\8"`; §12.9.3, §12.9.4),
 * which TypeScript reports in sloppy code as well.
 */
const LEGACY_OCTAL_CODES = new Set([1121, 1487, 1488, 1489]);

/** Whether the parser reported a syntax error in a foreign Script. */
function hasParseDiagnostics(sourceFile: ts.SourceFile): boolean {
  const diagnostics = parseDiagnostics(sourceFile);
  if (diagnostics.some(({ code }) => !LEGACY_OCTAL_CODES.has(code))) return true;
  return diagnostics.length > 0 && engineParses(sourceFile.text, false) !== true;
}

function parseDiagnostics(sourceFile: ts.SourceFile): readonly ts.Diagnostic[] {
  // `parseDiagnostics` is an internal field on SourceFile.
  return (sourceFile as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
}

/**
 * (#8134) The TypeScript parse diagnostics that are a SyntaxError of the JavaScript text whatever else it holds, by
 * the text's strictness. TypeScript reports some valid JavaScript as a parse error (sloppy `010` or `'\8'`, `this?.#f`,
 * `for ([a = 'x' in {}] of [])`), so a code joins only with a reason: 1109, Expression expected, no production
 * continues at the token; (#8141) 1138, Parameter declaration expected, no FormalParameter starts at the token; 1161, a
 * regular expression literal without its closing slash on the line; (#9075) 1134, Variable declaration expected, no
 * binding starts at the token; 1359, a reserved word where a name stands; 18029, a private name that a `var` declares;
 * 1121, an octal literal, a LegacyOctalIntegerLiteral in strict code (§12.9.3.1). 1127, 1003 and 1005 count by the
 * characters they stand at (`isSyntaxError`).
 */
const SLOPPY_SYNTAX_ERROR_CODES = [1109, 1138, 1161, 1134, 1359, 18029];
const SYNTAX_ERROR_CODES = {
  sloppy: new Set(SLOPPY_SYNTAX_ERROR_CODES),
  strict: new Set([...SLOPPY_SYNTAX_ERROR_CODES, 1121]),
};

/** (#9279) A `#!` after the start of the file, where no token starts with it: the text is invalid whatever follows. */
const MISPLACED_HASHBANG = 18026;
const INVALID_CHARACTER = 1127;
const IDENTIFIER_EXPECTED = 1003;
const TOKEN_EXPECTED = 1005;

/**
 * (#9075) Another token expected, and the text goes on with a name, a semicolon or a slash. A word that is an operator
 * or a keyword in some places, and a text with one of the forms TypeScript reads otherwise (a `for` head's pattern, a
 * `<`, a word that starts a declaration in TypeScript alone), prove nothing.
 */
const goesOnWithoutToken = (text: string, start: number): boolean =>
  /^(?:[;/]|(?!(?:in|of|as|satisfies|instanceof)\b)[A-Za-z_$])/.test(text.slice(start)) &&
  !/<|\b(?:for|let|yield|async|using|static|accessor|get|set|type|interface|namespace|module|declare|abstract|enum)\b/.test(
    text,
  );

/**
 * (#8611) A character no token holds outside literals and comments: by the engine's own tables no identifier part, white
 * space or line terminator, no joiner, and assigned, as a later Unicode version may make an unassigned one an identifier
 * part. ASCII stays out: the parser also reports 1127 for a stray `#` and a `\` that starts no valid escape.
 */
const TOKENLESS_CHARACTER = /^[^\p{ASCII}\p{ID_Continue}\p{White_Space}\p{Cn}\p{Join_Control}\uFEFF]/u;

/** Whether `diagnostic` is a SyntaxError of the JavaScript text for a caller of that strictness. */
function isSyntaxError(sourceFile: ts.SourceFile, diagnostic: ts.Diagnostic, strict: boolean): boolean {
  const { code, start = 0 } = diagnostic;
  const { text } = sourceFile;
  if (code === INVALID_CHARACTER) return TOKENLESS_CHARACTER.test(text.slice(start));
  // No name starts with a digit.
  if (code === IDENTIFIER_EXPECTED) return /^\d/.test(text.slice(start));
  if (code === TOKEN_EXPECTED) return goesOnWithoutToken(text, start);
  return SYNTAX_ERROR_CODES[strict ? "strict" : "sloppy"].has(code);
}

/**
 * (#8134) Whether PerformEval certainly throws a SyntaxError for the text: a proof, where `foldedEvalStaticSyntaxError`
 * is a refusal check that counts every parse diagnostic. The text's TypeScript parse must be its Script's
 * (`parsesAsScript`), and every diagnostic be one (`isSyntaxError`). Without a diagnostic, the shared check's early
 * error decides.
 */
export function evalTextCertainlyThrows(
  call: ts.CallExpression,
  directEval: boolean,
  script: ParsedEvalScript,
): boolean {
  // (#8281) A return outside a function is invalid even in eval called from a function.
  const file = script.sourceFile;
  return (
    certainlyThrows(file, evalEarlyErrorGoal(call, directEval, script)) ||
    (parsesAsScript(file) && !hasParseDiagnostics(file) && hasScriptOnlyEarlyError(file))
  );
}

/**
 * Whether a sloppy global Script text, such as a dynamic function's assembled declaration, certainly has a static
 * SyntaxError: the proof {@link evalTextCertainlyThrows} makes, where {@link scriptHasStaticSyntaxError} is the
 * refusal check.
 */
export function sloppyScriptCertainlyThrows(sourceFile: ts.SourceFile): boolean {
  return certainlyThrows(sourceFile, SLOPPY_SCRIPT_GOAL);
}

function certainlyThrows(sourceFile: ts.SourceFile, goal: StaticEarlyErrorGoal): boolean {
  if (engineProvesError(sourceFile, goal)) return true;
  if (!parsesAsScript(sourceFile)) return false;
  const diagnostics = parseDiagnostics(sourceFile);
  if (diagnostics.length > 0)
    return (
      diagnostics[0]!.code === MISPLACED_HASHBANG ||
      diagnostics.every((diagnostic) => isSyntaxError(sourceFile, diagnostic, goal.strict))
    );
  return hasUnfinishedVarList(sourceFile) || staticEarlyError(sourceFile, goal) !== undefined;
}

/** What an engine of 2022 may not know: decorators, `using`, forms of `import`, groups and the `v` flag of a RegExp. */
const NEWER_SYNTAX = /@|\b(?:using|accessor|import)\b|\(\?[^:=!]|\/[a-z]*v/;

/**
 * The engine that runs the compiler rejects the text, and either TypeScript's parse has an error as well or no syntax is
 * new to the engine: one alone may be wrong about a form the other knows better. The engine does not see what the code
 * around a direct eval allows. A character that Unicode has not assigned yet may become a letter.
 */
const engineProvesError = (sourceFile: ts.SourceFile, goal: StaticEarlyErrorGoal): boolean =>
  !/\p{Cn}/u.test(sourceFile.text) &&
  (!NEWER_SYNTAX.test(sourceFile.text) ||
    scriptHasStaticSyntaxError(sourceFile, goal) ||
    hasScriptOnlyEarlyError(sourceFile)) &&
  !usesCaller(sourceFile, goal) &&
  engineParses(sourceFile.text, goal.strict) === false;

/** Whether the text has a form that only the code around it allows. */
const usesCaller = (sourceFile: ts.SourceFile, { caller }: StaticEarlyErrorGoal): boolean =>
  (caller.superProperty && /\bsuper\b/.test(sourceFile.text)) ||
  refersToPrivateName(sourceFile, (name) => !privateNameDeclaration(name) && caller.declaresPrivateName(name));

/** `var` or `var a,`: TypeScript recovers a missing declarator without a parse diagnostic. */
const hasUnfinishedVarList = (node: ts.Node): boolean =>
  (ts.isVariableDeclarationList(node) && (node.declarations.length === 0 || !!node.declarations.hasTrailingComma)) ||
  ts.forEachChild(node, hasUnfinishedVarList) === true;

/**
 * Where TypeScript's parse of a Script text is known to differ from the spec's, it is not trusted: a text naming
 * `await` (TypeScript parses a top-level `await` as an AwaitExpression, where a Script reads an identifier), one where
 * `async` may be the left operand of `<` (#8611: TypeScript reads `async<a, b>(/x/)` as a generic arrow function), and an
 * identifier that is escaped or not plain ASCII (TypeScript's identifier tables and its rules for escaped keywords are
 * not the engine's).
 */
function parsesAsScript(sourceFile: ts.SourceFile): boolean {
  return !/\bawait\b|\basync\s*[</]/.test(sourceFile.text) && !hasEscapedOrNonAsciiIdentifier(sourceFile);
}

function hasEscapedOrNonAsciiIdentifier(node: ts.Node): boolean {
  if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && !/^#?[\w$]*$/.test(node.getText())) return true;
  return ts.forEachChild(node, hasEscapedOrNonAsciiIdentifier) === true;
}

function evalEarlyErrorGoal(
  call: ts.CallExpression,
  directEval: boolean,
  script: ParsedEvalScript,
): StaticEarlyErrorGoal {
  return { strict: script.evalIsStrict, caller: evalCallerCapabilities(call, directEval) };
}

/**
 * The SyntaxError message PerformEval raises before running the Script, in
 * spec order: a parse failure, a Script early error, then (§19.2.1.3 step 5.a)
 * a VarDeclaredName that collides with a global lexical binding. The last
 * applies only when the eval's VariableEnvironment is the global one, which the
 * caller signals by passing `globalLexicals`. Annex B.3.3 block functions are
 * excluded: a colliding lexical binding cancels their outer var, never throws.
 */
export function foldedEvalStaticSyntaxError(
  call: ts.CallExpression,
  directEval: boolean,
  script: ParsedEvalScript,
  declarationNames: FoldedEvalDeclarationNames,
  globalLexicals: ReadonlySet<string> | undefined,
): string | undefined {
  if (hasParseDiagnostics(script.sourceFile)) return "Invalid eval source";
  // (#5157) §15.1.1 NewTarget / SuperProperty / SuperCall admissibility is a
  // property of the CALL SITE, not of the eval source.
  const earlyError = staticEarlyError(script.sourceFile, evalEarlyErrorGoal(call, directEval, script));
  if (earlyError !== undefined || script.evalIsStrict || globalLexicals === undefined) return earlyError;
  for (const name of declarationNames.varNames) {
    if (globalLexicals.has(name)) return `Identifier '${name}' has already been declared`;
  }
  return undefined;
}
