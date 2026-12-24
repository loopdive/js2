// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/**
 * The parse of a user source with each statement once. (#8722) TypeScript parses a module again from its first
 * top-level `await`; where its first parse cut the text into other statements (`await {}; f();`), it appends those that
 * the second parse has already covered.
 */
export function parseUserSource(...args: Parameters<typeof ts.createSourceFile>): ts.SourceFile {
  const source = ts.createSourceFile(...args);
  let end = 0;
  const statements = source.statements.filter((statement) => {
    if (statement.pos < end) return false;
    end = statement.end;
    return true;
  });
  if (statements.length < source.statements.length)
    Object.assign(source, { statements: ts.setTextRange(ts.factory.createNodeArray(statements), source.statements) });
  return source;
}

/** (#8945) The options that parse a source as `version`, where an `export` makes no Module of it. */
export const asScript = (version: ts.ScriptTarget | ts.CreateSourceFileOptions): ts.CreateSourceFileOptions => ({
  ...(typeof version === "object" ? version : { languageVersion: version }),
  setExternalModuleIndicator: () => {},
});
