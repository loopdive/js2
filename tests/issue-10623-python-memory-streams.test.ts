// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

// CPython 3.14.6. Use the bundled Python modules without any file finder.
const text = String.raw`from io import BytesIO, UnsupportedOperation
import quopri
s = BytesIO(b"ab\ncd")
dest = bytearray(b"------")
print(s.readinto(memoryview(dest)[1:4]), dest)
print(s.readinto1(dest), dest, s.tell())
s.seek(1)
s.write(b"42")
s.truncate()
print(s.getvalue())
s.seek(5)
s.write(b"!")
print(s.getvalue(), s.closed)
a = s.getbuffer()
child = a[1:3]
a.release()
print(int(child))
try:
    s.close()
except BufferError as e:
    print(str(e), s.closed)
child.release()
s.close()
print(s.closed)
try:
    BytesIO().detach()
except UnsupportedOperation as e:
    print(isinstance(e, OSError), isinstance(e, ValueError))
print(quopri.encodestring(b".\nabc \nabc \x00\n"))
print(quopri.decodestring(b"1=3D2=\n=A1!\n"))
print(quopri.encodestring(b'a b_c',header=True))
print(quopri.decodestring(b'a_b=5Fc',header=True))
print(b"ab".startswith((b"x",b"b"),1), bytearray(b"abcd").endswith(b"bc",0,-1))
a = bytearray(b"abcdef")
del a[-1]
del a[::-2]
print(a, True.__index__())
with BytesIO(b'ab\ncd\nlast') as f:
    print(f.readline(True), f.tell(), f.readlines(3))
    print(list(f), f.read())
    try:
        f.read('')
    except TypeError as e:
        print(type(e).__name__)
print(f.closed)
def abort():
    yield b'abc'
    raise KeyboardInterrupt
target = BytesIO()
try:
    target.writelines(abort())
except KeyboardInterrupt:
    print(target.getvalue())
print(quopri.encodestring(b'z' * 77))
print(quopri.decodestring(b'a==b'))
`;
const output = String.raw`3 bytearray(b'-ab\n--')
2 bytearray(b'cdb\n--') 5
b'a42'
b'a42\x00\x00!' False
42
Existing exports of data: object cannot be re-sized False
True
True True
b'=2E\nabc=20\nabc =00\n'
b'1=2\xa1!\n'
b'a_b=5Fc'
b'a b_c'
True True
bytearray(b'bd') 1
b'a' 1 [b'b\n', b'cd\n']
[b'last'] b''
TypeError
True
b'abc'
b'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz=\nzz'
b'a=b'
`;

it.each(["linear", "wasmgc"] as const)("runs CPython memory streams and quopri on %s", async (backend) => {
  const binary = compileEvaluatedPython({ name: "streams.py", text }, () => undefined, { backend });
  expect(await runPython(binary)).toMatchObject({ output, error: undefined });
});

