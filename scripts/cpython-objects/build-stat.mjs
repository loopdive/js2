// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { checkedSource, compile, generated, section } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const source = checkedSource(
  root,
  "Modules/_stat.c",
  "63f3b8e00b24454429380d4c15b9de086390f5d0ee05040bc44bc4993d5f9f4e",
);
// Keep the target macros, METH_O functions, method table and module constants.
// The staged evaluator supplies the indexed argument and owns Python objects.
const body =
  section(source, "/* From Python's stat.py */", "static mode_t\n_PyLong_AsMode_t") +
  section(source, "#define stat_S_ISFUNC", "static PyModuleDef_Slot");
const bridge = readFileSync(new URL("stat.c", import.meta.url), "utf8");
const binary = compile(
  sdk,
  bridge.replace('#include "stat-body.h"', () => body),
);
generated("stat", binary, flag);
