// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#11089) What is wrong in a text that JSON.parse refuses (ECMA-262 §25.5.1), in the words of V8, which programs read:
 * ajv takes the position out of them. The parser only knows that a text is wrong; this reads it again from its start to
 * the first fault, so that no correct text pays for it.
 */
import {
  INT32,
  TEXT,
  TEXT_BUFFER,
  type LibraryFunction,
  type LibrarySignature,
  type TextTable,
} from "../library-function.js";
import { code, TEXT_COPY, TEXT_GET, TEXT_NEW, TEXT_NUMBER, TEXT_OF, TEXT_SET } from "../text.js";

const IN_JSON = " in JSON";
/** V8 takes these for values that a program turned into a text by mistake, and names no token of them. */
const NO_TOKEN_OF = ["NaN", "Infinity", "undefined", "[object Object]"] as const;
/** What the function below writes. A fault is the number of its text. */
const PIECES = [
  "Unexpected end of JSON input",
  "Unexpected token '",
  `Unexpected number${IN_JSON}`,
  `Unexpected string${IN_JSON}`,
  `Expected property name or '}'${IN_JSON}`,
  `Expected double-quoted property name${IN_JSON}`,
  `Expected ':' after property name${IN_JSON}`,
  `Expected ',' or '}' after property value${IN_JSON}`,
  `Expected ',' or ']' after array element${IN_JSON}`,
  `Unterminated string${IN_JSON}`,
  `Bad control character in string literal${IN_JSON}`,
  `Bad escaped character${IN_JSON}`,
  `Bad Unicode escape${IN_JSON}`,
  `No number after minus sign${IN_JSON}`,
  `Unterminated fractional number${IN_JSON}`,
  `Exponent part is missing a number${IN_JSON}`,
  "Unexpected non-whitespace character after JSON",
  " at position ",
  " (line ",
  " column ",
  ")",
  "', ",
  '..."',
  '"',
  '"...',
  " is not valid JSON",
  ...NO_TOKEN_OF,
  "true",
  "false",
  "null",
] as const;
type Piece = (typeof PIECES)[number];
/** Each piece with a unit of 0 before and behind it, so that none begins at 0. */
const UNITS = `\0${PIECES.join("\0")}\0`;
/** Where a piece begins in the table: the number of a fault in the sources. */
const piece = (text: Piece): number => UNITS.indexOf(`\0${text}\0`) + 1;
type Fault<P> = P extends `${infer Name}${typeof IN_JSON}` ? Name : never;
const fault = (name: Fault<Piece>): number => piece(`${name}${IN_JSON}`);

const PIECE_UNITS: TextTable = {
  name: "Json_pieceUnit",
  params: [INT32],
  result: INT32,
  units: UNITS,
};

/** Whether the unit `name` is a digit. */
const isDigit = (name: string): string => `(${name} >= ${code("0")} && ${name} <= ${code("9")})`;
const startsNumber = (name: string): string => `(${name} === ${code("-")} || ${isDigit(name)})`;

const helper = (
  signature: Omit<LibrarySignature, "params"> & { readonly params: string },
  callees: LibraryFunction["callees"],
  source: string,
): LibraryFunction => ({
  ...signature,
  // `t` is the buffer of a text, `i` an integer.
  params: [...signature.params].map((type) => (type === "t" ? TEXT_BUFFER : INT32)),
  callees,
  source,
});

/** The unit at `index`, or -1 behind the end. */
const UNIT = helper(
  { name: "Json_unit", params: "tii", result: INT32 },
  [TEXT_GET],
  `
export function Json_unit(data: unknown, index: number, end: number): number {
  return index < end ? Text_get(data, index) : -1;
}
`,
);

/** The first index from `start` on without white space. */
const SKIP_SPACE = helper(
  { name: "Json_skipSpace", params: "tii", result: INT32 },
  [UNIT],
  `
export function Json_skipSpace(data: unknown, start: number, end: number): number {
  let at = start | 0;
  while (true) {
    const unit = Json_unit(data, at, end) | 0;
    if (unit !== 32 && unit !== 9 && unit !== 10 && unit !== 13) return at;
    at = (at + 1) | 0;
  }
}
`,
);

