// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/* CPython buffer and error adapters for the original binascii implementations. */
#include <assert.h>
#include <limits.h>
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
typedef int32_t Py_ssize_t;
typedef uint8_t Py_UCS1;
typedef struct { void *buf; Py_ssize_t len; } Py_buffer;
typedef struct { char *bytes; int length, kind; } PyObject;
typedef struct { int Error; } binascii_state;
static binascii_state state = {1};
static binascii_state *get_binascii_state(PyObject *module) { return &state; }
static char message[192];
static int failure;
enum { PyExc_ValueError=2, PyExc_TypeError=3 };
static void PyErr_SetString(int kind, const char *s) {
    failure = kind;
    size_t n = strlen(s); if (n >= sizeof(message)) __builtin_trap();
    memcpy(message, s, n+1);
}
static void PyErr_Format(int kind, const char *format, Py_ssize_t n) {
    // The only format in the CPython codec routines is a base64 length.
    const char *placeholder = strstr(format, "%zd");
    if (!placeholder || n < 0) __builtin_trap();
    char reverse[10]; unsigned count = 0;
    do { reverse[count++]='0'+n%10; n/=10; } while(n);
    size_t i = placeholder - format;
    if (i+count+strlen(placeholder+3) >= sizeof(message)) __builtin_trap();
    memcpy(message, format, i);
    while(count) message[i++] = reverse[--count];
    strcpy(message+i,placeholder+3);
    failure=kind;
}
static PyObject *PyErr_NoMemory(void) { PyErr_SetString(4,""); return NULL; }
static PyObject output;
static unsigned integer;
static PyObject *PyLong_FromUnsignedLong(unsigned n) { integer = n; return &output; }
static PyObject *PyBytes_FromStringAndSize(const char *data, Py_ssize_t len) {
    if (len < 0 || output.bytes) __builtin_trap();
    output.bytes = malloc((size_t)len+1);
    if (!output.bytes) return PyErr_NoMemory();
    if (data) memcpy(output.bytes, data, len);
    output.bytes[len]=0; output.length=len;
    return &output;
}
#define PyBytes_AS_STRING(x) ((x)->bytes)
#define Py_DECREF(x) ((void)0)
#define PyMem_Calloc(n,k) calloc((n)?(n):1,k)
#define PyMem_Free free
#define Py_BEGIN_ALLOW_THREADS
#define Py_END_ALLOW_THREADS
#define Py_CHARMASK(c) ((unsigned char)(c))
#define PY_SSIZE_T_MAX INT32_MAX
typedef PyObject *_PyBytesWriter;
#define _PyBytesWriter_Init(w) (*(w)=NULL)
#define _PyBytesWriter_Dealloc(w) ((void)0)
static void *_PyBytesWriter_Alloc(_PyBytesWriter *w, Py_ssize_t len) {
    *w=PyBytes_FromStringAndSize(NULL,len);
    return output.bytes;
}
static PyObject *_PyBytesWriter_Finish(_PyBytesWriter *w, void *end) {
    ptrdiff_t len=(char *)end-output.bytes;
    if (len<0 || len>output.length) __builtin_trap();
    output.length=len; output.bytes[len]=0;
    return *w;
}
#define PyObject_Length(x) ((x)->length)
#define PyUnicode_Check(x) ((x)->kind>0)
#define PyUnicode_KIND(x) ((x)->kind)
#define PyUnicode_1BYTE_KIND 1
#define PyUnicode_READ_CHAR(x,i) ((unsigned char)(x)->bytes[i])
#define PyBytes_Check(x) ((x)->kind==0)
#define PyUnicode_New(n,m) PyBytes_FromStringAndSize(NULL,n)
#define PyUnicode_1BYTE_DATA(x) ((Py_UCS1 *)(x)->bytes)
#define _Py_ABS_CAST(t,n) ((n)<0 ? (t)0-(t)(n) : (t)(n))
static const char Py_hexdigits[]="0123456789abcdef";
#include "digits.h"
#include "hex.h"
#include "binary.h"

#define EXPORT(name) __attribute__((export_name(#name)))
static Py_buffer input;
EXPORT(reset) void reset(void) {
    free(input.buf);free(output.bytes);
    input=(Py_buffer){0};output=(PyObject){0};failure=0;message[0]=0;integer=0;
}
EXPORT(reserve) void *reserve(unsigned n) {
    reset();
    if (n>0x1ffffff) return NULL;
    input.buf=malloc(n+1);input.len=n;
    if (input.buf) ((char *)input.buf)[n]=0;
    return input.buf;
}
EXPORT(apply) int apply(int op, int a, int b, int c) {
    if (!input.buf || output.bytes) __builtin_trap();
    char sep=(char)b;
    PyObject separator={&sep,1,c};
    PyObject *result=NULL;
    switch(op) {
        case 0: result=binascii_a2b_hex_impl(NULL,&input);break;
        case 1: result=binascii_b2a_hex_impl(NULL,&input,b<0?NULL:&separator,a);break;
        case 2: result=binascii_a2b_base64_impl(NULL,&input,a);break;
        case 3: result=binascii_b2a_base64_impl(NULL,&input,a);break;
        case 4: result=binascii_a2b_uu_impl(NULL,&input);break;
        case 5: result=binascii_b2a_uu_impl(NULL,&input,a);break;
        case 6: result=binascii_a2b_qp_impl(NULL,&input,a);break;
        case 7: result=binascii_b2a_qp_impl(NULL,&input,a,b,c);break;
        case 8: result=binascii_crc_hqx_impl(NULL,&input,a);break;
        case 9: integer=binascii_crc32_impl(NULL,&input,a);return 0;
        default: __builtin_trap();
    }
    if (!result && !failure) __builtin_trap();
    return failure;
}
EXPORT(bytes) const char *bytes(void) { return failure ? message : output.bytes; }
EXPORT(length) unsigned length(void) { return failure ? strlen(message) : output.length; }
EXPORT(number) unsigned number(void) { return integer; }
