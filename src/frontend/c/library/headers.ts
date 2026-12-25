// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The headers of the C library. They declare what `library.ts` defines, and some functions that it does not have. */

const NULL = "#define NULL ((void *)0)";
const FILE_TYPES = `
typedef struct __file FILE;
typedef long off_t;`;

const HEADER_TEXTS: Readonly<Record<string, string>> = {
  "stddef.h": `
${NULL}
typedef unsigned long size_t;
typedef long ptrdiff_t;
typedef int wchar_t;
#define offsetof(type, member) ((size_t)&((type *)0)->member)
`,
  "stdint.h": `
typedef signed char int8_t;
typedef short int16_t;
typedef int int32_t;
typedef long long int64_t;
typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef unsigned long long uint64_t;
typedef long intptr_t;
typedef unsigned long uintptr_t;
typedef long long intmax_t;
typedef unsigned long long uintmax_t;
#define INT8_MAX 127
#define INT16_MAX 32767
#define INT32_MAX 2147483647
#define INT32_MIN (-2147483647 - 1)
#define INT64_MAX 9223372036854775807ll
#define INT64_MIN (-9223372036854775807ll - 1)
#define UINT8_MAX 255
#define UINT16_MAX 65535
#define UINT32_MAX 4294967295u
#define UINT64_MAX 18446744073709551615ull
#define SIZE_MAX 4294967295ul
`,
  "inttypes.h": `
#include <stdint.h>
#define PRId32 "d"
#define PRIu32 "u"
#define PRId64 "lld"
#define PRIu64 "llu"
#define PRIx64 "llx"
`,
  "stdbool.h": `
#define bool _Bool
#define true 1
#define false 0
`,
  "limits.h": `
#define CHAR_BIT 8
#define CHAR_MIN (-128)
#define CHAR_MAX 127
#define UCHAR_MAX 255
#define SHRT_MAX 32767
#define SHRT_MIN (-32768)
#define USHRT_MAX 65535
#define INT_MAX 2147483647
#define INT_MIN (-2147483647 - 1)
#define UINT_MAX 4294967295u
#define LONG_MAX 2147483647l
#define LONG_MIN (-2147483647l - 1)
#define ULONG_MAX 4294967295ul
#define LLONG_MAX 9223372036854775807ll
#define LLONG_MIN (-9223372036854775807ll - 1)
#define ULLONG_MAX 18446744073709551615ull
`,
  "float.h": `
#define FLT_MAX 3.40282346638528859812e+38f
#define FLT_MIN 1.17549435082228750797e-38f
#define FLT_EPSILON 1.1920928955078125e-7f
#define DBL_MAX 1.79769313486231570815e+308
#define DBL_MIN 2.22507385850720138309e-308
#define DBL_EPSILON 2.22044604925031308085e-16
`,
  "stdarg.h": `
typedef __builtin_va_list va_list;
#define va_start(list, last) ((list) = __builtin_rest())
#define va_arg(list, type) __builtin_va_arg(list, type)
#define va_copy(to, from) ((to) = (from))
#define va_end(list) ((void)0)
`,
  "assert.h": `
#undef assert
#ifdef NDEBUG
#define assert(condition) ((void)0)
#else
void __assert_failed(const char *condition, const char *file, int line);
#define assert(condition) ((condition) ? (void)0 : __assert_failed(#condition, __FILE__, __LINE__))
#endif
`,
  "ctype.h": `
int isalnum(int c); int isalpha(int c); int isdigit(int c); int islower(int c); int isprint(int c);
int ispunct(int c); int isspace(int c); int isupper(int c); int isxdigit(int c); int tolower(int c); int toupper(int c);
`,
  "errno.h": `
extern int errno;
#define ENOENT 2
#define ENOMEM 12
#define EINVAL 22
#define ERANGE 34
`,
  "string.h": `
#include <stddef.h>
void *memcpy(void *to, const void *from, size_t size);
void *memmove(void *to, const void *from, size_t size);
void *memset(void *to, int byte, size_t size);
void *memchr(const void *from, int byte, size_t size);
int memcmp(const void *a, const void *b, size_t size);
size_t strlen(const char *text);
int strcmp(const char *a, const char *b);
int strncmp(const char *a, const char *b, size_t size);
char *strcpy(char *to, const char *from);
char *strncpy(char *to, const char *from, size_t size);
char *strcat(char *to, const char *from);
char *strchr(const char *text, int c);
char *strrchr(const char *text, int c);
char *strstr(const char *text, const char *part);
char *strdup(const char *text);
char *strerror(int number);
`,
  "stdlib.h": `
#include <stddef.h>
#define EXIT_SUCCESS 0
#define EXIT_FAILURE 1
#define RAND_MAX 2147483647
void *malloc(size_t size);
void *calloc(size_t count, size_t size);
void *realloc(void *block, size_t size);
void free(void *block);
void exit(int status);
void abort(void);
int abs(int number);
long labs(long number);
int atoi(const char *text);
long atol(const char *text);
double atof(const char *text);
long strtol(const char *text, char **end, int base);
double strtod(const char *text, char **end);
int rand(void);
void srand(unsigned int seed);
char *getenv(const char *name);
`,
  "stdio.h": `
#include <stddef.h>
#include <stdarg.h>
${FILE_TYPES}
extern FILE *stdin;
extern FILE *stdout;
extern FILE *stderr;
#define EOF (-1)
#define SEEK_SET 0
#define SEEK_CUR 1
#define SEEK_END 2
FILE *fopen(const char *path, const char *mode);
int fclose(FILE *file);
size_t fread(void *to, size_t size, size_t count, FILE *file);
size_t fwrite(const void *from, size_t size, size_t count, FILE *file);
int fseek(FILE *file, long offset, int from);
long ftell(FILE *file);
void rewind(FILE *file);
int feof(FILE *file);
int ferror(FILE *file);
int fflush(FILE *file);
int fgetc(FILE *file);
#define getc(file) fgetc(file)
#define getchar() fgetc(stdin)
char *fgets(char *to, int size, FILE *file);
int fputc(int c, FILE *file);
int putchar(int c);
int fputs(const char *text, FILE *file);
int puts(const char *text);
int printf(const char *format, ...);
int fprintf(FILE *file, const char *format, ...);
int sprintf(char *to, const char *format, ...);
int snprintf(char *to, size_t size, const char *format, ...);
int vprintf(const char *format, va_list list);
int vfprintf(FILE *file, const char *format, va_list list);
int vsnprintf(char *to, size_t size, const char *format, va_list list);
void perror(const char *text);
`,
  "math.h": `
#define M_E 2.71828182845904523536
#define M_PI 3.14159265358979323846
#define M_PI_2 1.57079632679489661923
#define M_SQRT2 1.41421356237309504880
#define INFINITY ((float)(1e300 * 1e300))
#define HUGE_VAL (1e300 * 1e300)
#define NAN ((float)(0.0 / 0.0))
#define isnan(x) ((x) != (x))
#define isinf(x) (fabs(x) == HUGE_VAL)
#define isfinite(x) (fabs(x) < HUGE_VAL)
${[
  "sqrt",
  "fabs",
  "floor",
  "ceil",
  "trunc",
  "round",
  "exp",
  "expm1",
  "log",
  "log1p",
  "log2",
  "log10",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "sinh",
  "cosh",
  "tanh",
  "cbrt",
]
  .map((name) => `double ${name}(double x); float ${name}f(float x);`)
  .join("\n")}
${["pow", "atan2", "fmin", "fmax", "fmod"]
  .map((name) => `double ${name}(double x, double y); float ${name}f(float x, float y);`)
  .join("\n")}
`,
  "time.h": `
#include <stddef.h>
typedef long long time_t;
typedef long clock_t;
struct timespec { time_t tv_sec; long tv_nsec; };
#define CLOCK_REALTIME 0
#define CLOCK_MONOTONIC 1
#define CLOCKS_PER_SEC 1000000l
int clock_gettime(int clock, struct timespec *to);
time_t time(time_t *to);
clock_t clock(void);
`,
  "unistd.h": `
#include <stddef.h>
#define F_OK 0
#define R_OK 4
int access(const char *path, int mode);
int close(int descriptor);
`,
  "sys/types.h": `
#include <stddef.h>
#include <stdint.h>
typedef long off_t;
typedef unsigned int mode_t;
`,
  "sys/stat.h": `
#include <sys/types.h>
struct stat { unsigned long long st_size; unsigned int st_mode; };
int stat(const char *path, struct stat *to);
int mkdir(const char *path, mode_t mode);
`,
  "dirent.h": `
typedef struct __directory DIR;
struct dirent { char d_name[256]; };
DIR *opendir(const char *path);
struct dirent *readdir(DIR *directory);
int closedir(DIR *directory);
`,
  "glob.h": `
#include <stddef.h>
typedef struct { size_t gl_pathc; char **gl_pathv; size_t gl_offs; } glob_t;
#define GLOB_NOSPACE 1
#define GLOB_ABORTED 2
#define GLOB_NOMATCH 3
int glob(const char *pattern, int flags, int (*error)(const char *path, int number), glob_t *result);
void globfree(glob_t *result);
`,
  "arpa/inet.h": "",
};

const guarded = ([name, text]: [string, string]): readonly [string, string] => [
  name,
  name === "assert.h" ? text : `#pragma once\n${text}`,
];

export const HEADERS: ReadonlyMap<string, string> = new Map(Object.entries(HEADER_TEXTS).map(guarded));
