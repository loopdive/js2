// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compile the pinned tables and functions together, independent of the host ICU.
import { readFileSync } from "node:fs";
import { checkedSource, section, compile, generated } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const source = checkedSource(
  root,
  "Modules/unicodedata.c",
  "d69558ad96a38932da9e9d596bea8cd91d54d9801e56f2cea77a6ecfccb47a6c",
);
const types = checkedSource(
  root,
  "Objects/unicodectype.c",
  "9d7a35ac40018ad087c5d2d15f8214d5831456947d858e5b5c0cd9d529e4ce61",
);
const strings = checkedSource(
  root,
  "Objects/unicodeobject.c",
  "6a756fc8db6fd521fe014666da5ca355431eefb054d4b1458a0e03e12890166a",
);
const tables = [
  ["Modules/unicodename_db.h", "b756b8c66e7b73d4e177fa75e88c466322b158c1cbef276d5a4b5dea865c72b5"],
  ["Modules/unicodedata_db.h", "00a5ed9e602bb55e9f080333ac8cbc360352eea9de960eec69efdb0c3d68b110"],
  ["Objects/unicodetype_db.h", "14ec556848551d98523554080f2d09f6d0a64c83854f43b92c51e10440af2134"],
];
// Leave out the clinic dispatch, Python module initialization and object constructors.
const bridge = readFileSync(new URL("unicode.c", import.meta.url), "utf8");
let input = bridge
  .replace('#include "properties.h"', () =>
    section(source, "/* character properties */", "/* ------------- Previous-version API"),
  )
  .replace('#include "types.h"', () => types.slice(types.indexOf("#define ALPHA_MASK")))
  .replace(
    '#include "string_methods.h"',
    () =>
      section(strings, "static Py_UCS4\nhandle_capital_sigma", "static PyObject *\ncase_operation") +
      section(strings, "static PyObject *\nunicode_islower_impl", "/*[clinic input]\nstr.join as unicode_join"),
  )
  .replace(
    '#include "functions.h"',
    () =>
      section(source, "static PyObject *\nunicodedata_UCD_decimal_impl", "// This needs to match the logic") +
      section(source, '#include "unicodename_db.h"', "static PyObject *\nunicodedata_create_capi"),
  );
for (const [path, digest] of tables) {
  const contents = checkedSource(root, path, digest);
  input = input.replace('#include "' + path.split("/")[1] + '"', () => contents);
}
const bytes = compile(sdk, input);
generated("unicode", bytes, flag);
