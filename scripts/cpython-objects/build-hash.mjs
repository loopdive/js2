// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Use the guest's WASI32 hashes and fixed PYTHONHASHSEED=0.
import { checkedSource, section, compile, generated } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const hash = checkedSource(root, "Python/pyhash.c", "aca23d14c3f4d5407eaacce66edb138167c26a2a89a947b941cd34de73e5680b");
const slice = checkedSource(
  root,
  "Objects/sliceobject.c",
  "d919cd472e2803a428f9caf4e6a3c142c2f977bf91dc4e72ef5e7a2001a1baa8",
);
const tuple = checkedSource(
  root,
  "Objects/tupleobject.c",
  "79c0af2e96b65333dcab619db08e42fc5827f6cb8ab0234343e8eba80d257e8e",
);
const header = checkedSource(
  root,
  "Include/internal/pycore_tuple.h",
  "126e3a59bd58763897d3bb106f3688808faf3ee01264c572609fb8dbbf1f734b",
);
const source = `
#include <stdint.h>
#include <string.h>
typedef int32_t Py_ssize_t, Py_hash_t;
typedef uint32_t Py_uhash_t;
#define SIZEOF_PY_UHASH_T 4
#define PyHASH_MULTIPLIER 1000003UL
#define PY_UHASH_CPY(dst, src) memcpy(dst,src,4)
static const struct {struct {uint32_t prefix,suffix;} fnv;} _Py_HashSecret = {0};

${section(hash, "static Py_hash_t\nfnv(", "static PyHash_FuncDef PyHash_Func = {fnv,")}
${section(header, "#if SIZEOF_PY_UHASH_T > 4", "#define _PyTuple_HASH_EMPTY")}

// The host fills scratch memory after recursively computing each component hash.
extern unsigned char __heap_base;
__attribute__((export_name("base"))) void *base(void) { return &__heap_base; }
__attribute__((export_name("bufferHash"))) int bufferHash(int len) {
    return len ? fnv(base(), len) : 0;
}
#define PyObject_Hash(x) (x)
__attribute__((export_name("tupleHash"))) int tupleHash(int len) {
    const int32_t *item = base();
    Py_uhash_t acc;
${section(tuple, "    acc = _PyTuple_HASH_XXPRIME_5;", "    FT_ATOMIC_STORE_SSIZE_RELAXED(v->ob_hash, acc);")}
    return acc;
}

// Like tupleHash, consume pre-hashed lanes. CPython uses a distinct finalizer for slices.
typedef void PyObject;
typedef struct { Py_hash_t start, stop, step; } PySliceObject;
#define _PySlice_CAST(op) ((PySliceObject *)(op))
${section(slice, "/* code based on tuplehash()", "PyTypeObject PySlice_Type")}
__attribute__((export_name("sliceHash"))) int sliceHash(void) { return slice_hash(base()); }
`;
generated("hash", compile(sdk, source), flag);
