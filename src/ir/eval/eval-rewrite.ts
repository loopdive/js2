// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The state of one rewrite of a file: what is known of the program, and what the calls written so far need elsewhere. */
import { ts } from "../../ts-api.js";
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
  /** The call has the host run its first argument as a further Script of the realm. */
  readonly runsScript: (call: ts.CallExpression) => boolean;
}

export interface EvalRewrite {
  readonly facts: InlineEvalFacts;
  /** The `var`s each function body gets. */
  readonly fresh: Map<ts.Node, Set<string>>;
  /** The calls whose texts have `var`s among those. */
  readonly declaring: Set<ts.CallExpression>;
  /** The declarations the script's start gets, of functions that run in the global scope. */
  readonly atScript: string[];
  /** What each name is that a further Script declares: a script may repeat a `var` alone. */
  readonly byScripts: Map<string, "var" | "lexical">;
}

export const newRewrite = (facts: InlineEvalFacts): EvalRewrite => ({
  facts,
  fresh: new Map(),
  declaring: new Set(),
  atScript: [],
  byScripts: new Map(),
});

/** A call of a function at the script's start with the arrow function body `body`. */
export function runAtScriptStart({ atScript }: EvalRewrite, body: string): string {
  const name = `${WRITTEN_NAME_PREFIX}text_${atScript.length}`;
  atScript.push(`const ${name} = () => ${body}; `);
  return `${name}()`;
}

/** The name that holds what the built-in `path` (`Object.isExtensible`) was before the program's first statement. */
export function heldBuiltin({ atScript }: EvalRewrite, path: string): string {
  const held = `${WRITTEN_NAME_PREFIX}${path.replace(".", "_")}`;
  const declaration = `const ${held} = ${path}; `;
  if (!atScript.includes(declaration)) atScript.push(declaration);
  return held;
}
