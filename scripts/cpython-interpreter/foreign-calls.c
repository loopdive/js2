// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The libffi entry points used by _ctypes. The guest uses Wasm32 pointers and passes unnamed arguments in memory.
#include <Python.h>
#include <ffi.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

extern ffi_closure *js2_callback(const void *address);
extern int js2_guest_pointer(ffi_fp function, unsigned argument, void *to, const void *from);
extern int js2_numeric_arity(ffi_fp function);
extern int js2_extension_arity(ffi_fp function);
extern int js2_variadic_fixed(ffi_fp function);

ffi_status ffi_prep_cif(ffi_cif *cif, ffi_abi abi, unsigned count, ffi_type *result, ffi_type **arguments) {
  *cif = (ffi_cif){.abi = abi, .nargs = count, .arg_types = arguments, .rtype = result};
  return FFI_OK;
}

/** Three bits per value, result first. api.mjs checks the requested signature against the function table. */
extern int js2_invoke(ffi_fp function, uint64_t signature, const uint64_t *slots, void *result);

enum { WORD = 1, WIDE, SINGLE, DOUBLE, NOTHING };

unsigned js2_scalar(const ffi_type *type) {
  switch (type->type) {
    case FFI_TYPE_VOID: return NOTHING;
    case FFI_TYPE_DOUBLE: return DOUBLE;
    case FFI_TYPE_FLOAT: return SINGLE;
    case FFI_TYPE_SINT64: case FFI_TYPE_UINT64: return WIDE;
    case FFI_TYPE_INT: case FFI_TYPE_POINTER:
    case FFI_TYPE_SINT8: case FFI_TYPE_UINT8:
    case FFI_TYPE_SINT16: case FFI_TYPE_UINT16:
    case FFI_TYPE_SINT32: case FFI_TYPE_UINT32: return WORD;
    default: return 0;
  }
}

/** Wasm promotes small integer arguments to a full word. */
static int store(ffi_fp function, unsigned argument, void *to, const ffi_type *type, const void *from) {
  uint32_t word;
  switch (type->type) {
    case FFI_TYPE_POINTER: return js2_guest_pointer(function, argument, to, from);
    case FFI_TYPE_SINT8: word = *(const int8_t *)from; break;
    case FFI_TYPE_UINT8: word = *(const uint8_t *)from; break;
    case FFI_TYPE_SINT16: word = *(const int16_t *)from; break;
    case FFI_TYPE_UINT16: word = *(const uint16_t *)from; break;
    default: memcpy(to, from, type->size); return 1;
  }
  memcpy(to, &word, sizeof word);
  return 1;
}

/** The Wasm C ABI unwraps a single scalar field, but passes other records indirectly. */
static const ffi_type *unwrapped(const ffi_type *type) {
  while (type->type == FFI_TYPE_STRUCT && type->elements && type->elements[0] &&
         !type->elements[1] && type->elements[0]->size == type->size)
    type = type->elements[0];
  return type;
}

struct frame {
  uint64_t signature, slots[20];
  unsigned count;
};

static int push(struct frame *frame, unsigned kind, const void *value, size_t size) {
  if (!kind || frame->count == 20 || size > 8) return 0;
  memcpy(&frame->slots[frame->count++], value, size);
  frame->signature |= (uint64_t)kind << (3 * frame->count);
  return 1;
}

static int argument(struct frame *frame, ffi_fp function, unsigned i, const ffi_type *type,
                    const void *value, void **copy) {
  type = unwrapped(type);
  if (type->type == FFI_TYPE_STRUCT) {
    // A homogeneous floating-point record can supply the registers of a
    // scalar math function. Check its fields and layout before unpacking.
    int n = js2_numeric_arity(function);
    if (n > 1 && type->elements && type->elements[0]) {
      ffi_type *first = type->elements[0];
      if ((first->type != FFI_TYPE_DOUBLE && first->type != FFI_TYPE_FLOAT) ||
          type->size != n * first->size) return 0;
      for (int j = 0; j < n; j++) {
        if (!type->elements[j] || type->elements[j]->type != first->type ||
            !push(frame, js2_scalar(first), (const char *)value + j * first->size, first->size)) return 0;
      }
      return !type->elements[n];
    }
    // The callee may mutate its private copy, even for small records.
    *copy = malloc(type->size);
    if (!*copy) return 0;
    memcpy(*copy, value, type->size);
    return push(frame, WORD, copy, sizeof *copy);
  }
  if (type->type == FFI_TYPE_LONGDOUBLE)
    return type->size == 16 && push(frame, WIDE, value, 8) && push(frame, WIDE, (const char *)value + 8, 8);
  unsigned kind = js2_scalar(type);
  uint64_t slot = 0;
  return kind && type->size <= sizeof slot && store(function, i, &slot, type, value) &&
         push(frame, kind, &slot, sizeof slot);
}

