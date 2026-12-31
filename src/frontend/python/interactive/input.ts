// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** When what somebody types is a whole command. */
import { PythonCompileError } from "../diagnostics.js";
import { type Token, tokenize, UNTERMINATED_TEXT } from "../tokens.js";

const WITH_BLOCK: ReadonlySet<string> = new Set(["@", "class", "def", "for", "if", "try", "while", "with"]);

/** Whether Python waits for another line behind `text`: it is in the middle of a statement, or of one with a block. */
export function needsMore(text: string): boolean {
  if (/\\\n?$/.test(text)) return true;
  let tokens: readonly Token[];
  try {
    tokens = tokenize(text);
  } catch (error) {
    if (error instanceof PythonCompileError) return error.detail === UNTERMINATED_TEXT;
    throw error;
  }
  const operators = tokens.filter(({ kind }) => kind === "operator");
  const count = (brackets: string): number => operators.filter((token) => brackets.includes(token.text)).length;
  if (count("([{") > count(")]}")) return true;
  // A blank line ends a block.
  return WITH_BLOCK.has(tokens[0]!.text) && !/\n[ \t]*\n?$/.test(text);
}

/** Whether Python waits for another line behind several lines, which can be several commands. */
export function isOpen(text: string): boolean {
  let command: string | undefined;
  for (const line of text.split("\n")) {
    command = command === undefined ? line : `${command}\n${line}`;
    if (!needsMore(command)) command = undefined;
  }
  return command !== undefined;
}
