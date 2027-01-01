// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compile the pinned marshal singleton dispatch and little-endian word codec.
import { checkedSource, section, compile, generated } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const source = checkedSource(
  root,
  "Python/marshal.c",
  "4eee5dea58292a0cee3b010a9e2812a14aeb29ea0945a50d51d13a12c98ff939",
);
const code = `
#include <stdint.h>
#include <stddef.h>
${section(source, "/* Supported types */", "// Error codes:")}

// The frontend maps object identity to these handles. Wire tags come from CPython.
enum Singleton {Py_None=1, Py_False, Py_True, PyExc_StopIteration, Py_Ellipsis};
#define Py_NewRef(x) (x)
typedef struct { char *ptr; } WFILE;
#define w_byte(c,p) (*(p)->ptr++ = (c))
typedef const unsigned char RFILE;
#define r_string(n,p) (p)
#define SIZEOF_LONG 4
${section(source, "static void\nw_long(long x, WFILE *p)", "#define SIZE32_MAX")}
${section(source, "static long\nr_long(RFILE *p)", "/* r_long64")}

__attribute__((export_name("singletonTag"))) int singleton_tag(int v) {
    char tag;
    WFILE output = { &tag }, *p = &output;
    if (!v) return 0;
${section(source, "    else if (v == Py_None) {", "    else if (!w_ref(v, &flag, p))")}
    else return 0;
    return tag;
}
__attribute__((export_name("singleton"))) int singleton(int code) {
    int retval = 0;
    switch (code & ~FLAG_REF) {
${section(source, "    case TYPE_NONE:", "    case TYPE_INT:")}
    }
    return retval;
}

// One fixed-size word per call. The frontend checks input bounds before copying.
static char word[4];
__attribute__((export_name("writeLong"))) char *write_long(int x) {
    WFILE output = { word };
    w_long(x, &output);
    return word;
}
__attribute__((export_name("readLong"))) long read_long(void) {
    return r_long((RFILE *)word);
}
`;
generated("marshal", compile(sdk, code), flag);