static int call(ffi_cif *cif, ffi_fp function, void *result, void **arguments, void **copies) {
  int variadic = js2_variadic_fixed(function);
  unsigned fixed = variadic < 0 ? cif->nargs : (unsigned)variadic;
  if (fixed > cif->nargs || fixed > 20) return 0;
  const ffi_type *rtype = unwrapped(cif->rtype);
  int indirect = rtype->type == FFI_TYPE_STRUCT || rtype->type == FFI_TYPE_LONGDOUBLE;
  struct frame frame = {.signature = indirect ? NOTHING : js2_scalar(rtype)};
  if (!frame.signature || (indirect && (!result || !push(&frame, WORD, &result, sizeof result)))) return 0;
  // ctypes permits trailing arguments to a cdecl library function. Only
  // discard whole arguments after all declared machine parameters are filled.
  int arity = variadic < 0 && (fixed || indirect) ? js2_extension_arity(function) : -1;
  for (unsigned i = 0; i < fixed; i++) {
    if (arity >= 0 && frame.count == (unsigned)arity) break;
    if (!argument(&frame, function, i, cif->arg_types[i], arguments[i], &copies[i])) return 0;
  }
  // The trailing Wasm argument is a pointer to the packed, naturally aligned variadic arguments.
  if (variadic >= 0) {
    unsigned extra = cif->nargs - fixed;
    uint8_t *block = extra ? __builtin_alloca(8 * extra) : NULL;
    unsigned offset = 0;
    for (unsigned i = fixed; i < cif->nargs; i++) {
      ffi_type *type = cif->arg_types[i];
      if (!js2_scalar(type) || type->size < 4 || type->type == FFI_TYPE_FLOAT) return 0;
      offset = (offset + type->alignment - 1) & -type->alignment;
      if (!store(function, i, block + offset, type, arguments[i])) return 0;
      offset += type->size;
    }
    if (!push(&frame, WORD, &block, sizeof block)) return 0;
  }
  uint64_t signature = frame.signature;
  const uint64_t *slots = frame.slots;
  if (js2_invoke(function, signature, slots, result)) return 1;
  // restype = None explicitly discards a scalar result. Never write into a void result buffer.
  if (cif->rtype->type == FFI_TYPE_VOID) {
    uint64_t ignored;
    for (unsigned type = WORD; type <= DOUBLE; type++)
      if (js2_invoke(function, (signature & ~UINT64_C(7)) | type, slots, &ignored)) return 1;
    return 0;
  }
  // ctypes defaults to c_int, including for C routines called only for their side effects.
  // A failed signature check has executed nothing. Keep every argument type and try a void result.
  if (cif->rtype->type != FFI_TYPE_SINT32) return 0;
  memset(result, 0, sizeof(int));
  return js2_invoke(function, (signature & ~UINT64_C(7)) | NOTHING, slots, result);
}

void ffi_call(ffi_cif *cif, ffi_fp function, void *result, void **arguments) {
  ffi_closure *closure = js2_callback((const void *)function);
  if (closure) return closure->fun(closure->cif, result, arguments, closure->user_data);
  void *copies[20] = {0};
  int ok = call(cif, function, result, arguments, copies);
  for (unsigned i = 0; i < cif->nargs && i < 20; i++) free(copies[i]);
  if (ok) return;
  if (result) memset(result, 0, cif->rtype->size);
  PyErr_SetString(PyExc_TypeError, "unsupported or mismatched WebAssembly function signature");
}
