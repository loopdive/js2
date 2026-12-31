// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10768) Whether a program needs Node's `console` in place of js2's own, which has the methods for lines of text. */
import { CONSOLE_OBJECT } from "../shared/contracts/console-output.js";
import { ts } from "../ts-api.js";
import { globalMember, namesHolding } from "./global-object.js";
import type { NodeImport } from "./module-files.js";

/** The module that the global `console` is. */
export const CONSOLE = "console";

const OWN_METHODS: ReadonlySet<string> = new Set(CONSOLE_OBJECT.identityOnly);

/** Whether `source` names a member of the global `console` that js2's own lacks. */
function namesFurtherMember(source: ts.SourceFile): boolean {
  const names = namesHolding(source, [CONSOLE]);
  const visit = (node: ts.Node): boolean => {
    const member = globalMember(node, names);
    return (member !== undefined && !OWN_METHODS.has(member)) || ts.forEachChild(node, visit) === true;
  };
  return visit(source);
}

/**
 * `imports` without the global `console` where js2's own is enough for all files. One indents what every file prints
 * (`console.group`), so that they all have the same.
 */
export function withConsoleAsNeeded<Import extends NodeImport>(imports: readonly Import[]): readonly Import[] {
  const needsNodes = imports.some(
    ({ id, place, source }) => id === CONSOLE && (typeof place !== "string" || namesFurtherMember(source)),
  );
  return needsNodes ? imports : imports.filter(({ id }) => id !== CONSOLE);
}
