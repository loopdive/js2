// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { checkedSource, clang, common, generated, section } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const source = checkedSource(
  root,
  "Modules/_bisectmodule.c",
  "ee3bd4708f40759be85100c5f352a7b9fe611cf045610b732642f089c13cb751",
);
const clinic = checkedSource(
  root,
  "Modules/clinic/_bisectmodule.c.h",
  "ae0289ace967f8f8b0f855d5084a6d195c588bbef23978bbeb98be4dd341adae",
);
const body = section(source, "static inline Py_ssize_t\ninternal_bisect_right", "static PyMethodDef bisect_methods");
const bridge = readFileSync(new URL("bisect.c", import.meta.url), "utf8");
const binary = clang(
  sdk,
  bridge.replace('#include "bisect-body.h"', () => body),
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
const expected = ["apply", "exactList", "insert", "item", "less", "sequence", "size"];
if (
  imports.some((i) => i.module !== "python" || i.kind !== "function") ||
  imports
    .map((i) => i.name)
    .sort()
    .join() !== expected.join()
)
  throw Error("Unexpected bisect imports: " + JSON.stringify(imports));

const docs = {};
for (const match of clinic.matchAll(/PyDoc_STRVAR\(_bisect_(\w+)__doc__,\n([\s\S]*?)\);/g)) {
  const text = match[2]
    .split("\n")
    .map((line) => JSON.parse(line))
    .join("");
  docs[match[1]] = text.split("\n--\n\n")[1];
}
if (Object.values(docs).filter(Boolean).length !== 4) throw Error("Missing bisect documentation");
docs.module = JSON.parse(section(source, '"Bisection algorithms.', ");").replaceAll("\\\n", ""));
generated("bisect", binary, flag, {
  declarations: ["// prettier-ignore", "export const BISECT_DOCS = " + JSON.stringify(docs) + ";"],
});