/** The end of the digits at `start`, of which there has to be one: without it `missing` is the fault. */
const SKIP_DIGITS = helper(
  { name: "Json_skipDigits", params: "ttiii", result: INT32 },
  [UNIT, TEXT_SET],
  `
export function Json_skipDigits(state: unknown, data: unknown, start: number, end: number, missing: number): number {
  let at = start | 0;
  while (true) {
    const unit = Json_unit(data, at, end) | 0;
    if (!${isDigit("unit")}) {
      if (at === start) Text_set(state, 0, missing);
      return at;
    }
    at = (at + 1) | 0;
  }
}
`,
);

/** The end of the string that begins at `start`, or its fault. */
const SKIP_STRING = helper(
  { name: "Json_skipString", params: "ttii", result: INT32 },
  [UNIT, TEXT_SET],
  `
export function Json_skipString(state: unknown, data: unknown, start: number, end: number): number {
  let at = start | 0;
  while (true) {
    at = (at + 1) | 0;
    let unit = Json_unit(data, at, end) | 0;
    if (unit === ${code('"')}) return at + 1;
    if (unit < 32) {
      Text_set(state, 0, unit < 0 ? ${fault("Unterminated string")} : ${fault("Bad control character in string literal")});
      return at;
    }
    if (unit === ${code("\\")}) {
      at = (at + 1) | 0;
      unit = Json_unit(data, at, end) | 0;
      if (unit === ${code("u")}) {
        let digits = 4;
        while (digits > 0) {
          at = (at + 1) | 0;
          const digit = Json_unit(data, at, end) | 0;
          const letter = digit | 32;
          if (!${isDigit("digit")} && (letter < ${code("a")} || letter > ${code("f")})) {
            Text_set(state, 0, ${fault("Bad Unicode escape")});
            return at;
          }
          digits = (digits - 1) | 0;
        }
      } else if (
${[...'"\\/bfnrt'].map((unit) => `        unit !== ${code(unit)}`).join(" &&\n")}
      ) {
        Text_set(state, 0, unit < 0 ? ${piece("Unexpected end of JSON input")} : ${fault("Bad escaped character")});
        return at;
      }
    }
  }
}
`,
);

/** The end of the number that begins at `start`, or its fault. */
const SKIP_NUMBER = helper(
  { name: "Json_skipNumber", params: "ttii", result: INT32 },
  [SKIP_DIGITS, TEXT_GET, TEXT_SET, UNIT],
  `
export function Json_skipNumber(state: unknown, data: unknown, start: number, end: number): number {
  let at = Json_unit(data, start, end) === ${code("-")} ? (start + 1) | 0 : start | 0;
  if (Json_unit(data, at, end) === ${code("0")}) {
    at = (at + 1) | 0;
    const next = Json_unit(data, at, end) | 0;
    if ${isDigit("next")} Text_set(state, 0, ${piece("Unexpected token '")});
  } else at = Json_skipDigits(state, data, at, end, ${fault("No number after minus sign")}) | 0;
  if (Text_get(state, 0) === 0 && Json_unit(data, at, end) === ${code(".")})
    at = Json_skipDigits(state, data, at + 1, end, ${fault("Unterminated fractional number")}) | 0;
  if (Text_get(state, 0) === 0 && (Json_unit(data, at, end) | 32) === ${code("e")}) {
    at = (at + 1) | 0;
    const sign = Json_unit(data, at, end) | 0;
    if (sign === ${code("+")} || sign === ${code("-")}) at = (at + 1) | 0;
    at = Json_skipDigits(state, data, at, end, ${fault("Exponent part is missing a number")}) | 0;
  }
  return at;
}
`,
);

/** The end of `true`, `false` or `null` at `start`, or the first unit that is of none: a token that can't be there. */
const SKIP_WORD = helper(
  { name: "Json_skipWord", params: "ttii", result: INT32 },
  [PIECE_UNITS, TEXT_SET, UNIT],
  `
export function Json_skipWord(state: unknown, data: unknown, start: number, end: number): number {
  const first = Json_unit(data, start, end) | 0;
  let word = first === ${code("t")} ? ${piece("true")} : first === ${code("f")} ? ${piece("false")} : ${piece("null")};
  let at = start | 0;
  let expected = Json_pieceUnit(word) | 0;
  while (expected > 0) {
    if (Json_unit(data, at, end) !== expected) {
      Text_set(state, 0, ${piece("Unexpected token '")});
      return at;
    }
    at = (at + 1) | 0;
    word = (word + 1) | 0;
    expected = Json_pieceUnit(word) | 0;
  }
  return at;
}
`,
);

