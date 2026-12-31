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

export const TEXT_METHODS = [PARTS, ...support, NUMBER_TEXT, TEXTS].join("\n\n");
