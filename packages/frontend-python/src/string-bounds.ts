// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The lexer and the expression parser must agree where the Python in a replacement field ends. */
import { type PythonPosition, invalid, refuse } from "./diagnostics.js";

export const UNTERMINATED_TEXT = "unterminated triple-quoted string literal";

/** In literal text braces are escaped in pairs. A replacement field can reuse the outer quote. */
export function stringEnd(
  source: string,
  start: number,
  quote: string,
  prefix: string,
  position: PythonPosition,
): number {
  const format = prefix.includes("f") || prefix.includes("t");
  for (let at = start; at < source.length; at++) {
    if (source.startsWith(quote, at)) return at;
    const ch = source[at]!;
    if (ch === "\n" && quote.length === 1) break;
    if (ch === "\\") {
      if (format && !prefix.includes("r") && source.startsWith("\\N{", at)) {
        at = source.indexOf("}", at + 3);
        if (at < 0) refuse("malformed named Unicode escape", { position });
      } else if (!format || source[at + 1] !== "{") at++;
    } else if (format && ch === "{") {
      at = source[at + 1] === "{" ? at + 1 : fieldBounds(source, at + 1, position, true, prefix.includes("t")).end;
    }
  }
  if (prefix.includes("t"))
    invalid(quote.length === 3 ? "unterminated triple-quoted t-string literal" : "unterminated t-string literal", {
      position,
    });
  return refuse(quote.length === 3 ? UNTERMINATED_TEXT : "unterminated string literal", { position });
}

/** Ignore delimiters in nested expressions, string literals and comments.
 * str.format fields have no Python code. A # in the format spec is always data. */
function expressionEnd(
  source: string,
  start: number,
  position: PythonPosition,
  python: boolean,
  template: boolean,
): { value: number; display: string } {
  let depth = 0;
  let display = "";
  let from = start;
  for (let at = start; at < source.length; at++) {
    const ch = source[at]!;
    if (!depth && (ch === "}" || ch === ":" || (ch === "!" && source[at + 1] !== "=")))
      return { value: at, display: display + source.slice(from, at) };
    if (
      template &&
      !depth &&
      ch === "=" &&
      source.slice(start, at).trim() &&
      !"<>=!".includes(source[at - 1] ?? " ") &&
      source[at + 1] !== "=" &&
      !/^\s*[!}:]/.test(source.slice(at + 1))
    )
      invalid("t-string: expecting '!', or ':', or '}'", { position });
    if (template && !depth && ch === ";")
      invalid(
        at === start
          ? "t-string: expecting a valid expression after '{'"
          : "t-string: expecting '=', or '!', or ':', or '}'",
        { position },
      );
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (python && ch === "#") {
      display += source.slice(from, at);
      from = at = source.indexOf("\n", at + 1);
      if (at < 0) break;
    } else if (python && (ch === "'" || ch === '"')) {
      if (template && source.indexOf(ch, at + 1) < 0) invalid("t-string: expecting '}'", { position });
      const quote = source.startsWith(ch.repeat(3), at) ? ch.repeat(3) : ch;
      const prefix = /[ftr]{1,2}$/i.exec(source.slice(Math.max(start, at - 2), at))?.[0].toLowerCase() ?? "";
      at = stringEnd(source, at + quote.length, quote, prefix, position) + quote.length - 1;
    }
  }
  if (template) invalid(start >= source.length ? "'{' was never closed" : "t-string: expecting '}'", { position });
  return refuse("f-string: expecting '}'", { position });
}

export function fieldBounds(
  source: string,
  start: number,
  position: PythonPosition,
  python: boolean,
  template = false,
): { value: number; colon: number; end: number; display: string } {
  const { value, display } = expressionEnd(source, start, position, python, template);
  if (template) {
    const expr = display.trim();
    if (!expr || expr.startsWith("="))
      invalid("t-string: valid expression required before '" + (expr[0] ?? source[value]) + "'", { position });
    if (source[value] === ":" && /^lambda\b/.test(expr))
      invalid("t-string: lambda expressions are not allowed without parentheses", { position });
  }
  let colon = value;
  if (source[value] === "!") {
    const conversion = source[value + 1];
    if (!conversion || !"ars".includes(conversion)) {
      if (template)
        invalid(
          !conversion || conversion === "}"
            ? "t-string: missing conversion character"
            : "t-string: invalid conversion character '" + conversion + "': expected 's', 'r', or 'a'",
          { position },
        );
      refuse("invalid conversion character", { position });
    }
    colon += 2;
    if (python) while (/[ \t\r\n\f]/.test(source[colon] ?? "")) colon++;
  }
  if (source[colon] === "}") return { value, display, colon, end: colon };
  if (source[colon] === ":") {
    for (let end = colon + 1; end < source.length; end++) {
      if (source[end] === "}") return { value, display, colon, end };
      if (template && source[end] === "\n")
        invalid("t-string: newlines are not allowed in format specifiers", { position });
      if (source[end] === "{") end = fieldBounds(source, end + 1, position, python, template).end;
    }
  }
  if (template)
    invalid(source[colon] === ":" ? "t-string: expecting '}', or format specs" : "t-string: expecting ':' or '}'", {
      position,
    });
  return refuse("f-string: expecting '}'", { position });
}
