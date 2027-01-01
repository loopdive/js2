// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { checkedSource, clang, common, generated, section } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const source = checkedSource(
  root,
  "Modules/itertoolsmodule.c",
  "089f6006050fd028c1bbe9e0dc7a57d0973ad0f4a8dac4995d8a1b8c6f37e8d0",
);
const bridge = readFileSync(new URL("groupby.c", import.meta.url), "utf8");
const body = [
  section(source, "Py_LOCAL_INLINE(int)\ngroupby_step", "static PyType_Slot groupby_slots"),
  section(source, "static PyObject *\n_grouper_next", "static PyType_Slot _grouper_slots"),
].join("\n");
const binary = clang(
  sdk,
  bridge.replace('#include "groupby-body.h"', () => body),
  ...common,
  "-nostartfiles",
  "-Wl,--no-entry,--strip-all",
  "-x",
  "c",
  "-",
  "-o",
  "-",
);
const imports = WebAssembly.Module.imports(new WebAssembly.Module(binary));
if (
  imports.some((i) => i.module !== "python" || i.kind !== "function") ||
  imports
    .map((i) => i.name)
    .sort()
    .join() !== "apply,equal,pull"
)
  throw Error("Unexpected groupby imports: " + JSON.stringify(imports));
generated("groupby", binary, flag);
