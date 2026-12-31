// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// TypeScript's library files, read and bound once. Asks the system for nothing, so that js2 can do it while compiling.
import { bindSourceFile, createSourceFile, keepSourceFiles } from "./compiler.js";
import { TEXTS } from "./texts.js";

/** A path that no program has files at. */
export const LIBRARY_DIRECTORY = "/typescript-library";

/** Of pages in workers and of Windows' script host: few programs name them, and none does both. */
const RARE = /^lib\.(webworker|scripthost)/;
const LATEST = 99;
const FOR_TYPE_ERRORS = 2;

const read = (path, text) =>
  createSourceFile(path, text, { languageVersion: LATEST, jsDocParsingMode: FOR_TYPE_ERRORS }, true);
const files = new Map();
for (const [name, text] of TEXTS) {
  if (RARE.test(name)) continue;
  const path = LIBRARY_DIRECTORY + "/" + name;
  const file = read(path, text);
  bindSourceFile(file, {});
  files.set(path, file);
}
const rare = new Map(
  TEXTS.filter(([name]) => RARE.test(name)).map(([name, text]) => [LIBRARY_DIRECTORY + "/" + name, text]),
);

keepSourceFiles((path, { languageVersion, impliedNodeFormat }) => {
  const file = files.get(path) ?? (rare.has(path) ? read(path, rare.get(path)) : undefined);
  return file && Object.assign(file, { languageVersion, impliedNodeFormat });
});
