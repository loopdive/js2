// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/** An escape or a character that may stand in a name; group 1 or 2 holds the digits of an escape. */
const NAME_CHARACTER = /\\u\{([\da-fA-F]+)\}|\\u([\da-fA-F]{4})|[^\0-\x7f]/gu;

/** The letter and the combining mark that stand in for the unknown ones. No keyword holds either. */
const KNOWN_START = 0xaa;
const KNOWN_PART = 0xb7;

/** What a parse reads instead of the text from `start` to `end`, in the same length. */
export interface StandIn {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** `known` in the spelling and the length of `written`, so that every position of the text stays. */
function standIn(written: string, digits: string | undefined, known: number): string {
  if (digits === undefined) return String.fromCharCode(known).repeat(written.length);
  return written.replace(digits, known.toString(16).padStart(digits.length, "0"));
}

/** The characters of `text` that Unicode allows in names and TypeScript's older tables do not know. */
function unknownNameCharacters(text: string): StandIn[] {
  const found: StandIn[] = [];
  for (const match of text.matchAll(NAME_CHARACTER)) {
    const digits = match[1] ?? match[2];
    const code = digits === undefined ? match[0].codePointAt(0)! : Number.parseInt(digits, 16);
    if (code < 0x80 || code > 0x10ffff || ts.isIdentifierPart(code, ts.ScriptTarget.Latest)) continue;
    const character = String.fromCodePoint(code);
    if (!/^\p{ID_Continue}$/u.test(character)) continue;
    const known = /^\p{ID_Start}$/u.test(character) ? KNOWN_START : KNOWN_PART;
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      text: standIn(match[0], digits, known),
    });
  }
  return found;
}

export function replaceAll(text: string, standIns: readonly StandIn[]): string {
  let replaced = "";
  let end = 0;
  for (const each of standIns) {
    replaced += text.slice(end, each.start) + each.text;
    end = each.end;
  }
  return replaced + text.slice(end);
}

/** The name that `written` spells. */
const nameOf = (written: string): string =>
  written.replace(/\\u(?:\{([\da-fA-F]+)\}|([\da-fA-F]{4}))/g, (_, braced, four) =>
    String.fromCodePoint(Number.parseInt(braced ?? four, 16)),
  );

/** Gives the names that hold a stand-in their own spelling back. Returns the stand-ins that are in names. */
function restoreNames(file: ts.SourceFile, text: string, standIns: readonly StandIn[]): StandIn[] {
  const inNames: StandIn[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      const start = node.getStart(file);
      const held = standIns.filter((each) => each.start >= start && each.end <= node.end);
      if (held.length === 0) return;
      inNames.push(...held);
      Object.assign(node, { escapedText: ts.escapeLeadingUnderscores(nameOf(text.slice(start, node.end))) });
    } else ts.forEachChild(node, visit);
  };
  visit(file);
  return inNames;
}

/**
 * `ts.createSourceFile` for a text whose names may hold letters of a Unicode version that is newer than TypeScript's
 * tables (#9192). Those letters are parsed as stand-ins of the same length, so positions hold. The engine that runs
 * the compiler says which letters exist. A stand-in outside a name (a string, a comment) goes back before the parse
 * that counts.
 */
export function parseNewerLetters(...args: Parameters<typeof ts.createSourceFile>): ts.SourceFile {
  const [fileName, text, ...options] = args;
  const parse = (standIns: readonly StandIn[]) => ts.createSourceFile(fileName, replaceAll(text, standIns), ...options);
  const unknown = unknownNameCharacters(text);
  const inNames = unknown.length === 0 ? unknown : restoreNames(parse(unknown), text, unknown);
  const file = parse(inNames);
  if (inNames.length > 0) {
    restoreNames(file, text, inNames);
    file.text = text;
  }
  return file;
}
