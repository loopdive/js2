// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Splits the text form of LLVM's IR into its smallest parts. */

export type TokenKind = "local" | "global" | "word" | "number" | "text" | "sign" | "end";

export interface Token {
  readonly kind: TokenKind;
  /** Without the `%` or `@` of a name, and without the quotes of a string. */
  readonly text: string;
  readonly line: number;
}

export class LlvmTextError extends Error {
  constructor(message: string, line: number) {
    super(`LLVM text, line ${line}: ${message}`);
    this.name = "LlvmTextError";
  }
}

const NAME = String.raw`"(?:[^"])*"|[-\w$.]+`;
const TOKEN = new RegExp(
  [
    String.raw`(?<space>[ \t\r]+|;[^\n]*)`,
    String.raw`(?<newline>\n)`,
    `%(?<local>${NAME})`,
    `@(?<global>${NAME})`,
    String.raw`c?"(?<text>[^"]*)"`,
    String.raw`(?<number>-?\d+\.\d+(?:[eE][-+]?\d+)?|0x[KLMHR]?[\dA-F]+|-?\d+(?![\w$.]))`,
    String.raw`(?<word>[!#]?[-\w$.]+)`,
    String.raw`(?<sign>\.\.\.|[()[\]{}<>,=*!:|])`,
  ].join("|"),
  "gy",
);

const isKind = (kind: string): kind is TokenKind => kind !== "space" && kind !== "newline";

export function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  let line = 1;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const start = TOKEN.lastIndex;
    const groups = TOKEN.exec(text)?.groups;
    if (!groups) throw new LlvmTextError(`cannot read ${text.slice(start, start + 20)}`, line);
    const [kind, found] = Object.entries(groups).find(([, value]) => value !== undefined)!;
    if (kind === "newline") line++;
    else if (isKind(kind)) tokens.push({ kind, text: kind === "text" ? found : found.replace(/^"|"$/g, ""), line });
  }
  tokens.push({ kind: "end", text: "", line });
  return tokens;
}
