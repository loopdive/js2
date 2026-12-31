// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// C ABI for the single-threaded Python frontend. Input/output buffers are
// borrowed until the next call. Normalization owns its intermediate strings.
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <stdlib.h>
#include <stdarg.h>
#include <math.h>

typedef uint8_t Py_UCS1;
typedef uint16_t Py_UCS2;
typedef uint32_t Py_UCS4;
typedef int Py_ssize_t;
#define PY_SSIZE_T_MAX INT32_MAX
#define Py_ARRAY_LENGTH(a) (sizeof(a)/sizeof((a)[0]))
#define Py_SAFE_DOWNCAST(x, from, to) ((to)(x))
#define Py_TOUPPER(c) toupper((unsigned char)(c))
#define PyOS_strnicmp strncasecmp
// The only formats in the pinned name and decomposition code are %s,
// %04X and spaces. Avoid pulling in stdio and its WASI file imports.
static int format_codes(char *dst, size_t cap, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    size_t n = 0;
    while (*fmt) {
        char hex[9];
        const char *part;
        if (*fmt == ' ') { part = " "; ++fmt; }
        else if (!strncmp(fmt, "%s", 2)) {
            part = va_arg(ap, const char *);
            fmt += 2;
        } else {
            if (strncmp(fmt, "%04X", 4)) __builtin_trap();
            unsigned v = va_arg(ap, unsigned);
            int i = 8;
            hex[i] = 0;
            do { hex[--i] = "0123456789ABCDEF"[v & 15]; v >>= 4; } while (v || i > 4);
            part = hex + i;
            fmt += 4;
        }
        for (; *part; ++part, ++n) if (n + 1 < cap) dst[n] = *part;
    }
    va_end(ap);
    if (cap) dst[n < cap ? n : cap - 1] = 0;
    return (int)n;
}
#define snprintf format_codes
#define PyOS_snprintf format_codes

// The two generated databases both use private SHIFT, index1 and index2.
#define index1 type_index1
#define index2 type_index2
#include "types.h"
#undef index1
#undef index2
#undef SHIFT
#include "properties.h"
#define Py_UNICODE_TODECIMAL _PyUnicode_ToDecimalDigit
#define Py_UNICODE_TODIGIT _PyUnicode_ToDigit
#define Py_UNICODE_TONUMERIC _PyUnicode_ToNumeric

typedef struct { int length; Py_UCS4 *data; } PyObject;
typedef struct { Py_UCS4 (*normalization)(Py_UCS4); } PreviousDBVersion;
static PreviousDBVersion previous = { normalization_3_2_0 };
static PyObject *db(int old) { return old ? (PyObject *)&previous : NULL; }
#define UCD_Check(self) ((self) != NULL)
#define get_old_record(self, c) get_change_3_2_0(c)

static _Alignas(2) char ascii[257];
static double number;
static PyObject scalar, input, output;
#define PyErr_SetString(type, text) ((void)0)
#define PyErr_NoMemory() ((void)0)
#define Py_NewRef(x) (x)
#define Py_GetConstant(k) PyUnicode_FromString("")
#define PyUnicode_FromString(s) PyUnicode_FromStringAndSize(s, strlen(s))
static PyObject *PyUnicode_FromStringAndSize(const char *s, int length) {
    if ((unsigned)length >= sizeof ascii) return NULL;
    memcpy(ascii, s, length);
    ascii[length] = 0;
    return &scalar;
}
static PyObject *PyFloat_FromDouble(double n) { number = n; return &scalar; }
#define PyLong_FromLong PyFloat_FromDouble

#define PyMem_NEW(t,n) calloc(n,sizeof(t))
#define PyMem_Resize(p,t,n) realloc(p,(n)*sizeof(t))
#define PyMem_Realloc realloc
#define PyMem_Free free
#define Py_DECREF(obj) free((obj)->data)
#define PyUnicode_KIND(obj) 4
#define PyUnicode_DATA(obj) ((obj)->data)
#define PyUnicode_GET_LENGTH(obj) ((obj)->length)
#define PyUnicode_READ(k,p,i) (((const Py_UCS4 *)(p))[i])
#define PyUnicode_WRITE(k,p,i,c) (((Py_UCS4 *)(p))[i]=(c))
#define PyUnicode_FromKindAndData(k,p,n) copy_string(p,n)
static PyObject *copy_string(const void *p, int length) {
    output.data = calloc(length, sizeof(Py_UCS4));
    if (!output.data) return NULL;
    memcpy(output.data, p, length*sizeof(Py_UCS4));
    output.length = length;
    return &output;
}
#include "functions.h"

#define EXPORT(name) __attribute__((export_name(#name)))
EXPORT(buffer) char *buffer(void) { return ascii; }
EXPORT(version) const char *version(void) { return UNIDATA_VERSION; }

