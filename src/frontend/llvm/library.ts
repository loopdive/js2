// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program that clang has translated calls, and our C library has not under that name. `__own_` stands before
 * the name of a function that is an operator in our C. The others are those of the C++ library, under their names in
 * the machine's code.
 */
export const LLVM_LIBRARY = String.raw`
#include <ctype.h>
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

float __own_expf(float x) { return expf(x); }
float __own_logf(float x) { return logf(x); }
float __own_sinf(float x) { return sinf(x); }
float __own_cosf(float x) { return cosf(x); }
float __own_tanhf(float x) { return tanhf(x); }
float __own_sqrtf(float x) { return sqrtf(x); }
float __own_powf(float x, float y) { return powf(x, y); }
double __own_sqrt(double x) { return sqrt(x); }
double __own_exp(double x) { return exp(x); }
double __own_log(double x) { return log(x); }
double __own_pow(double x, double y) { return pow(x, y); }
double nan(const char *tag) { return 0.0 / 0.0; }

long __isoc23_strtol(const char *text, char **end, int base) { return strtol(text, end, base); }
void __assert_fail(const char *condition, const char *file, unsigned int line, const char *function) {
  fflush(stdout);
  fprintf(stderr, "%s:%u: %s: Assertion \`%s' failed.\n", file, line, function, condition);
  abort();
}

/* No directory can be listed or made yet. */
void *opendir(const char *path) { return NULL; }
void *readdir(void *directory) { return NULL; }
int closedir(void *directory) { return -1; }
int mkdir(const char *path, unsigned int mode) { return -1; }
int stat(const char *path, void *to) { return access(path, 0); }
int remove(const char *path) { return -1; }

static void __fail(const char *what) {
  fflush(stdout);
  fprintf(stderr, "%s\n", what);
  abort();
}
void *_Znwj(unsigned int size) {
  void *address = malloc(size ? size : 1);
  if (!address) __fail("out of memory");
  return address;
}
void *_Znaj(unsigned int size) { return _Znwj(size); }
void _ZdlPv(void *address) { free(address); }
void _ZdlPvj(void *address, unsigned int size) { free(address); }
void _ZdaPv(void *address) { free(address); }
void _ZdaPvj(void *address, unsigned int size) { free(address); }
void _ZSt20__throw_length_errorPKc(const char *what) { __fail(what); }
void _ZSt28__throw_bad_array_new_lengthv(void) { __fail("the length of an array does not fit"); }
void _ZSt17__throw_bad_allocv(void) { __fail("out of memory"); }
void _ZSt21__glibcxx_assert_failPKciS0_S0_(const char *file, int line, const char *function, const char *condition) {
  __assert_fail(condition, file, line, function);
}

/* std::unordered_map: whether a table with so many places gets a larger one for that many more, and how large. */
struct __rehash { unsigned char needed; unsigned int size; };
struct __policy { float most; unsigned int next; };
static int __is_prime(unsigned int number) {
  for (unsigned int by = 2; by * by <= number; by++) if (number % by == 0) return 0;
  return number > 1;
}
void _ZNKSt8__detail20_Prime_rehash_policy14_M_need_rehashEjjj(struct __rehash *to, struct __policy *policy,
                                                               unsigned int places, unsigned int elements,
                                                               unsigned int more) {
  to->needed = 0;
  to->size = 0;
  if (elements + more <= policy->next) return;
  unsigned int wanted = (unsigned int)((elements + more) / policy->most) + 1;
  if (wanted >= places) {
    if (wanted < 2 * places) wanted = 2 * places;
    if (wanted < 13) wanted = 13;
    while (!__is_prime(wanted)) wanted++;
    to->needed = 1;
    to->size = wanted;
  }
  policy->next = (unsigned int)((to->needed ? wanted : places) * policy->most);
}
`.replaceAll("\\`", "`");
