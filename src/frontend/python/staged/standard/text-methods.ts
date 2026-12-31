// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The methods of `str` that the typed frontend has in Python, with what they use of its support code. */
import { NUMBER_TEXT } from "../../number-text.js";
import { PRELUDE } from "../../prelude.js";
import { TEXTS } from "../../text-code.js";

const USED: ReadonlySet<string> = new Set([
  "_bound",
  "_past_border",
  "_has_property",
  "_is_space",
  "_repeated_text",
  "_strip",
]);

const support = PRELUDE.split(/\n\n(?=def |class )/).filter((code) => USED.has(/^def (\w+)/.exec(code)?.[1] ?? ""));

const PARTS = `
from _text_parts import (
    _alpha, _code_at, _decimal, _digit, _index_of, _last_index_of, _lower, _lower_alone, _numeric, _part_of,
    _number_of, _printable, _repeat, _starts_with, _type_name, _unsupported, _upper, _upper_alone, _with_sign,
)`;

const TRANSLATE = `
def maketrans(x, /, *args):
    table = {}
    if not args:
        if not isinstance(x, dict):
            raise TypeError("if you give only one argument to maketrans it must be a dict")
        for key, value in x.items():
            if isinstance(key, str):
                if len(key) != 1:
                    raise ValueError("string keys in translate table must be of length 1")
                key = ord(key)
            elif not isinstance(key, int):
                raise TypeError("keys in translate table must be strings or integers")
            table[key] = value
        return table
    if len(args) > 2:
        raise TypeError("maketrans expected at most 3 arguments")
    if not isinstance(x, str) or not all(isinstance(s, str) for s in args):
        raise TypeError("maketrans arguments must be strings")
    if len(x) != len(args[0]):
        raise ValueError("the first two maketrans arguments must have equal length")
    for a, b in zip(x, args[0]):
        table[ord(a)] = ord(b)
    if len(args) == 2:
        for c in args[1]:
            table[ord(c)] = None
    return table

def translate(text, table, /):
    result = []
    for char in text:
        try:
            replacement = table[ord(char)]
        except LookupError:
            replacement = char
        if isinstance(replacement, int):
            if not 0 <= replacement <= 0x10ffff:
                raise ValueError("character mapping must be in range(0x110000)")
            replacement = chr(replacement)
        if replacement is not None:
            if not isinstance(replacement, str):
                raise TypeError("character mapping must return integer, None or str")
            result.append(replacement)
    return "".join(result)
`;

export const TEXT_METHODS = [PARTS, TRANSLATE, ...support, NUMBER_TEXT, TEXTS].join("\n\n");
