// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Only take addresses here. wasm-ld chooses a table index for each function and a memory offset for each object.
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>

#define FUNCTION(name) extern void api_##name(void) __asm__(#name);
#define DATA(name) extern char api_##name __asm__(#name);
#include "symbols.inc"
#undef FUNCTION
#undef DATA

struct symbol {
  const char *name;
  void *address;
};

#define FUNCTION(name) {#name, (void *)&api_##name},
#define DATA(name) FUNCTION(name)
static const struct symbol symbols[] = {
#include "symbols.inc"
};

/** 1 for a destructor, -1 for other function pointers, 0 for ordinary data. */
int js2_callback_kind(void (*function)(void), unsigned argument) {
  static const struct { void (*function)(void); unsigned argument; int kind; } callbacks[] = {
#include "callbacks.inc"
  };
  for (size_t i = 0; i < sizeof callbacks / sizeof *callbacks; i++)
    if (callbacks[i].function == function && callbacks[i].argument == argument) return callbacks[i].kind;
  return 0;
}

/** Wasm lowers the unnamed arguments to one final pointer, even for an empty list. */
int js2_variadic_fixed(void (*function)(void)) {
  static const struct { void (*function)(void); int fixed; } variadic[] = {
#include "variadic.inc"
  };
  for (size_t i = 0; i < sizeof variadic / sizeof *variadic; i++)
    if (variadic[i].function == function) return variadic[i].fixed;
  return -1;
}

static int compare(const void *name, const void *entry) {
  return strcmp(name, ((const struct symbol *)entry)->name);
}

static const char *reason;

/** ctypes.pythonapi opens the program itself. */
void *dlopen(const char *name, int flags) {
  if (!name || !*name) return (void *)&reason;
  reason = "a program in WebAssembly has no other libraries";
  return NULL;
}

void *dlsym(void *restrict library, const char *restrict name) {
  if (library == &reason) {
    const struct symbol *found = bsearch(name, symbols, sizeof symbols / sizeof *symbols, sizeof *symbols, compare);
    if (found) return found->address;
  }
  reason = "symbol not found in the embedded Python API";
  return NULL;
}

int dlclose(void *library) { return 0; }

char *dlerror(void) {
  char *last = (char *)reason;
  reason = NULL;
  return last;
}
