// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Only take addresses here. wasm-ld chooses a table index for each function and a memory offset for each object.
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "tree.h"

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

struct parameter {
  void (*function)(void);
  unsigned argument;
  int kind;
  struct parameter *next;
};

static struct parameter *parameters;

/** Only the linker installs callback declarations, before Python starts. */
__attribute__((export_name("js2_add_callback")))
int js2_add_callback(void (*function)(void), unsigned argument, int kind) {
  struct parameter *slot = malloc(sizeof *slot);
  if (!slot) return 0;
  *slot = (struct parameter){function, argument, kind, parameters};
  parameters = slot;
  return 1;
}

/** 0 for data, 1 for Python destructors, -1 for unsupported callbacks, otherwise a packed type. */
int js2_callback_kind(void (*function)(void), unsigned argument) {
  static const struct { void (*function)(void); unsigned argument; int kind; } callbacks[] = {
#include "callbacks.inc"
  };
  for (size_t i = 0; i < sizeof callbacks / sizeof *callbacks; i++)
    if (callbacks[i].function == function && callbacks[i].argument == argument) return callbacks[i].kind;
  for (struct parameter *slot = parameters; slot; slot = slot->next)
    if (slot->function == function && slot->argument == argument) return slot->kind;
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

struct initializer {
  int arity;
  struct inode *file;
  struct symbol entry;
  struct initializer *next;
};

static struct initializer *initializers;

/** The compiler has already linked this code and installed its image as a read-only file. */
__attribute__((export_name("js2_add_initializer")))
int js2_add_initializer(struct inode *file, const char *name, void *address, int arity) {
  struct initializer *init = malloc(sizeof *init);
  if (!init) return 0;
  *init = (struct initializer){arity, file, {name, address}, initializers};
  initializers = init;
  return 1;
}

/** Number of machine parameters, including result addresses and split long doubles. */
int js2_extension_arity(void (*function)(void)) {
  for (struct initializer *init = initializers; init; init = init->next)
    if (init->arity >= 0 && init->entry.address == (void *)function) return init->arity;
  return -1;
}

int js2_numeric_arity(void (*function)(void)) {
  static const struct { void (*function)(void); int arity; } numeric[] = {
#include "numeric.inc"
  };
  for (size_t i = 0; i < sizeof numeric / sizeof *numeric; i++)
    if (numeric[i].function == function) return numeric[i].arity;
  return -1;
}

/** CPython uses the same path for each module in an extension. A copy has no linked code. */
void *dlopen(const char *name, int flags) {
  if (!name || !*name) return (void *)&reason;
  struct stat info;
  if (!stat(name, &info) && S_ISREG(info.st_mode)) {
    for (struct initializer *init = initializers; init; init = init->next)
      if (init->file->number == info.st_ino) return init->file;
  }
  reason = "library not linked into this program";
  return NULL;
}

void *dlsym(void *restrict library, const char *restrict name) {
  if (library == &reason) {
    const struct symbol *found = bsearch(name, symbols, sizeof symbols / sizeof *symbols, sizeof *symbols, compare);
    if (found) return found->address;
  } else {
    for (struct initializer *init = initializers; init; init = init->next)
      if (init->file == library && !strcmp(init->entry.name, name)) return init->entry.address;
  }
  reason = "symbol not found in the linked library";
  return NULL;
}

int dlclose(void *library) { return 0; }

char *dlerror(void) {
  char *last = (char *)reason;
  reason = NULL;
  return last;
}
