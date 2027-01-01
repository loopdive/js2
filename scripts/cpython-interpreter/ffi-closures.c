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

/** A callback can outlive its registration call. Keep its slot until Python frees it. */
#define SLOTS(X) X(0) X(1) X(2) X(3) X(4) X(5) X(6) X(7) X(8) X(9) X(10) X(11) X(12) X(13) X(14) X(15)
static ffi_closure *slots[16];
extern unsigned js2_scalar(const ffi_type *type);

static void invoke(unsigned index, void *result, void **arguments) {
  ffi_closure *closure = slots[index];
  if (closure) closure->fun(closure->cif, result, arguments, closure->user_data);
}

#define UNARY(name, type, i) \
  static type name##i(type a) { \
    type result = 0; \
    invoke(i, &result, (void *[]){&a}); \
    return result; \
  }
#define FIVE(name, type, i) \
  static type name##i(type a, type b, type c, type d, type e) { \
    type result = 0; \
    invoke(i, &result, (void *[]){&a, &b, &c, &d, &e}); \
    return result; \
  }
#define ENTRIES(i) \
  static void record##i(void *a) { invoke(i, NULL, (void *[]){a}); } \
  static void destroy##i(void *a) { invoke(i, NULL, (void *[]){&a}); } \
  static int compare##i(int a, int b) { \
    int result = 0; \
    invoke(i, &result, (void *[]){&a, &b}); \
    return result; \
  } \
  UNARY(word, int, i) UNARY(wide, long long, i) UNARY(real, double, i) \
  FIVE(words, int, i) FIVE(reals, double, i)
SLOTS(ENTRIES)

#define ROW(i) {destroy##i, word##i, wide##i, real##i, compare##i, words##i, reals##i, record##i},
static void *const entries[][8] = {SLOTS(ROW)};

/** The packed Wasm type has the return value in its low three bits. */
static void *trampoline(ffi_closure *closure, int kind) {
  const ffi_cif *cif = closure->cif;
  if (kind == 1) {
    // Python.h destructor parameters also require a pointer, not an arbitrary integer.
    if (cif->nargs != 1 || cif->arg_types[0]->type != FFI_TYPE_POINTER) return NULL;
    kind = 015;
  }
  static const unsigned shapes[] = {015, 011, 022, 044, 0111, 0111111, 0444444, 065};
  unsigned column = 0;
  while (column < sizeof shapes / sizeof *shapes && shapes[column] != kind) column++;
  if (column == sizeof shapes / sizeof *shapes || cif->nargs > 5) return NULL;
  unsigned signature = js2_scalar(cif->rtype);
  for (unsigned i = 0; i < cif->nargs; i++) {
    ffi_type *type = cif->arg_types[i];
    unsigned code = type->type == FFI_TYPE_STRUCT ? 6 : js2_scalar(type);
    if (!code) return NULL;
    signature |= code << (3 * (i + 1));
  }
  if (signature != kind) return NULL;
  if (closure->ftramp) return closure->ftramp;
  for (size_t i = 0; i < sizeof slots / sizeof *slots; i++) {
    if (slots[i]) continue;
    slots[i] = closure;
    return closure->ftramp = entries[i][column];
  }
  return NULL;
}

int js2_guest_pointer(ffi_fp function, unsigned argument, void *to, const void *from) {
  void *address;
  memcpy(&address, from, sizeof address);
  ffi_closure *closure = js2_callback(address);
  if (closure) {
    int kind = js2_callback_kind(function, argument);
    if (kind && !(address = trampoline(closure, kind))) return 0;
  }
  memcpy(to, &address, sizeof address);
  return 1;
}

void ffi_closure_free(void *address) {
  struct callback **link = &live;
  while (*link && *link != address) link = &(*link)->next;
  if (!*link) return;
  *link = (*link)->next;
  for (size_t i = 0; i < sizeof slots / sizeof *slots; i++)
    if (slots[i] == address) slots[i] = NULL;
  free(address);
}
