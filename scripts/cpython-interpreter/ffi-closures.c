// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Python can call a closure through its address directly. C needs an index in Wasm's function table instead.
#include <ffi.h>
#include <stdlib.h>
#include <string.h>

extern int js2_callback_kind(ffi_fp function, unsigned argument);

struct callback {
  ffi_closure closure;
  struct callback *next;
};

static struct callback *live;

ffi_closure *js2_callback(const void *address) {
  for (struct callback *item = live; item; item = item->next)
    if (item == address) return &item->closure;
  return NULL;
}

void *ffi_closure_alloc(size_t size, void **code) {
  struct callback *item = calloc(1, sizeof *item);
  if (!item) return NULL;
  item->next = live;
  live = item;
  return *code = &item->closure;
}

ffi_status ffi_prep_closure_loc(ffi_closure *closure, ffi_cif *cif, void (*function)(ffi_cif *, void *, void **, void *),
                                void *data, void *code) {
  closure->cif = cif;
  closure->fun = function;
  closure->user_data = data;
  return FFI_OK;
}

/** A destructor can outlive its registration call. Keep its slot until Python frees the callback. */
#define SLOTS(X) X(0) X(1) X(2) X(3) X(4) X(5) X(6) X(7) X(8) X(9) X(10) X(11) X(12) X(13) X(14) X(15)
static ffi_closure *destructors[16];

static void invoke(ffi_closure *closure, void *argument) {
  if (!closure) return;
  void *arguments[] = {&argument};
  closure->fun(closure->cif, NULL, arguments, closure->user_data);
}

#define DESTRUCTOR(i) static void destroy_##i(void *p) { invoke(destructors[i], p); }
SLOTS(DESTRUCTOR)
#define ENTRY(i) destroy_##i,

static int destructor(ffi_closure *closure) {
  const ffi_cif *cif = closure->cif;
  if (cif->rtype->type != FFI_TYPE_VOID || cif->nargs != 1 || cif->arg_types[0]->type != FFI_TYPE_POINTER) return 0;
  static void (*const entries[])(void *) = {SLOTS(ENTRY)};
  if (!closure->ftramp) {
    for (size_t i = 0; i < sizeof entries / sizeof *entries; i++) {
      if (destructors[i]) continue;
      destructors[i] = closure;
      closure->ftramp = entries[i];
      break;
    }
  }
  return closure->ftramp != NULL;
}

int js2_guest_pointer(ffi_fp function, unsigned argument, void *to, const void *from) {
  void *address;
  memcpy(&address, from, sizeof address);
  ffi_closure *closure = js2_callback(address);
  if (closure) {
    int kind = js2_callback_kind(function, argument);
    if (kind < 0 || (kind && !destructor(closure))) return 0;
    if (kind) address = closure->ftramp;
  }
  memcpy(to, &address, sizeof address);
  return 1;
}

void ffi_closure_free(void *address) {
  struct callback **link = &live;
  while (*link && *link != address) link = &(*link)->next;
  if (!*link) return;
  *link = (*link)->next;
  for (size_t i = 0; i < sizeof destructors / sizeof *destructors; i++)
    if (destructors[i] == address) destructors[i] = NULL;
  free(address);
}
