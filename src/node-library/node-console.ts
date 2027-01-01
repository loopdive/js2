// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10768) Whether a program needs Node's `console` in place of js2's own, which has the methods for lines of text. */
import type { NodeImport } from "./module-files.js";
import { CONSOLE } from "./module-names.js";
import { globalsAsNeeded, needsObject } from "./needed-globals.js";

/** What js2's own lacks. The last three are the inspector's: Node's answers undefined, where js2's own ends the program. */
const FURTHER_NAMES =
  "Console clear count countReset dir dirxml group groupCollapsed groupEnd table time timeEnd timeLog trace " +
  "profile profileEnd timeStamp";
const FURTHER: ReadonlySet<string> = new Set(FURTHER_NAMES.split(" "));
/** Calls on any object that say enough where the program hands its console on. Maps have `clear`, loggers `trace`. */
const FURTHER_CALL = /\.\s*(?:countReset|dirxml|group|groupCollapsed|groupEnd|table|timeEnd|timeLog)\s*\(/;
/** The same for reads of a property named `console`, as of `{ console }`. */
const FURTHER_OF_PROPERTY = new RegExp(String.raw`\.\s*console\s*\??\.\s*(?:${FURTHER_NAMES.replaceAll(" ", "|")})\b`);
/** A walk over the members of an object that is called a console, as jsdom's `forwardTo(anyConsole)` does. */
const WALKS_MEMBERS =
  /(?:\b(?:keys|values|entries|getOwnProperty\w+|ownKeys|assign)\s*\([^()]*|\b(?:const|let|var)\s+\w+\s+in\s+[\w.]*|\.\.\.[\w.]*)console\s*[,)}]/i;
const NAMING_FURTHER = [FURTHER_CALL, FURTHER_OF_PROPERTY, WALKS_MEMBERS];
const namesFurther = (text: string): boolean => NAMING_FURTHER.some((pattern) => pattern.test(text));

/**
 * `imports` without the global `console` where js2's own is enough for all files. One indents what every file prints
 * (`console.group`), so that they all have the same. A program that puts its own in place keeps it.
 */
export const withConsoleAsNeeded = <Import extends NodeImport>(
  imports: readonly Import[],
  texts: readonly string[],
): readonly Import[] =>
  globalsAsNeeded(imports, CONSOLE, (globals, isImported) =>
    needsObject(CONSOLE, FURTHER, globals, isImported, () => texts.some(namesFurther)),
  );
