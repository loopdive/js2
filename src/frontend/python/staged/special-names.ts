// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Keep shared operator metadata independent of evaluator initialization order. */
import type { ArithmeticOperator } from "../syntax.js";

/** The method of a class for each operator, between the underscores. */
export const SPECIAL: Readonly<Record<ArithmeticOperator, string>> = {
  "+": "add",
  "-": "sub",
  "*": "mul",
  "/": "truediv",
  "//": "floordiv",
  "%": "mod",
  "**": "pow",
  "@": "matmul",
  "|": "or",
  "^": "xor",
  "&": "and",
  "<<": "lshift",
  ">>": "rshift",
};

/** What the evaluation asks a class for. Any other name with a meaning in Python would be overlooked. */
export const SPECIAL_NAMES: ReadonlySet<string> = new Set(
  [
    ..."annotations reversed replace get set delete set_name del copy deepcopy new init call len length_hint bool getitem setitem delitem iter next contains getattr setattr delattr instancecheck format hash str repr neg pos invert abs int float complex bytes index fspath round trunc floor ceil divmod rdivmod eq ne lt le gt ge enter exit doc module qualname post_init init_subclass".split(
      " ",
    ),
    // For copies in a file, which there are none of.
    ..."getstate setstate reduce reduce_ex getnewargs getnewargs_ex".split(" "),
    ..."await aiter anext aenter aexit".split(" "),
    // Ordinary properties exposed by annotationlib.ForwardRef.
    "forward_arg",
    "forward_code",
    "resolved_str",
    "missing",
    "match_args",
    "dataclass_fields",
    "dataclass_params",
    "annotate",
    "class",
    "getattribute",
    "isabstractmethod",
    "orig_bases",
    "mro_entries",
    "annotate_func",
    "class_getitem",
    "prepare",
    "dir",
    "members",
    "signature",
    "firstlineno",
    "static_attributes",
    "subclasscheck",
    "subclass",
    "subclasshook",
    "subclasses",
    "mro",
    ...Object.values(SPECIAL).flatMap((name) => [name, `r${name}`, `i${name}`]),
  ].map((name) => `__${name}__`),
);
