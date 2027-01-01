// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The tokens of a C file, before its directives are followed. */
import { CCompileError, type CPosition } from "./diagnostics.js";

export interface Token {
  readonly kind: "name" | "number" | "text" | "character" | "sign" | "end";
  readonly text: string;
  readonly position: CPosition;
  readonly startsLine: boolean;
  /** Whether space comes before it: it separates the name of a macro from its replacement. */
  readonly spaced: boolean;
  /** The macros that it comes from, which are not replaced in it again. */
  readonly from?: ReadonlySet<string>;
}

/** Stands for a backslash at the end of a line, which joins it with the next one. */
const JOINED_LINE = "\uE000";
const TOKENS: readonly (readonly [Token["kind"] | "space", RegExp])[] = [
  ["space", /(?:[ \t\r\n\f\v\uE000]|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/y],
  ["name", /[A-Za-z_$][\w$]*/y],
  ["number", /\.?\d(?:[eEpP][+-]|[\w.])*/y],
  ["text", /"(?:[^"\\\n]|\\[^\n])*"/y],
  ["character", /'(?:[^'\\\n]|\\[^\n])+'/y],
  ["sign", /\.\.\.|<<=|>>=|->|\+\+|--|<<|>>|&&|\|\||##|[-+*\/%&|^<>=!]=|[-+*\/%&|^<>=!~?:;,.(){}[\]#]/y],
];

export function tokensOf(source: string, file: string): Token[] {
  const text = source.replace(/\\\r?\n/g, JOINED_LINE);
  const tokens: Token[] = [];
  let [at, line, lineStart, spaced, startsLine] = [0, 1, 0, false, true];
  while (at < text.length) {
    const position = { file, line, column: at - lineStart + 1 };
    const [kind, found] = tokenAt(text, at) ?? [];
    if (!kind) throw new CCompileError(`the character ${text[at]} is not part of C`, position);
    if (kind === "space") {
      for (let index = at; index < at + found!.length; index++) {
        const character = text[index];
        if (character !== "\n" && character !== JOINED_LINE) continue;
        [line, lineStart] = [line + 1, index + 1];
        startsLine ||= character === "\n";
      }
      spaced = true;
    } else {
      tokens.push({ kind, text: found!.replaceAll(JOINED_LINE, ""), position, startsLine, spaced });
      spaced = startsLine = false;
    }
    at += found!.length;
  }
  return tokens;
}

function tokenAt(text: string, at: number): readonly [Token["kind"] | "space", string] | undefined {
  for (const [kind, form] of TOKENS) {
    form.lastIndex = at;
    const found = form.exec(text);
    if (found) return [kind, found[0]];
  }
  return undefined;
}
