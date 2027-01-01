// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10384 ctypes and the embedded C API", { timeout: 60_000 }, () => {
  it("resolves real CPython functions and data in the guest only", async () => {
    const program = `import ctypes as c, sys
api = c.pythonapi
print(c.c_int.in_dll(api, "Py_OptimizeFlag").value == sys.flags.optimize)
print(c.py_object.in_dll(api, "PyExc_ValueError").value is ValueError)
print(c.cast(api["PyLong_AsLong"], c.c_void_p).value == c.cast(api.PyLong_AsLong, c.c_void_p).value)
for name in ("PyLong_AsLong_missing", "js2_allocate"):
    try:
        api[name]
    except AttributeError:
        print("missing", name)
try:
    c.CDLL("other.so")
except OSError:
    print("no external library")
api.Py_GetVersion.restype = c.c_char_p
print(api.Py_GetVersion().startswith(b"3.14."))`;
    expect(await linesOf(program)).toEqual([
      "True",
      "True",
      "True",
      "missing PyLong_AsLong_missing",
      "missing js2_allocate",
      "no external library",
      "True",
    ]);
  });

  it("calls CPython with pointers, 64-bit integers, doubles and a void return", async () => {
    const program = `import ctypes as c
api = c.pythonapi
def bind(name, result, *args):
    function = api[name]
    function.restype = result
    function.argtypes = args
    return function
integer = bind("PyLong_FromLongLong", c.py_object, c.c_longlong)
value = bind("PyLong_AsLongLong", c.c_longlong, c.py_object)
print(value(integer(-(1 << 60) + 71)))
floating = bind("PyFloat_AsDouble", c.c_double, c.py_object)
print(floating(bind("PyFloat_FromDouble", c.py_object, c.c_double)(-4.25)))
print(bind("PyComplex_FromDoubles", c.py_object, c.c_double, c.c_double)(3.5, 2.25))
obj = []
inc = bind("Py_IncRef", None, c.py_object)
dec = bind("Py_DecRef", None, c.py_object)
inc(obj)
dec(obj)
try:
    value("wrong type")
except TypeError:
    print("propagated")
print(bind("PyBytes_FromStringAndSize", c.py_object, c.c_char_p, c.c_size_t)(b"hello", 3))`;
    expect(await linesOf(program)).toEqual(["-1152921504606846905", "-4.25", "(3.5+2.25j)", "propagated", "b'hel'"]);
  });

  it("packs trailing arguments at their Wasm alignment", async () => {
    const program = `import ctypes as c
write = c.pythonapi.PyOS_snprintf
write.argtypes = c.c_char_p, c.c_size_t, c.c_char_p
buf = c.create_string_buffer(80)
print(write(buf, len(buf), b"ready"), buf.value)
length = write(buf, len(buf), b"%s %lld %d %.2f", b"size", c.c_longlong(1 << 42), -6, c.c_double(3.25))
print(length == len(buf.value), buf.value)`;
    expect(await linesOf(program)).toEqual(["5 b'ready'", "True b'size 4398046511104 -6 3.25'"]);
  });

  it("writes exactly once when ctypes defaults a void function's result to c_int", async () => {
    const program = `import ctypes as c, contextlib, io
out = io.StringIO()
with contextlib.redirect_stdout(out):
    write = c.pythonapi.PySys_WriteStdout
    write.argtypes = (c.c_char_p,)
    write(b"%s", c.c_char_p(b"first"))
    show = c.pythonapi.PySys_FormatStdout
    show.argtypes = (c.c_char_p,)
    show(b" %R", c.py_object("second"))
print(out.getvalue())`;
    expect(await linesOf(program)).toEqual(["first 'second'"]);
  });

  it("rejects a mismatched signature without trapping and preserves callbacks", async () => {
    const program = `import ctypes as c
for function in (c.pythonapi["PyLong_FromLong"], c.pythonapi["Py_OptimizeFlag"],
                 c.CDLL(None)["Py_GetVersion"], c.PYFUNCTYPE(c.c_int)(0xffffff)):
    function.restype = c.c_char_p
    function.argtypes = (c.c_double,)
    try:
        function(c.c_double(1))
    except TypeError:
        print("rejected")
twice = c.CFUNCTYPE(c.c_double, c.c_double)(lambda n: n * 2)
print(twice(3.25))`;
    expect(await linesOf(program)).toEqual(["rejected", "rejected", "rejected", "rejected", "6.5"]);
  });

  it("preserves cast pointers and calls registered destructors on replacement and release", async () => {
    const program = `import ctypes as c
callback = c.CFUNCTYPE(c.c_int, c.c_int)(lambda v: v + 2)
ptr = c.cast(callback, c.c_void_p)
print(ptr.value != 0, c.cast(ptr, type(callback))(11))
free = c.CFUNCTYPE(None, c.c_void_p)
events = []
obj = free(events.append)
c.cast(c.cast(obj, c.c_void_p), free)(1234)
print(events)
register = c.pythonapi.PyUnstable_Eval_RequestCodeExtraIndex
register.argtypes = (free,)
register.restype = c.c_ssize_t
index = register(obj)
address = c.pythonapi.PyLong_FromVoidPtr
address.argtypes = (c.c_void_p,)
address.restype = c.py_object
for entry in (callback, obj):
    p = c.cast(entry, c.c_void_p)
    print(address(p) == p.value)
set_extra = c.pythonapi.PyUnstable_Code_SetExtra
set_extra.argtypes = (c.py_object, c.c_ssize_t, c.c_void_p)
code = compile("123", "demo.py", "eval")
print(set_extra(code, index, 200))
print(set_extra(code, index, 300))
del code
print(events)`;
    expect(await linesOf(program)).toEqual(["True 13", "[1234]", "True", "True", "0", "0", "[1234, 200, 300]"]);
  });
  it("passes a floating-point vector to guest math and bounds recursive _as_parameter_ conversions", async () => {
    const program = `import ctypes as c
class Vector(c.Structure):
    _fields_ = [("y", c.c_double), ("x", c.c_double)]

math = c.CDLL(None)
math.hypot.argtypes = [Vector]
math.hypot.restype = c.c_double
print(math.hypot(Vector(3, 4)))

class Wrapper: pass
a = Wrapper()
b = Wrapper()
a._as_parameter_, b._as_parameter_ = b, a
try:
    c.c_int.from_param(a)
except RecursionError:
    print("cycle")
b._as_parameter_ = 42
print(c.c_int.from_param(a) is not None)`;
    expect(await linesOf(program)).toEqual(["5.0", "cycle", "True"]);
  });
});
