// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9741) TypeScript's library declares global type aliases: `PropertyKey`, `Record`, `Partial`. JavaScript has none, but
 * a Script's `class Record {}` conflicts with the alias, and the checker then finds no value by that name.
 */

import { ts } from "../ts-api.js";

/** A match in a comment, a text or a function renames an alias that no JavaScript names. */
const DECLARED_CLASS = /\bclass\s+([A-Za-z_$][\w$]*)/g;
const TYPE_ALIAS = /^\s*(?:declare\s+)?type\s+(\w+)/gm;

const namesIn = (text: string, pattern: RegExp): Set<string> =>
  new Set([...text.matchAll(pattern)].map(([, name]) => name!));

const ALIASES = new Map<string, ReadonlySet<string>>();

/**
 * The aliases of the library `libName` whose names a class of `files`, by their names, may have. A program with a file
 * that is not JavaScript may name the types itself: none.
 */
export function shadowedLibTypes(
  files: ReadonlyMap<string, string>,
  kindOf: (fileName: string) => ts.ScriptKind | undefined,
  libName: string,
  textOf: (libName: string) => string | undefined,
): readonly string[] {
  if (![...files.keys()].every((name) => kindOf(name) === ts.ScriptKind.JS)) return [];
  const declared = [...new Set([...files.values()].flatMap((text) => [...namesIn(text, DECLARED_CLASS)]))];
  if (declared.length === 0) return [];
  const aliases = ALIASES.get(libName) ?? namesIn(textOf(libName) ?? "", TYPE_ALIAS);
  ALIASES.set(libName, aliases);
  return declared.filter((name) => aliases.has(name)).sort();
}

/** The library's text with each of these aliases under another name of the same length, which no place of it moves. */
export function withoutLibTypes(text: string, names: readonly string[]): string {
  return names.length === 0
    ? text
    : text.replace(new RegExp(`\\b(?:${names.join("|")})\\b`, "g"), (name) => `${name.slice(0, -1)}$`);
}