it.each(["linear", "wasmgc"] as const)(
  "tracks aliases, temporary exports and lazy iterators on %s",
  async (backend) => {
    const text = String.raw`from io import BytesIO
def resize(a):
    try:
        a.append(33)
        print("grew", a)
    except BufferError as e:
        print(str(e), bytes(a))
a = bytearray(b"ab")
v = memoryview(a)
other = v
del v
resize(a)
nested = {"k": [(other,)]}
del other
resize(a)
nested["k"].clear()
resize(a)
m = memoryview(a)
f = m.tobytes
del m
resize(a)
print(f())
del f
resize(a)
print(bytes(memoryview(a)[::-1]))
resize(a)
s = BytesIO(b"abc")
v = s.getbuffer()
v = s.getbuffer()
try:
    s.truncate(1)
except BufferError as e:
    print(str(e), s.getvalue())
del v
print(s.truncate(1), s.getvalue())
s.close()
b = bytearray(3)
BytesIO(b"abc").readinto(b)
resize(b)
m = memoryview(b)
try:
    del m[1]
except TypeError as e:
    print(str(e))
m.release()
resize(b)
seq = bytearray(b"1")
it = iter(memoryview(seq))
resize(seq)
print(next(it))
resize(seq)
print(next(it, None))
resize(seq)
class Holder:
    pass
h = Holder()
h.data = [memoryview(seq)]
resize(seq)
del h.data
resize(seq)
def hold(v=memoryview(seq)):
    return v
resize(seq)
del hold
resize(seq)
def consume():
    t = memoryview(seq)
    resize(seq)
    return bytes(t)
print(consume())
resize(seq)

back = reversed(memoryview(seq)[::2])
resize(seq)
seq[0] = 50
print(list(back))
resize(seq)
print(list(reversed(b"xy")), list(reversed(seq)))

events = []
def odd(x):
    events.append(x)
    return x % 2
it = filter(odd, range(5))
print(len(events), next(it), events)
print(list(it), events, list(filter(None, [None, 0, 3, 5])))
`;
    const output = String.raw`Existing exports of data: object cannot be re-sized b'ab'
Existing exports of data: object cannot be re-sized b'ab'
grew bytearray(b'ab!')
Existing exports of data: object cannot be re-sized b'ab!'
b'ab!'
grew bytearray(b'ab!!')
b'!!ba'
grew bytearray(b'ab!!!')
Existing exports of data: object cannot be re-sized b'abc'
1 b'a'
grew bytearray(b'abc!')
cannot delete memory
grew bytearray(b'abc!!')
Existing exports of data: object cannot be re-sized b'1'
49
Existing exports of data: object cannot be re-sized b'1'
None
grew bytearray(b'1!')
Existing exports of data: object cannot be re-sized b'1!'
grew bytearray(b'1!!')
Existing exports of data: object cannot be re-sized b'1!!'
grew bytearray(b'1!!!')
Existing exports of data: object cannot be re-sized b'1!!!'
b'1!!!'
grew bytearray(b'1!!!!')
Existing exports of data: object cannot be re-sized b'1!!!!'
[33, 33, 50]
grew bytearray(b'2!!!!!')
[121, 120] [33, 33, 33, 33, 33, 50]
0 1 [0, 1]
[3] [0, 1, 2, 3, 4] [3, 5]
`;
    const binary = compileEvaluatedPython({ name: "exports.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  },
);

it.each(["linear", "wasmgc"] as const)(
  "uses the original _pyio text streams and incremental codecs on %s",
  async (backend) => {
    const text = String.raw`from _pyio import TextIOWrapper, BytesIO, StringIO
s = StringIO()
print("α🚀", 4, file=s, end="!", sep=":", flush=True)
print(s.getvalue())
print(s.tell())
b=BytesIO()
w=TextIOWrapper(b, newline="\r\n")
print("über",file=w)
print(b.getvalue())
w.seek(0)
print(w.read(2),w.tell(), w.read())
print("a😀c".find("c"), "a😀c".replace("😀","x"))
print((2**64-1).bit_length(), (-(2**80)).bit_length())
import codecs
bad = "\ud812"
u = StringIO(bad)
print(ord(u.read()), u.getvalue() == bad)
print(bad.encode("utf-8","surrogatepass"))
dec = codecs.getincrementaldecoder("utf-8")("surrogatepass")
print(len(dec.decode(b"\xed\xa0")), ord(dec.decode(b"\x92", final=True)))
s=StringIO("a\r\n😀\rZ", newline="")
s._CHUNK_SIZE=1
print(s.read(2) == "a\r")
p=s.tell()
print(p.bit_length()>64)
rest=s.read()
s.seek(p)
print(rest==s.read(), rest=="\n😀\rZ")
class Sink:
    def write(self, text):
        print(repr(text))
    def flush(self):
        print("flush")
print("x", 123, sep=".", end="", file=Sink(), flush=True)
`;
    const output =
      "α🚀:4!\n9\nb'\\xc3\\xbcber\\r\\n'\nüb 3 er\r\n\n2 axc\n64 81\n55314 True\nb'\\xed\\xa0\\x92'\n0 55314\nTrue\nTrue\nTrue True\n'x'\n'.'\n'123'\n''\nflush\n";
    const binary = compileEvaluatedPython({ name: "extcase.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  },
);
