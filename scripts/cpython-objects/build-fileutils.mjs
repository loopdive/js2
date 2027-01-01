// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython's POSIX path algorithms operate on a private wchar_t buffer. */
import { checkedSource, section, compile, generated } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const source = checkedSource(
  root,
  "Python/fileutils.c",
  "7141679d2d4d1ac7faa9f17b4fa3596e042bbd4d32bbab659bb5336c24b79d95",
);
const input = `
#include <assert.h>
#include <stdlib.h>
#include <wchar.h>
typedef int Py_ssize_t;
#define SEP L'/'
#define API(name) __attribute__((export_name(#name)))
${section(source, "void\n_Py_skiproot(", '// The caller must ensure "buffer" is big enough.')}
${section(source, "wchar_t *\n_Py_normpath_and_size(", "/* In-place path normalisation.")}

API(reserve) wchar_t *reserve(unsigned length) {
    return calloc(length + 1, sizeof(wchar_t));
}
API(release) void release(wchar_t *path) { free(path); }
API(root) int root(const wchar_t *path, int size) {
    Py_ssize_t drive, root;
    _Py_skiproot(path, size, &drive, &root);
    return root;
}
API(normalize) int normalize(wchar_t *path, int size) {
    Py_ssize_t length;
    _Py_normpath_and_size(path, size, &length);
    return length;
}
`;
generated("fileutils", compile(sdk, input), flag);
