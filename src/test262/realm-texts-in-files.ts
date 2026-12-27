// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) The code of the texts that a program gives other realms, in its files. It is sloppy code, so (#10175) a program
 * whose entry is a module gets one more file for it, a Script that runs before the modules.
 */
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { sloppyScriptOrError } from "../frontend/eval/script.js";
import { realmCodeFile, withRealmCode } from "../ir/realm/realm-code-text.js";
import { REALM_CODE_FILE } from "../shared/contracts/realm-code-file.js";

type Files = Record<string, string>;

/** `files` with the function of the texts that the one named `entryKey` gives other realms; itself without any. */
export function withRealmTexts(
  files: Files,
  entryKey: string,
  importable: ReadonlySet<string>,
  scriptGoal: boolean,
): Files {
  const directory = entryKey.slice(0, entryKey.lastIndexOf("/") + 1);
  const findModule = (specifier: string) => {
    const fileName = normalizeMultiFileName(directory + specifier);
    const file = Object.keys(files).find((name) => normalizeMultiFileName(name) === fileName);
    return file === undefined ? undefined : { fileName, text: files[file]! };
  };
  const entry = files[entryKey]!;
  const holder = scriptGoal ? entryKey : REALM_CODE_FILE;
  const text = (scriptGoal ? withRealmCode : realmCodeFile)(entryKey, entry, sloppyScriptOrError, findModule);
  if (text === undefined || text === files[holder]) return files;
  // What only a ShadowRealm imports is in that text.
  const imports = Object.values(files).some((each) => IMPORT_AT_RUN_TIME.test(each));
  const kept = Object.entries(files).filter(([name]) => imports || !importable.has(normalizeMultiFileName(name)));
  return { ...Object.fromEntries(kept), [holder]: text };
}

/** An `import()` or `import.…` in code or in a text of it, which may load any of the modules. */
const IMPORT_AT_RUN_TIME = /\bimport(?:\s|\/\*[^]*?\*\/|\/\/.*)*[.(]/;

/** The file of `files` that holds that function, or would. */
export const realmCodeHolder = (files: Files, entryKey: string): string =>
  Object.hasOwn(files, REALM_CODE_FILE) ? REALM_CODE_FILE : entryKey;
