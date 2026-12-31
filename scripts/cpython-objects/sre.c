// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Single synchronous call. The input is a vector of 32-bit code points or
// zero-extended bytes. Both use the UCS4 matcher with the original opcodes.
#include <assert.h>
#include <ctype.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>
typedef uint8_t Py_UCS1;
typedef uint16_t Py_UCS2;
typedef uint32_t Py_UCS4;
typedef int32_t Py_ssize_t;
typedef void PyObject;
typedef void *Py_buffer;
#define PY_SSIZE_T_MAX INT32_MAX
#define SIZEOF_VOID_P 4
#define SIZEOF_SIZE_T 4
#define PyMem_Malloc malloc
#define PyMem_Free free
#define PyMem_Realloc realloc
#define Py_ISDIGIT isdigit
#define Py_ISSPACE isspace
#define Py_ISALNUM isalnum
#define Py_TOLOWER tolower
#include "types.h"
#define Py_UNICODE_ISDECIMAL _PyUnicode_IsDecimalDigit
#define Py_UNICODE_ISSPACE _PyUnicode_IsWhitespace
#define Py_UNICODE_ISLINEBREAK _PyUnicode_IsLinebreak
#define Py_UNICODE_TOLOWER _PyUnicode_ToLowercase
#define Py_UNICODE_TOUPPER _PyUnicode_ToUppercase
#define Py_UNICODE_ISALNUM(c) (_PyUnicode_IsAlpha(c) || _PyUnicode_IsDecimalDigit(c) || _PyUnicode_IsDigit(c) || _PyUnicode_IsNumeric(c))
#include "state.h"

// CPython checks signals periodically. Bound the work of a staged match.
static unsigned budget;
#define PyErr_CheckSignals() (--budget == 0)
#include "matcher.h"

#define API(name) __attribute__((export_name(#name)))
API(lower) unsigned lower(unsigned code) { return sre_lower_unicode(code); }
API(iscased) int iscased(unsigned code) {
    return code != sre_lower_unicode(code) || code != sre_upper_unicode(code);
}
API(reserve) void *reserve(size_t words) { return calloc(words, sizeof(SRE_CODE)); }
API(release) void release(void *block) { free(block); }
API(validate) int validate(SRE_CODE *code, int size, int groups) {
    return _validate_outer(code, code + size, groups);
}

// `out` receives lastindex and pairs of offsets for group zero and all captures.
// The caller owns the code, text and output buffers until run returns.
API(run) int execute(SRE_CODE *code, int size, int groups, Py_UCS4 *text,
                    int pos, int end, int mode, int advance, int *out) {
    if (validate(code, size, groups)) return SRE_ERROR_ILLEGAL;
    if (pos > end) return 0;
    SRE_STATE state = {0};
    state.beginning = text;
    state.start = state.ptr = text + pos;
    state.end = text + end;
    state.charsize = 4;
    state.lastindex = state.lastmark = -1;
    state.match_all = mode == 2;
    state.must_advance = advance;
    state.mark = calloc(2 * groups + 1, sizeof(void *));
    if (!state.mark) return SRE_ERROR_MEMORY;
    budget = 8192;
    int status = mode == 0 ? sre_ucs4_search(&state, code) : sre_ucs4_match(&state, code, 1);
    if (status > 0) {
        out[0] = state.lastindex;
        out[1] = (const Py_UCS4 *)state.start - text;
        out[2] = (const Py_UCS4 *)state.ptr - text;
        for (int i = 0; i < 2 * groups; i++) {
            out[i+3] = i <= state.lastmark && state.mark[i] ? (const Py_UCS4 *)state.mark[i] - text : -1;
        }
    }
    free(state.mark);
    repeat_pool_clear(&state);
    data_stack_dealloc(&state);
    return status;
}
