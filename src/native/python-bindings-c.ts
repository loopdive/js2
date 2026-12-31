// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { decodeModule } from "./decode-module.js";
import { THROWN_VALUE_EXPORTS } from "../shared/contracts/thrown-value-abi.js";

interface Method {
  readonly name: string;
  readonly parameters: readonly string[];
  readonly positional?: boolean;
  readonly result: "float" | "triple";
}

export interface LibraryBinding {
  readonly name: string;
  readonly prelude?: string;
  readonly doc?: string;
  readonly methods: readonly Method[];
}

/** Never let a signature mismatch become an undefined call in C. */
export function checkedEntries(binary: Uint8Array, libraries: readonly LibraryBinding[]) {
  const methods = libraries.flatMap((lib) => lib.methods);
  const unique = (names: readonly string[]) => names.length > 0 && new Set(names).size === names.length;
  if (!unique(libraries.map((lib) => lib.name)) || !unique(methods.map((m) => m.name)))
    throw new Error("Missing or repeated native Python binding");
  const module = decodeModule(binary);
  const names: string[] = [];
  function requireExport(name: string, count: number, result: string, input = "f64") {
    const entry = module.exports.find((e) => e.kind === "func" && e.name === name);
    const type = entry && module.types[module.functionTypes[entry.index]!];
    if (!type || type.params.length !== count || type.params.some((p) => p !== input) || type.results.join() !== result)
      throw new Error("Unexpected native Python signature for " + name);
    names.push(name);
  }
  requireExport("__module_init", 0, "");
  requireExport("__stdout_prepare", 0, "i32");
  requireExport("__stdout_char", 1, "i32", "i32");
  if (methods.some((m) => m.result === "triple")) {
    requireExport("take_y", 0, "f64");
    requireExport("take_z", 0, "f64");
  }
  for (const { name, parameters } of methods) {
    if (!/^[a-zA-Z_]\w*$/.test(name) || parameters.length !== 3) throw new Error("Unsupported Python method " + name);
    requireExport("call_" + name, 3, "f64");
  }
  return { names, thrown: THROWN_VALUE_EXPORTS.tag };
}

function methodEntry({ name, parameters, positional }: Method): string {
  // CPython extracts __text_signature__ from this header and hides the bound module.
  const args = parameters.join(", ");
  const signature = positional ? `${args}, /` : `/, ${args}`;
  const flags = positional ? "METH_FASTCALL" : "METH_VARARGS | METH_KEYWORDS";
  const doc = JSON.stringify(`${name}($module, ${signature})\n--\n\n`);
  return `  {"${name}", _PyCFunction_CAST(wrap_${name}), ${flags}, ${doc}},`;
}

function argumentsOf({ name, parameters, positional }: Method) {
  if (positional) {
    const read = ["a", "b", "c"].map(
      (p, i) => `  double ${p} = PyFloat_AsDouble(args[${i}]);
  if (${p} == -1.0 && PyErr_Occurred()) return NULL;`,
    );
    return {
      params: "PyObject *const *args, Py_ssize_t nargs",
      read: `  if (nargs != 3)
    return PyErr_Format(PyExc_TypeError, "${name} expected 3 arguments, got %zd", nargs);
${read.join("\n")}`,
    };
  }
  return {
    params: "PyObject *args, PyObject *kwargs",
    read: `  static char *keys[] = {${parameters.map((p) => JSON.stringify(p)).join(", ")}, NULL};
  double a, b, c;
  if (!read_triple(args, kwargs, "ddd:${name}", keys, &a, &b, &c)) return NULL;`,
  };
}

function wrapper(method: Method): string {
  const { name, result } = method;
  const { params, read } = argumentsOf(method);
  return `
extern double js2_call_${name}(double, double, double);
static PyObject *wrap_${name}(PyObject *module, ${params}) {
${read}
  PyMutex_Lock(&instance_lock);
  double x = js2_call_${name}(a, b, c);
  if (js2_thrown.tag) return leave_with_error("${name}");
  ${result === "triple" ? "double y = js2_take_y(), z = js2_take_z();" : ""}
  PyMutex_Unlock(&instance_lock);
  return ${result === "triple" ? "make_triple(x, y, z)" : "PyFloat_FromDouble(x)"};
}`;
}

export function binding({ name, methods, prelude, doc }: LibraryBinding) {
  if (!/^[a-zA-Z_]\w*$/.test(name)) throw new Error("Unsupported Python library " + name);
  const init = prelude
    ? `
static int start_${name}(PyObject *module) {
  PyObject *dict = PyModule_GetDict(module);
  PyObject *done = PyRun_String(${JSON.stringify(prelude)}, Py_file_input, dict, dict);
  if (!done) return -1;
  Py_DECREF(done);
  return 0;
}`
    : "";
  return `
${methods.map(wrapper).join("\n")}
static PyMethodDef methods_${name}[] = {
${methods.map(methodEntry).join("\n")}
  {NULL}
};
${init}
static PyModuleDef_Slot slots_${name}[] = {
  ${prelude ? `{Py_mod_exec, start_${name}},` : ""}
  {Py_mod_multiple_interpreters, Py_MOD_PER_INTERPRETER_GIL_SUPPORTED},
  {Py_mod_gil, Py_MOD_GIL_NOT_USED},
  {0, NULL}
};
static PyModuleDef library_${name} = {
  PyModuleDef_HEAD_INIT, .m_name = "${name}", .m_doc = ${doc ? JSON.stringify(doc) : "NULL"},
  .m_methods = methods_${name}, .m_slots = slots_${name}
};
static PyObject *open_${name}(void) { return PyModuleDef_Init(&library_${name}); }
`;
}