/** The end of a property's name and colon behind the white space at `start`, or the fault; without a name `missing`. */
const SKIP_NAME = helper(
  { name: "Json_skipName", params: "ttiii", result: INT32 },
  [SKIP_SPACE, SKIP_STRING, TEXT_GET, TEXT_SET, UNIT],
  `
export function Json_skipName(state: unknown, data: unknown, start: number, end: number, missing: number): number {
  let at = Json_skipSpace(data, start, end) | 0;
  if (Json_unit(data, at, end) !== ${code('"')}) {
    Text_set(state, 0, missing);
    return at;
  }
  at = Json_skipString(state, data, at, end) | 0;
  if (Text_get(state, 0) !== 0) return at;
  at = Json_skipSpace(data, at, end) | 0;
  if (Json_unit(data, at, end) === ${code(":")}) return at + 1;
  Text_set(state, 0, ${fault("Expected ':' after property name")});
  return at;
}
`,
);

/**
 * Where the first fault of a text is. It leaves which one in the first unit of `state`; behind that are the brackets
 * that are open there; outside of all the first unit answers 0. A closing bracket is two units above its opening one.
 */
const FIND_FAULT = helper(
  { name: "Json_findFault", params: "ttii", result: INT32 },
  [SKIP_NAME, SKIP_NUMBER, SKIP_SPACE, SKIP_STRING, SKIP_WORD, TEXT_GET, TEXT_SET, UNIT],
  `
export function Json_findFault(state: unknown, data: unknown, start: number, end: number): number {
  let depth = 0;
  let at = Json_skipSpace(data, start, end) | 0;
  while (true) {
    const first = Json_unit(data, at, end) | 0;
    let needsValue = false;
    if (first === ${code("{")} || first === ${code("[")}) {
      at = Json_skipSpace(data, at + 1, end) | 0;
      if (Json_unit(data, at, end) === first + 2) at = (at + 1) | 0;
      else {
        needsValue = true;
        depth = (depth + 1) | 0;
        Text_set(state, depth, first);
        if (first === ${code("{")})
          at = Json_skipName(state, data, at, end, ${fault("Expected property name or '}'")}) | 0;
      }
    } else if (first === ${code('"')}) at = Json_skipString(state, data, at, end) | 0;
    else if ${startsNumber("first")}
      at = Json_skipNumber(state, data, at, end) | 0;
    else at = Json_skipWord(state, data, at, end) | 0;
    while (!needsValue && Text_get(state, 0) === 0) {
      at = Json_skipSpace(data, at, end) | 0;
      const next = Json_unit(data, at, end) | 0;
      const open = Text_get(state, depth) | 0;
      if (open === 0) Text_set(state, 0, ${piece("Unexpected non-whitespace character after JSON")});
      else if (next === open + 2) {
        depth = (depth - 1) | 0;
        at = (at + 1) | 0;
      } else if (next === ${code(",")}) {
        needsValue = true;
        at = (at + 1) | 0;
        if (open === ${code("{")})
          at = Json_skipName(state, data, at, end, ${fault("Expected double-quoted property name")}) | 0;
      } else if (open === ${code("{")}) Text_set(state, 0, ${fault("Expected ',' or '}' after property value")});
      else Text_set(state, 0, ${fault("Expected ',' or ']' after array element")});
    }
    if (Text_get(state, 0) !== 0) return at;
    at = Json_skipSpace(data, at, end) | 0;
  }
}
`,
);

/** Stores the piece that begins at `from` of the table in `text` from `start` on; answers where it ends. */
const PUT = helper(
  { name: "Json_put", params: "tii", result: INT32 },
  [PIECE_UNITS, TEXT_SET],
  `
export function Json_put(text: unknown, start: number, from: number): number {
  let at = start | 0;
  let next = from | 0;
  let unit = Json_pieceUnit(next) | 0;
  while (unit > 0) {
    Text_set(text, at, unit);
    at = (at + 1) | 0;
    next = (next + 1) | 0;
    unit = Json_pieceUnit(next) | 0;
  }
  return at;
}
`,
);

/** Stores a piece and the digits of `value` behind it. */
const PUT_NUMBER = helper(
  { name: "Json_putNumber", params: "tiii", result: INT32 },
  [PUT, TEXT_NUMBER],
  `
export function Json_putNumber(text: unknown, start: number, from: number, value: number): number {
  return Text_number(text, Json_put(text, start, from), value);
}
`,
);

