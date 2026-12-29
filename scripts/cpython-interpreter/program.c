// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// CPython with its interpreter as the body of a compiled program (README.md). The compiler starts it, loads what the
// program imports and stores the memory. `__module_init` goes on from there.
#include <Python.h>
#include <stdbool.h>

#include "files.h"

#ifdef Py_CAN_START_THREADS
#error "Python.h advertises threads but the guest's pthread_create returns ENOSYS"
#endif

PyMODINIT_FUNC PyInit_zlib(void);
PyMODINIT_FUNC PyInit__bz2(void);
PyMODINIT_FUNC PyInit__lzma(void);
PyMODINIT_FUNC PyInit__zstd(void);
PyMODINIT_FUNC PyInit__ctypes(void);
PyMODINIT_FUNC PyInit__sqlite3(void);

/** What libbz2 calls at a fault of its own. */
void bz_internal_error(int code) { abort(); }

static PyObject *main_name; // the name of the program's file

static void check(PyStatus status) {
  if (PyStatus_Exception(status)) Py_ExitStatusException(status);
}

__attribute__((export_name("js2_allocate"))) void *js2_allocate(uint32_t size) { return malloc(size); }

/** A part of a package in C, such as `regex._regex`, before the start. The name stays in use. */
__attribute__((export_name("js2_add_extension"))) void js2_add_extension(const char *name, PyObject *(*initialize)(void)) {
  PyImport_AppendInittab(name, initialize);
}

__attribute__((export_name("js2_start"))) void js2_start(void) {
  js2_add_folders();
  PyImport_AppendInittab("zlib", PyInit_zlib);
  PyImport_AppendInittab("_bz2", PyInit__bz2);
  PyImport_AppendInittab("_lzma", PyInit__lzma);
  PyImport_AppendInittab("_zstd", PyInit__zstd);
  PyImport_AppendInittab("_ctypes", PyInit__ctypes);
  PyImport_AppendInittab("_sqlite3", PyInit__sqlite3);
  // Python's default without a language of the system: files are UTF-8, not ASCII.
  PyPreConfig before;
  PyPreConfig_InitIsolatedConfig(&before);
  before.utf8_mode = 1;
  check(Py_PreInitialize(&before));
  PyConfig config;
  PyConfig_InitIsolatedConfig(&config);
  config.write_bytecode = 0;
  // The order of a set of texts is the same in each run, as with PYTHONHASHSEED=0.
  config.use_hash_seed = 1;
  config.hash_seed = 0;
  config.install_signal_handlers = 0;
  config.module_search_paths_set = 1;
  const wchar_t *library = L"/python/lib/python3.14";
  const wchar_t *folders[] = {L"/program", L"/packages", library};
  for (int i = 0; i < 3; i++) check(PyWideStringList_Append(&config.module_search_paths, folders[i]));
  check(PyConfig_SetString(&config, &config.home, L"/python"));
  // There is no separate Python executable for platform.libc_ver or other guest code to open.
  check(PyConfig_SetString(&config, &config.stdlib_dir, library));
  check(Py_InitializeFromConfig(&config));
  PyConfig_Clear(&config);
}

/** The compiler's own questions and orders, in a namespace that the program does not see. 0: it went well. */
__attribute__((export_name("js2_run"))) int js2_run(const char *code) {
  PyObject *names = PyDict_New();
  PyDict_SetItemString(names, "__builtins__", PyEval_GetBuiltins());
  PyObject *result = PyRun_String(code, Py_file_input, names, names);
  if (!result) PyErr_Print();
  Py_XDECREF(result);
  Py_DECREF(names);
  PyRun_SimpleString("import sys; sys.stdout.flush(); sys.stderr.flush(); del sys");
  return !result;
}

__attribute__((export_name("js2_clear_output"))) void js2_clear_output(void) {
  for (int i = 0; i < 2; i++) js2_outputs[i].size = 0;
}

__attribute__((export_name("js2_set_main"))) void js2_set_main(const char *name) {
  main_name = PyUnicode_FromString(name);
  // The importers remember what the folders held before the program's files came.
  PyRun_SimpleString("import sys; sys.path_importer_cache.clear(); del sys");
}

