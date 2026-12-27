// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9753) A library that every realm of a program has for itself, such as Intl. It is one more text of the function that
 * holds the code for other realms (`realm-code-text.ts`): compiled once, and run once in each realm, by its own `eval`.
 */
import { ts } from "../../ts-api.js";
import { REALM_CODE } from "../program/dynamic-realm-code.js";
import { CREATE_REALM_ENTRY } from "../program/host-realm-entry.js";
import { testOf, withArms } from "./realm-code-text.js";
import { freeNames, namesAtItsEnd } from "./realm-script-names.js";

/** The kind of a call that gives the realm of the global object `a` the library of every realm, and answers `a`. */
const NEW_REALM = "new realm";

/** A library that each realm of a program has for itself: the code of a function of the one list that they all share. */
export interface EveryRealmLibrary {
  readonly name: string;
  readonly parameter: string;
  readonly code: string;
}

/**
 * (#9753) The Script `text`, which makes realms, with a library in the function, so that it is compiled once and runs
 * once in each realm: in the Script's own at its start, in a new one before the Script has it. None where the Script binds
 * a name that the library reads.
 */
export function withEveryRealmLibrary(
  fileName: string,
  text: string,
  { name, parameter, code }: EveryRealmLibrary,
): string | undefined {
  const script = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const { binds } = namesAtItsEnd(script);
  const library = `(function (${parameter}) {\n"use strict";\n${code}\n})`;
  const read = freeNames(ts.createSourceFile(name, library, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  if (read.some((free) => binds(free.text))) return undefined;
  // What the realm's `eval` is given: a text that no program has, and that would do nothing.
  const key = JSON.stringify(`js2wasm library: ${name}`);
  const run = `eval(${JSON.stringify(key)})`;
  const arms = [
    `if (kind === ${JSON.stringify(NEW_REALM)}) { a.${run}; return a; }`,
    `if (${testOf("%eval%", [key])}) { ${library}(${REALM_CODE}.shared ??= []); return void 0; }`,
  ];
  return withArms(withRuns(script, `globalThis.${run}; `), arms);
}

const isDirective = (statement: ts.Statement): boolean =>
  ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);

/** The text of `script` with `start` before its first statement, whose new realms get their library where they are made. */
function withRuns(script: ts.SourceFile, start: string): string {
  const first = script.statements.find((statement) => !isDirective(statement))!;
  let at = first.getStart(script);
  let text = `${script.text.slice(0, at)}${start}`;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === CREATE_REALM_ENTRY) {
      const made = `${REALM_CODE}(${JSON.stringify(NEW_REALM)}, 1, ${node.getText(script)})`;
      text += `${script.text.slice(at, node.getStart(script))}${made}`;
      at = node.end;
    } else ts.forEachChild(node, visit);
  };
  visit(script);
  return text + script.text.slice(at);
}