// A source escape allows aliases but never named sequences. The older
// database allows neither. Never expose their internal storage codes.
EXPORT(lookup) int lookup(int length, int old, int sequences) {
    Py_UCS4 code;
    if ((unsigned)length > NAME_MAXLEN) return -1;
    ascii[length] = 0;
    if (!_getcode(ascii, length, &code) || (old && IS_ALIAS(code)) ||
        !_check_alias_and_seq(&code, sequences && !old)) return -1;
    if (!IS_NAMED_SEQ(code)) return (int)code;
    const named_sequence *seq = &named_sequences[code - named_sequences_start];
    memcpy(ascii, seq->seq, seq->seqlen * sizeof(Py_UCS2));
    return -seq->seqlen;
}
EXPORT(name) const char *name(int c, int old) {
    return _getucname(db(old), c, ascii, NAME_MAXLEN, 0) ? ascii : NULL;
}
#define TEXT(fn) EXPORT(fn) const char *fn(int c, int old) { \
    return unicodedata_UCD_##fn##_impl(db(old), c) ? ascii : NULL; \
}
TEXT(category)
TEXT(bidirectional)
TEXT(east_asian_width)
TEXT(decomposition)
#define NUMERIC(fn) EXPORT(fn) double fn(int c, int old) { \
    return unicodedata_UCD_##fn##_impl(db(old), c, NULL) ? number : NAN; \
}
NUMERIC(digit)
NUMERIC(decimal)
NUMERIC(numeric)
EXPORT(mirrored) int mirrored(int c, int old) { return unicodedata_UCD_mirrored_impl(db(old), c); }
EXPORT(combining) int combining(int c, int old) { return unicodedata_UCD_combining_impl(db(old), c); }

EXPORT(allocate) Py_UCS4 *allocate(int length) {
    input.data = calloc(length, sizeof(Py_UCS4));
    return input.data;
}
EXPORT(normalize) Py_UCS4 *normalize(int length, int old, int compose, int compatibility) {
    input.length = length;
    PyObject *s = compose ? nfc_nfkc(db(old), &input, compatibility) : nfd_nfkd(db(old), &input, compatibility);
    free(input.data);
    return s ? s->data : NULL;
}
EXPORT(length) int length(void) { return output.length; }
EXPORT(release) void release(void) { free(output.data); }

#define Py_MAX(a,b) ((a) > (b) ? (a) : (b))
#define Py_UNICODE_ISUPPER _PyUnicode_IsUppercase
#define Py_UNICODE_ISLOWER _PyUnicode_IsLowercase
#define Py_UNICODE_ISTITLE _PyUnicode_IsTitlecase
#define Py_UNICODE_ISALPHA _PyUnicode_IsAlpha
#define Py_UNICODE_ISDIGIT _PyUnicode_IsDigit
#define Py_UNICODE_ISNUMERIC _PyUnicode_IsNumeric
#define Py_UNICODE_ISDECIMAL _PyUnicode_IsDecimalDigit
#define Py_UNICODE_ISPRINTABLE _PyUnicode_IsPrintable
#define Py_UNICODE_ISSPACE _PyUnicode_IsWhitespace
#define Py_UNICODE_ISALNUM(c) (Py_UNICODE_ISALPHA(c) || Py_UNICODE_ISDECIMAL(c) || \
                               Py_UNICODE_ISDIGIT(c) || Py_UNICODE_ISNUMERIC(c))
#define PyBool_FromLong(v) ((v) ? &scalar : NULL)
#define Py_RETURN_TRUE return &scalar
#define Py_RETURN_FALSE return NULL
#include "string_methods.h"

#define PREDICATE(fn) EXPORT(fn) int check_##fn(int n) { \
    input.length = n; \
    int result = unicode_##fn##_impl(&input) != NULL; \
    free(input.data); \
    return result; \
}
PREDICATE(isalnum)
PREDICATE(isalpha)
PREDICATE(isdecimal)
PREDICATE(isdigit)
PREDICATE(islower)
PREDICATE(isnumeric)
PREDICATE(isspace)
PREDICATE(istitle)
PREDICATE(isupper)
PREDICATE(isidentifier)
PREDICATE(isprintable)

// CPython full case mappings produce at most three code points per input.
#define CASE(fn) EXPORT(fn) Py_UCS4 *fn(int n) { \
    Py_UCS4 maxchar = 0; \
    output.data = calloc(n, 3 * sizeof(Py_UCS4)); \
    if (output.data) output.length = do_##fn(4, input.data, n, output.data, &maxchar); \
    free(input.data); \
    return output.data; \
}
CASE(title)
CASE(upper)
CASE(lower)
CASE(casefold)
CASE(swapcase)
CASE(capitalize)
