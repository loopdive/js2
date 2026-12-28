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
extern int js2_variadic_fixed(ffi_fp function);

ffi_status ffi_prep_cif(ffi_cif *cif, ffi_abi abi, unsigned count, ffi_type *result, ffi_type **arguments) {
  *cif = (ffi_cif){.abi = abi, .nargs = count, .arg_types = arguments, .rtype = result};
  return FFI_OK;
}

/** Three bits per value, result first. api.mjs checks the requested signature against the function table. */
extern int js2_invoke(ffi_fp function, uint64_t signature, const uint64_t *slots, void *result);

enum { WORD = 1, WIDE, SINGLE, DOUBLE, NOTHING };

static unsigned scalar(const ffi_type *type) {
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

static int call(ffi_cif *cif, ffi_fp function, void *result, void **arguments) {
  int variadic = js2_variadic_fixed(function);
  unsigned fixed = variadic < 0 ? cif->nargs : (unsigned)variadic;
  uint64_t signature = scalar(cif->rtype), slots[20];
  if (!signature || fixed > cif->nargs || fixed + (variadic >= 0) > 20) return 0;
  for (unsigned i = 0; i < fixed; i++) {
    ffi_type *type = cif->arg_types[i];
    unsigned kind = scalar(type);
    if (!kind) return 0;
    signature |= (uint64_t)kind << (3 * (i + 1));
    if (!store(function, i, &slots[i], type, arguments[i])) return 0;
  }
  // The trailing Wasm argument is a pointer to the packed, naturally aligned variadic arguments.
  if (variadic >= 0) {
    unsigned extra = cif->nargs - fixed;
    uint8_t *block = extra ? __builtin_alloca(8 * extra) : NULL;
    unsigned offset = 0;
    for (unsigned i = fixed; i < cif->nargs; i++) {
      ffi_type *type = cif->arg_types[i];
      if (!scalar(type) || type->size < 4 || type->type == FFI_TYPE_FLOAT) return 0;
      offset = (offset + type->alignment - 1) & -type->alignment;
      if (!store(function, i, block + offset, type, arguments[i])) return 0;
      offset += type->size;
    }
    slots[fixed] = (uintptr_t)block;
    signature |= (uint64_t)WORD << (3 * (fixed + 1));
  }
  if (js2_invoke(function, signature, slots, result)) return 1;
  // ctypes defaults to c_int, including for C routines called only for their side effects.
  // A failed signature check has executed nothing. Keep every argument type and try a void result.
  if (cif->rtype->type != FFI_TYPE_SINT32) return 0;
  memset(result, 0, sizeof(int));
  return js2_invoke(function, (signature & ~UINT64_C(7)) | NOTHING, slots, result);
}

void ffi_call(ffi_cif *cif, ffi_fp function, void *result, void **arguments) {
  ffi_closure *closure = js2_callback((const void *)function);
  if (closure) return closure->fun(closure->cif, result, arguments, closure->user_data);
  if (call(cif, function, result, arguments)) return;
  if (result) memset(result, 0, cif->rtype->size);
  PyErr_SetString(PyExc_TypeError, "unsupported or mismatched WebAssembly function signature");
}