/** Stores where `at` is: the units before it, and its line and column. */
const PUT_POSITION = helper(
  { name: "Json_putPosition", params: "titii", result: INT32 },
  [PUT, PUT_NUMBER, TEXT_GET],
  `
export function Json_putPosition(text: unknown, offset: number, data: unknown, start: number, at: number): number {
  let line = 1;
  let lineStart = start | 0;
  let i = start | 0;
  while (i < at) {
    const passed = Text_get(data, i) | 0;
    i = (i + 1) | 0;
    if (passed === 10 || passed === 13) {
      // A carriage return and the line feed behind it are one end of a line.
      if (passed === 13 && i < at && Text_get(data, i) === 10) i = (i + 1) | 0;
      line = (line + 1) | 0;
      lineStart = i;
    }
  }
  let length = Json_putNumber(text, offset, ${piece(" at position ")}, at - start) | 0;
  length = Json_putNumber(text, length, ${piece(" (line ")}, line) | 0;
  length = Json_putNumber(text, length, ${piece(" column ")}, at - lineStart + 1) | 0;
  return Json_put(text, length, ${piece(")")});
}
`,
);

/** Whether the units from `start` to `end` are the piece that begins at `from`. */
const IS_PIECE = helper(
  { name: "Json_isPiece", params: "tiii", result: INT32 },
  [PIECE_UNITS, TEXT_GET],
  `
export function Json_isPiece(data: unknown, start: number, end: number, from: number): number {
  let at = start | 0;
  let next = from | 0;
  while (at < end && Text_get(data, at) === Json_pieceUnit(next)) {
    at = (at + 1) | 0;
    next = (next + 1) | 0;
  }
  return at === end && Json_pieceUnit(next) === 0 ? 1 : 0;
}
`,
);

/** The message about the unit at `at`, with up to ten units of the text on each side of it. */
const TOKEN_TEXT = helper(
  { name: "Json_tokenText", params: "tiii", result: TEXT },
  [IS_PIECE, PUT, TEXT_COPY, TEXT_GET, TEXT_NEW, TEXT_OF, TEXT_SET],
  `
export function Json_tokenText(data: unknown, start: number, end: number, at: number) {
  const text = Text_new(80);
  const isLong = end - start > 20;
  const isCut = isLong && at - start >= 10;
  const from = isCut ? (at - 10) | 0 : start | 0;
  const to = isLong && end - at > 10 ? (at + 10) | 0 : end | 0;
  let length = 0;
  if (
${NO_TOKEN_OF.map((text) => `    Json_isPiece(data, start, end, ${piece(text)}) === 0`).join(" &&\n")}
  ) {
    length = Json_put(text, 0, ${piece("Unexpected token '")}) | 0;
    Text_set(text, length, Text_get(data, at));
    length = Json_put(text, length + 1, ${piece("', ")}) | 0;
  }
  length = Json_put(text, length, isCut ? ${piece('..."')} : ${piece('"')}) | 0;
  Text_copy(text, length, data, from, to - from);
  length = Json_put(text, length + to - from, to < end ? ${piece('"...')} : ${piece('"')}) | 0;
  return Text_of(Json_put(text, length, ${piece(" is not valid JSON")}), 0, text);
}
`,
);

/** The message of the SyntaxError about the units of `data` from `start` to `end`. */
export const JSON_ERROR_TEXT = helper(
  { name: "Json_errorText", params: "tii", result: TEXT },
  [FIND_FAULT, PUT, PUT_POSITION, TEXT_GET, TEXT_NEW, TEXT_OF, TOKEN_TEXT, UNIT],
  `
export function Json_errorText(data: unknown, start: number, end: number) {
  const state = Text_new(end - start + 2);
  const at = Json_findFault(state, data, start, end) | 0;
  const unit = Json_unit(data, at, end) | 0;
  let fault = Text_get(state, 0) | 0;
  if (fault === ${piece("Unexpected token '")}) {
    if (unit < 0) fault = ${piece("Unexpected end of JSON input")};
    else if (unit === ${code('"')}) fault = ${fault("Unexpected string")};
    else if ${startsNumber("unit")} fault = ${fault("Unexpected number")};
    else return Json_tokenText(data, start, end, at);
  }
  const text = Text_new(120);
  let length = Json_put(text, 0, fault) | 0;
  if (fault !== ${piece("Unexpected end of JSON input")}) {
    length = Json_putPosition(text, length, data, start, at) | 0;
  }
  return Text_of(length, 0, text);
}
`,
);
