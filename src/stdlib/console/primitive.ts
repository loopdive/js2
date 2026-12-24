// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) A primitive value inside an object. */
import { LINE } from "./layout.js";
import { more, quoteText } from "./text.js";

const MAX_TEXT = 10000;

export const numberText = (value: number): string => (value === 0 && 1 / value < 0 ? "-0" : String(value));

/** One quoted text per line of `text`. */
function longText(text: string, indentation: number): string {
  const lines: string[] = [];
  for (let start = 0; start < text.length; ) {
    const end = text.indexOf("\n", start) + 1 || text.length;
    lines.push(quoteText(text.slice(start, end)));
    start = end;
  }
  return lines.join(` +\n${" ".repeat(indentation + 2)}`);
}

export function primitiveText(value: unknown, indentation = 0): string {
  switch (typeof value) {
    case "string": {
      const shown = value.slice(0, MAX_TEXT);
      const rest = value.length > MAX_TEXT ? `... ${more(value.length - MAX_TEXT, "character")}` : "";
      const isLong = shown.length > 16 && shown.length > LINE - indentation - 4;
      return (isLong ? longText(shown, indentation) : quoteText(shown)) + rest;
    }
    case "number":
      return numberText(value);
    case "bigint":
      return `${value}n`;
    default:
      return String(value);
  }
}
