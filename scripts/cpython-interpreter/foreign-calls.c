// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What `_ctypes` asks of the system and of libffi. Its types work, such as `sizeof(c_long)` and structures. There are no
// other libraries to load.
#include <dlfcn.h>
#include <ffi.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

extern char __heap_base;

static const char *reason;

/** `ctypes.pythonapi` opens the program itself. */
void *dlopen(const char *name, int flags) {
  if (!name || !*name) return (void *)&reason;
  reason = "a program in WebAssembly has no other libraries";
  return NULL;
}
void *dlsym(void *restrict library, const char *restrict name) {
  reason = "a program in WebAssembly does not know its own functions by name";
  return NULL;
}
int dlclose(void *library) { return 0; }
char *dlerror(void) {
  char *last = (char *)reason;
  reason = NULL;
  return last;
}

// What can be called are C functions of `_ctypes` itself, such as `memmove`, and Python functions behind a C type. All
// numbers of the former are as wide as an address.

ffi_status ffi_prep_cif(ffi_cif *cif, ffi_abi abi, unsigned int count, ffi_type *result, ffi_type **arguments) {
  *cif = (ffi_cif){.abi = abi, .nargs = count, .arg_types = arguments, .rtype = result};
  return FFI_OK;
}

ffi_status ffi_prep_closure_loc(ffi_closure *closure, ffi_cif *cif, void (*function)(ffi_cif *, void *, void **, void *),
                                void *data, void *code) {
  closure->cif = cif;
  closure->fun = function;
  closure->user_data = data;
  return FFI_OK;
}

/** The address of the closure stands for its code. No function has such an address: the stack is below the closures. */
void *ffi_closure_alloc(size_t size, void **code) { return *code = malloc(size); }
void ffi_closure_free(void *closure) { free(closure); }

void ffi_call(ffi_cif *cif, void (*function)(void), void *result, void **arguments) {
  ffi_closure *closure = (ffi_closure *)function;
  if ((uintptr_t)closure > (uintptr_t)&__heap_base) return closure->fun(closure->cif, result, arguments, closure->user_data);
  uint32_t words[3] = {0};
  for (unsigned int i = 0; i < cif->nargs; i++) {
    if (i == 3 || cif->arg_types[i]->size != sizeof(uint32_t)) __builtin_trap();
    words[i] = *(uint32_t *)arguments[i];
  }
  *(uint32_t *)result = cif->nargs == 3   ? ((uint32_t(*)(uint32_t, uint32_t, uint32_t))function)(words[0], words[1], words[2])
                        : cif->nargs == 2 ? ((uint32_t(*)(uint32_t, uint32_t))function)(words[0], words[1])
                                          : ((uint32_t(*)(uint32_t))function)(words[0]);
}