/** The last line of Python's own report: `ValueError: the text`. */
static PyObject *report_of(PyObject *error) {
  PyTypeObject *type = Py_TYPE(error);
  PyObject *module = PyObject_GetAttrString((PyObject *)type, "__module__");
  PyObject *name = PyType_GetQualName(type);
  PyObject *text = PyObject_Str(error);
  if (!text) {
    PyErr_Clear();
    text = PyUnicode_FromString("<exception str() failed>");
  }
  int plain = PyUnicode_CompareWithASCIIString(module, "builtins") == 0 ||
              PyUnicode_CompareWithASCIIString(module, "__main__") == 0;
  const char *colon = PyUnicode_GetLength(text) ? ": " : "";
  return plain ? PyUnicode_FromFormat("%U%s%U", name, colon, text)
               : PyUnicode_FromFormat("%U.%U%s%U", module, name, colon, text);
}

/** An exception that ends the program, if it is one: `sys.exit(0)` is none. */
static PyObject *ending_error(void) {
  if (!PyErr_ExceptionMatches(PyExc_SystemExit)) return PyErr_GetRaisedException();
  PyObject *error = PyErr_GetRaisedException();
  PyObject *code = PyObject_GetAttrString(error, "code");
  if (code == Py_None || (PyLong_Check(code) && PyLong_AsLong(code) == 0)) Py_CLEAR(error);
  Py_XDECREF(code);
  return error;
}

static PyObject *run_main(void) {
  PyObject *names = PyModule_GetDict(PyImport_AddModule("__main__"));
  PyObject *io = PyImport_ImportModule("io");
  PyObject *file = io ? PyObject_CallMethod(io, "open_code", "O", main_name) : NULL;
  PyObject *text = file ? PyObject_CallMethod(file, "read", NULL) : NULL;
  PyObject *code = text ? Py_CompileStringObject(PyBytes_AsString(text), main_name, Py_file_input, NULL, -1) : NULL;
  if (!code) return NULL;
  PyDict_SetItemString(names, "__file__", main_name);
  return PyEval_EvalCode(code, names, names);
}

/** What the library asked for while the compiler loaded it: random bits and the time. */
static void ask_again(void) {
  PyRun_SimpleString("import logging, random, time\n"
                     "random.seed()\n"
                     "logging._startTime = time.time_ns()\n"
                     "del logging, random, time");
}

/** Its host finds the text of the exception behind the output, and its length (`native-output.ts`). */
__attribute__((export_name("__module_init"))) void run_program(void) {
  ask_again();
  PyObject *report = NULL;
  if (!run_main()) {
    PyObject *error = ending_error();
    if (error) {
      report = report_of(error);
      if (!PyErr_GivenExceptionMatches(error, PyExc_SystemExit)) PyErr_DisplayException(error);
      Py_DECREF(error);
    }
  }
  Py_ssize_t size = 0;
  char *text = report ? strdup(PyUnicode_AsUTF8AndSize(report, &size)) : NULL;
  uint32_t length = 0;
  for (Py_ssize_t i = 0; report && i < PyUnicode_GetLength(report); i++)
    length += PyUnicode_ReadChar(report, i) > 0xffff ? 2 : 1;
  Py_FinalizeEx();
  if (!text) return;
  char end[16];
  js2_append(&js2_outputs[0], text, size);
  js2_append(&js2_outputs[0], end, 1 + sprintf(end + 1, "%u", length) + (end[0] = 0));
  __builtin_trap();
}

/** A library ends the program, or Python does it after its own report. The C library's would lose what is not yet written. */
_Noreturn void abort(void) {
  static bool reported;
  if (!reported) {
    reported = true;
    Py_FatalError("a part of a package ended the program");
  }
  __builtin_trap();
}

// What was printed, in the units of JavaScript's texts

static uint16_t *units;

static uint32_t prepare(const struct output *output) {
  uint32_t length = 0;
  units = realloc(units, output->size * 2 + 2);
  for (uint32_t i = 0; i < output->size;) {
    uint8_t first = output->data[i++];
    uint32_t more = first < 0xc0 ? 0 : first < 0xe0 ? 1 : first < 0xf0 ? 2 : 3;
    uint32_t point = more ? first & (0x3f >> more) : first;
    while (more-- && i < output->size) point = point << 6 | (output->data[i++] & 0x3f);
    if (point > 0xffff) {
      units[length++] = 0xd7c0 + (point >> 10);
      point = 0xdc00 | (point & 0x3ff);
    }
    units[length++] = point;
  }
  return length;
}

__attribute__((export_name("__stdout_prepare"))) uint32_t output_length(void) { return prepare(&js2_outputs[0]); }
__attribute__((export_name("__stderr_prepare"))) uint32_t errors_length(void) { return prepare(&js2_outputs[1]); }
__attribute__((export_name("__stdout_char"))) uint32_t unit_at(uint32_t index) { return units[index]; }
