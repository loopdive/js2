// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { JsonParseBindings } from "./json-parse-bodies.js";

export const JSON_PARSE_ERRORS = {
  end: "Unexpected end of JSON input",
  token: "Unexpected token in JSON",
  number: "Unexpected number in JSON",
  colon: "Expected ':' after property name in JSON",
  objectSeparator: "Expected ',' or '}' after property value in JSON",
  arraySeparator: "Expected ',' or ']' after array element in JSON",
  unicode: "Bad Unicode escape in JSON",
  unterminated: "Unterminated string in JSON",
  control: "Bad control character in string literal in JSON",
  trailing: "Unexpected non-whitespace character after JSON",
  escape: "Bad escaped character in JSON",
} as const;

/** In the simple escape branch only quote, slash and backslash represent themselves. */
export function literalEscape(b: JsonParseBindings, index: number): NeutralInstr[] {
  const match = (value: number): NeutralInstr[] => [
    { op: "local.get", index },
    { op: "i32.const", value },
    { op: "i32.eq" },
  ];
  return [
    ...match(34),
    ...match(47),
    { op: "i32.or" },
    ...match(92),
    { op: "i32.or" },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: b.throwSyntaxError(JSON_PARSE_ERRORS.escape) },
    { op: "local.get", index },
  ];
}
