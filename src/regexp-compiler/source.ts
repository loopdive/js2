// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * EscapeRegExpPattern (ECMA-262 §22.2.6.13.1), used for statically known
 * standalone patterns. Runtime-compiled patterns carry their source string
 * directly and normalize the empty source to `(?:)`. The escaped static form must let
 * `"/" + escaped + "/" + flags` reparse as an equivalent
 * RegularExpressionLiteral:
 * - empty pattern → `"(?:)"` (a bare `//` would lex as a comment);
 * - unescaped `/` outside a class → `\/` (escaped or in-class occurrences
 *   already reparse);
 * - LineTerminators → their escape sequences (they can enter via
 *   `new RegExp("\n")` and would terminate the literal otherwise).
 */
export function escapeRegExpPattern(pattern: string): string {
  if (pattern === "") return "(?:)";
  let out = "";
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "\\") {
      const next = i + 1 < pattern.length ? pattern[i + 1]! : null;
      if (next === null) {
        // Trailing lone backslash (compilePattern rejects this earlier).
        out += ch;
        continue;
      }
      // Escaped pair passes through verbatim, unless the escaped char is a
      // LineTerminator (e.g. new RegExp("\\\n")), which still needs the
      // escape-sequence spelling to survive re-lexing.
      if (next === "\n") out += "\\n";
      else if (next === "\r") out += "\\r";
      else if (next === "\u2028") out += "\\u2028";
      else if (next === "\u2029") out += "\\u2029";
      else out += ch + next;
      i++;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    if (ch === "/" && !inClass) out += "\\/";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\u2028") out += "\\u2028";
    else if (ch === "\u2029") out += "\\u2029";
    else out += ch;
  }
  return out;
}
