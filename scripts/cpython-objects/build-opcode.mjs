// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Keep the compiler's instruction semantics in CPython's generated C and flowgraph.
import { checkedSource as checked, section, compile, generated } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const ids = checked(root, "Include/opcode_ids.h", "7a1aea65679d8ffef3a98e07a9f56fbc70ee49084bc606237fde910d760a09ee");
const meta = checked(
  root,
  "Include/internal/pycore_opcode_metadata.h",
  "f05e0e93806a1e78452d9e6c8c1b9a3019879895ebe03d6f1e93f2111f1abf2a",
);
const utils = checked(
  root,
  "Include/internal/pycore_opcode_utils.h",
  "064bf5f8b024f4bfe37cd216738d24d69a4e0a097b9ed1ac820806c182b03cc6",
);
const flow = checked(root, "Python/flowgraph.c", "f6b00877e49907aab015b04eaaaeb030c0e8027466cacac04bf52d3636ddf7a5");
const module = checked(root, "Modules/_opcode.c", "e088168662a2e5e9506106bfe03042ab740b33b4e384e45611d439ff9541da88");
const intrinsics = checked(
  root,
  "Python/intrinsics.c",
  "9c218e09ee44ef416440ee3e473d3f0686a1752ab68222d49ebcbce99bd1264f",
);
const ceval = checked(root, "Python/ceval.c", "6911b61bf05098cfe09e65d9aa7356952a511509b0d03388f62e248aa0207cb0");

// The eight predicates are pure C. Drop only the unused module argument.
const predicates = [
  ...module.matchAll(/_opcode_(\w+)_impl\(PyObject \*module, int opcode\)\n[^\n]*\n(\{\n    return .*?;\n\})/g),
];
const source = [
  `#include <stdint.h>
#include <limits.h>
#include <stdbool.h>
#include <assert.h>
#define NEED_OPCODE_METADATA
#define Py_LOCAL(T) static T
#define PY_INVALID_STACK_EFFECT INT_MAX`,
  ids,
  section(meta, "#define IS_PSEUDO_INSTR", "#define MAX_UOP_PER_EXPANSION").replace('#include "pycore_uop_ids.h"', ""),
  section(meta, "extern const uint8_t _PyOpcode_Deopt", "#define EXTRA_CASES"),
  section(utils, "#define MAX_REAL_OPCODE", "#define HAS_TARGET"),
  section(
    flow,
    "typedef struct {\n    /* The stack effect of the instruction.",
    "Py_LOCAL_INLINE(int)\nstackdepth_push",
  ),
  '__attribute__((export_name("effect")))',
  section(flow, "int\nPyCompile_OpcodeStackEffectWithJump(", "int\nPyCompile_OpcodeStackEffect("),
  ...predicates.map(([, name, body]) => `__attribute__((export_name("${name}"))) int ${name}(int opcode) ${body}`),
].join("\n");

// Preserve CPython's table order and construct a fresh list on every call.
const ops = [...module.matchAll(/ADD_NB_OP\((NB_\w+), ("[^"]+")\);/g)].map(
  ([, name, symbol]) => `("${name}", ${symbol})`,
);
const names = [...intrinsics.matchAll(/INTRINSIC_FUNC_ENTRY\((INTRINSIC_\w+),/g)].map((m) => m[1]);
const split = names.indexOf("INTRINSIC_2_INVALID");
const methods = [
  ...section(ceval, "const _Py_SpecialMethod _Py_SpecialMethods[]", "\n};").matchAll(/\.name = &_Py_ID\((\w+)\)/g),
].map((m) => m[1]);
if (predicates.length !== 8 || ops.length !== 27 || split !== 12 || names.length !== 18 || methods.length !== 4)
  throw Error("Incomplete _opcode tables");
const api = [
  ...predicates.map(([, name]) => `def ${name}(opcode): return _staged.opcode_test("${name}", opcode)`),
  `def get_nb_ops(): return [${ops.join(", ")}]`,
  `def get_intrinsic1_descs(): return ${JSON.stringify(names.slice(0, split))}`,
  `def get_intrinsic2_descs(): return ${JSON.stringify(names.slice(split))}`,
  `def get_special_method_names(): return ${JSON.stringify(methods)}`,
].join("\n");
generated("opcode", compile(sdk, source), flag, {
  declarations: ["// prettier-ignore", "export const OPCODE_API = " + JSON.stringify(api) + ";"],
});
