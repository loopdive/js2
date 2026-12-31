// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { checkedSource as checked, section, compile, generated } from "./standalone.mjs";
import { readFileSync } from "node:fs";
const [root, sdk, flag] = process.argv.slice(2);
const bin = checked(root, "Modules/binascii.c", "b5919586319f5e28f9a4c1754691908af77489aadcbde97ca1ca998af2fcd1d2");
const hex = checked(root, "Python/pystrhex.c", "7842f6d7d9b58bcbf10cbb24d29f6d1f36668e20f935689e197bbe0abdccd4ed");
const digits = checked(
  root,
  "Objects/longobject.c",
  "29bd57de16d9eb1b9fa0b3b3f1b0ad1f0af247b1ed21f48efb4cee131569e19b",
);
if (!hex.includes("static PyObject *_Py_strhex_impl")) throw Error("Missing CPython strhex implementation");
const source = readFileSync(new URL("binascii.c", import.meta.url), "utf8")
  .replace('#include "digits.h"', () => section(digits, "unsigned char _PyLong_DigitValue[256]", "};") + "};")
  .replace('#include "hex.h"', () => hex.slice(hex.indexOf("static PyObject *_Py_strhex_impl")))
  .replace(
    '#include "binary.h"',
    () =>
      section(bin, "static const unsigned char table_a2b_base64", "/*[clinic input]") +
      "\n" +
      section(bin, "static PyObject *\nbinascii_a2b_uu_impl", "static struct PyMethodDef binascii_module_methods"),
  );
generated("binascii", compile(sdk, source), flag);
