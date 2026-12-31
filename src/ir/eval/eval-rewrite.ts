// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The state of one rewrite of a file: what is known of the program, and what the calls written so far need elsewhere. */
import { ts } from "../../ts-api.js";
import type { OptionalVars } from "./optional-vars.js";
import type { ParameterVars } from "./parameter-eval-vars.js";
import type { RunTimeText } from "./run-time-text.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** What the caller knows of the program the evals run in. */
export interface InlineEvalFacts {
  /** No code binds or replaces the global built-in that `name` names. */
  readonly isBuiltin: (name: ts.Identifier) => boolean;
  /** Code may enumerate the global object or read a member of it that the source does not spell. */
  readonly observesGlobalObject: boolean;
  /** Code may replace it by a key that the source does not spell. */
  readonly mayReplaceEval: boolean;
  /** No other script or module of the program runs before the file. */
  readonly isOnlyScript: boolean;
  /** No early error is known of a Script with the text. */
  readonly isValidScript: (text: string) => boolean;
  /** The call has the host run its first argument as a further Script of the realm. */
  readonly runsScript: (call: ts.CallExpression) => boolean;
  /** The host's own `eval` of what such a call passes. Its text is unknown, but none reaches it: the program ends first. */
  readonly isHostsEval: (node: ts.Node) => boolean;
  /** (#10218) How the program runs a text that only run time knows; undefined where it cannot. */
  readonly runTimeText?: RunTimeText;
}

export interface EvalRewrite {
  /** The program's file, which the calls stand in. */
  readonly file: ts.SourceFile;
  readonly facts: InlineEvalFacts;
  /** The names of the script that may hold the global `eval`. */
  readonly holders: ReadonlySet<string>;
  /** What evals in parameters give those of their functions. */
  readonly inParameters: ParameterVars[];
  /** The `var`s each function body gets. */
  readonly fresh: Map<ts.Node, Set<string>>;
  /** The names each function body gets a function for that stores into them (`storeOfBody`). */
  readonly pastWith: Map<ts.Node, Set<string>>;
  /** The `var`s that a function may have; undefined where the code around the evals has no form for them. */
  readonly optional: OptionalVars | undefined;
  /** The function bodies whose `eval` is a `var` that starts as the global one. */
  readonly ownEval: Set<ts.Node>;
  /** The `let`s each statement gets before it. */
  readonly late: Map<ts.Statement, ReadonlySet<string>>;
  /** The calls whose texts have `var`s among those. */
  readonly declaring: Set<ts.CallExpression>;
  /** The declarations the script's start gets, of functions that run in the global scope. */
  readonly atScript: string[];
  /** What each name is that a further Script declares: a script may repeat a `var` alone. */
  readonly byScripts: Map<string, "var" | "lexical">;
  /** The lexical names of every further Script in the file. */
  readonly scriptLets: ReadonlySet<string>;
}

export const newRewrite = (
  file: ts.SourceFile,
  facts: InlineEvalFacts,
  holders: ReadonlySet<string>,
  scriptLets: ReadonlySet<string>,
  optional: OptionalVars | undefined,
): EvalRewrite => ({
  file,
  facts,
  holders,
  inParameters: [],
  fresh: new Map(),
  pastWith: new Map(),
  optional,
  ownEval: new Set(),
  late: new Map(),
  declaring: new Set(),
  atScript: [],
  byScripts: new Map(),
  scriptLets,
});

/** A call of a function at the script's start with the arrow function body `body`. */
export const runAtScriptStart = (rewrite: EvalRewrite, body: string): string =>
  callMadeAtScriptStart(rewrite, `() => ${body}`);

/** A call of the function that `made` answers at the script's start. */
export function callMadeAtScriptStart({ atScript }: EvalRewrite, made: string): string {
  return `${declaredAtScriptStart(atScript, `text_${atScript.length}`, made)}()`;
}

/** The constant `name` that the script's start gets, once, with the value of `made`. */
export function declaredAtScriptStart(atScript: string[], name: string, made: string): string {
  const declaration = `const ${WRITTEN_NAME_PREFIX}${name} = ${made}; `;
  if (!atScript.includes(declaration)) atScript.push(declaration);
  return `${WRITTEN_NAME_PREFIX}${name}`;
}

/** The name that holds what the built-in `path` (`Object.isExtensible`) was before the program's first statement. */
export function heldBuiltin({ atScript }: EvalRewrite, path: string): string {
  const held = `${WRITTEN_NAME_PREFIX}${path.replace(".", "_")}`;
  const declaration = `const ${held} = ${path}; `;
  if (!atScript.includes(declaration)) atScript.push(declaration);
  return held;
}

/** The name of what `value` answers at the script's start, before the program's code; `key` is one per value. */
export function heldAtScriptStart({ atScript }: EvalRewrite, key: string, value: string): string {
  const name = `${WRITTEN_NAME_PREFIX}${key}`;
  const declaration = `const ${name} = ${value}; `;
  if (!atScript.includes(declaration)) atScript.push(declaration);
  return name;
}
