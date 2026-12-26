// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the parser of the engine that runs the compiler says of a Script text. It is asked, and never runs the text. */

/**
 * Whether that engine parses `text`, which starts in strict code where `strict`; undefined where it may not make
 * functions. CreateDynamicFunction (§20.2.1.1.1) parses a body on its own, and every valid Script is a valid body. So a
 * rejected one is no Script, or has syntax that is newer than the engine: a proof only beside a second witness.
 */
export function engineParses(text: string, strict: boolean): boolean | undefined {
  const body = text.replace(/^#!/, "//");
  try {
    new Function(strict ? `"use strict";\n${body}` : body);
    return true;
  } catch (error) {
    return error instanceof SyntaxError ? false : undefined;
  }
}
