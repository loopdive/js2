// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython binary sequence methods on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("searches only the requested byte range, including empty matches", async () => {
    await check(
      String.raw`for kind in bytes, bytearray:
    s = kind(b"a\xffaaa")
    print(s.find(255), s.rfind(b"aa"), s.index(memoryview(b"a"), -3), s.rindex(97, 0, -1))
    print(s.count(b"aa"), s.count(b"", None, -1), s.find(b"", 5), s.rfind(b"", 6), s.count(b"", 6))
    print(s.rfind(b"", -2**90, 2**90), s.startswith((b"a", 1)), s.endswith((b"a", 1)))
    for f, args in [(s.index, (0,)), (s.rfind, (2**80,)), (s.count, (b"", 2.5)),
                    (s.find, (memoryview(s)[::2],)), (s.rindex, (b"a", 0, 5, 6))]:
        try:
            f(*args)
        except (ValueError, TypeError, BufferError) as e:
            print(str(e))
`,
      String.raw`1 3 2 3
1 5 5 -1 0
5 True True
subsection not found
byte must be in range(0, 256)
slice indices must be integers or None or have an __index__ method
memoryview: underlying buffer is not C-contiguous
rindex expected at most 3 arguments, got 4
1 3 2 3
1 5 5 -1 0
5 True True
subsection not found
byte must be in range(0, 256)
slice indices must be integers or None or have an __index__ method
memoryview: underlying buffer is not C-contiguous
rindex expected at most 3 arguments, got 4
`,
    );
  });

  it("preserves byte offsets on long periodic prefixes in both directions", async () => {
    await check(
      String.raw`p = b"a"*70 + b"b"
s = b"xx" + p + p + b"aa"
print(s.find(p), s.rfind(p), s.rfind(p, 2, -3), s.rfind(p, 3, -3), s.count(p))
print(s.replace(p, b"_"), s.split(p), s.rsplit(p))
a = "a"*100000
b = "b"*100000
text = (a+a+b+a+a).encode()
needle = (a+b+b+a).encode()
print(text.find(needle), (text+needle).find(needle), (needle+text).count(needle))
`,
      String.raw`2 73 2 -1 2
b'xx__aa' [b'xx', b'', b'aa'] [b'xx', b'', b'aa']
-1 500000 1
`,
    );
  });

  it("separates bytes results from inherited and mutable receivers", async () => {
    await check(
      String.raw`class Data(bytes):
    pass
class Custom(Data):
    def find(self, sub): return 12
b = Data(b"cadabra")
print(type(b) is Data, type(b.strip()) is bytes, type(b.replace(b"x", b"y")) is bytes)
print(len(b), b[1:4], b[-1], list(b), bytes(b), b == bytearray(b"cadabra"))
print(b.count(Data(b"a")), b.startswith(Data(b"c")), Data(b"d") in b, {b: 4}[b"cadabra"])
print(Custom(b"abc").find(b"b"))
sep = bytearray(b"a")
left, mid, right = b.partition(sep)
print(left, mid is sep, right)
x = bytearray(b"abc")
parts = x.rpartition(sep)
parts[1].clear()
print(x, parts, sep)
`,
      String.raw`True True True
7 b'ada' 97 [99, 97, 100, 97, 98, 114, 97] b'cadabra' True
3 True True 4
12
b'c' True b'dabra'
bytearray(b'abc') (bytearray(b''), bytearray(b''), bytearray(b'bc')) bytearray(b'a')
`,
    );
  });

  it("pins buffer exports only during index conversion, including on exceptions", async () => {
    await check(
      String.raw`class Append:
    def __index__(self):
        a.extend(b"a")
        return 0
class Edit:
    def __index__(self):
        a[0] = 97
        return 97
a = bytearray(b"b")
print(a.find(b"a", Append()), a)
try:
    a.index(Append())
except BufferError as e:
    print(str(e))
a.append(97)
print(a.count(Edit()), a)
try:
    print(Append() in a)
except TypeError as e:
    print(str(e))
print(a)
a = bytearray(b"x")
print(b"ab".replace(a, b"c", Edit()))
try:
    a.replace(a, b"y", Append())
except BufferError as e:
    print(str(e))
a.clear()
print(a)
`,
      String.raw`1 bytearray(b'ba')
Existing exports of data: object cannot be re-sized
3 bytearray(b'aaa')
a bytes-like object is required, not 'Append'
bytearray(b'aaa')
b'cb'
Existing exports of data: object cannot be re-sized
bytearray(b'')
`,
    );
  });

  it("splits on ASCII whitespace, separates CRLF and replaces literal bytes", async () => {
    await check(
      String.raw`for kind in bytes, bytearray:
    s = kind(b"  a \x1c b ")
    print(s.rsplit(None, 0), s.split(maxsplit=1), s.strip())
    print(kind(b"\x85\r\n\nb\r").splitlines(keepends=True))
    t = kind(b"aaabaaa")
    print(t.rsplit(b"aa", 2), t.split(sep=b"aa", maxsplit=2))
    print(t.replace(b"aa", b"$&"), t.replace(b"", b"_", 2))
    print(t.removeprefix(b"aa"), t.removesuffix(b""))
`,
      String.raw`[b'  a \x1c b'] [b'a', b'\x1c b '] b'a \x1c b'
[b'\x85\r\n', b'\n', b'b\r']
[b'a', b'ba', b''] [b'', b'ab', b'a']
b'$&ab$&a' b'_a_aabaaa'
b'abaaa' b'aaabaaa'
[bytearray(b'  a \x1c b')] [bytearray(b'a'), bytearray(b'\x1c b ')] bytearray(b'a \x1c b')
[bytearray(b'\x85\r\n'), bytearray(b'\n'), bytearray(b'b\r')]
[bytearray(b'a'), bytearray(b'ba'), bytearray(b'')] [bytearray(b''), bytearray(b'ab'), bytearray(b'a')]
bytearray(b'$&ab$&a') bytearray(b'_a_aabaaa')
bytearray(b'abaaa') bytearray(b'aaabaaa')
`,
    );
  });
  // Reference outputs from 32-bit CPython 3.14.6 on WASI.
  it("converts live list elements and respects constructor argument types", async () => {
    await check(
      String.raw`import sys
class Count:
    def __index__(self):
        return 3
class Grow:
    def __index__(self):
        if len(items) < 4:
            items.append(self)
        return 42
class Empty:
    def __index__(self):
        items.clear()
        return 7
for kind in bytes, bytearray:
    items = [Grow()]
    print(kind(items), len(items))
    items = [Empty(), Empty()]
    print(kind(items), len(items))
    print(kind(source=Count()), kind("abc", encoding="ascii"), kind({45, 43}))
    for f, args in [(kind, (sys.maxsize+1,)), (kind, ([-2**90],)), (kind, ("a", 0))]:
        try:
            f(*args)
        except (OverflowError, TypeError, ValueError) as e:
            print(str(e))
`,
      String.raw`b'****' 4
b'\x07' 0
b'\x00\x00\x00' b'abc' b'+-'
cannot fit 'int' into an index-sized integer
bytes must be in range(0, 256)
bytes() argument 'encoding' must be str, not int
bytearray(b'****') 4
bytearray(b'\x07') 0
bytearray(b'\x00\x00\x00') bytearray(b'abc') bytearray(b'+-')
cannot fit 'int' into an index-sized integer
byte must be in range(0, 256)
bytearray() argument 'encoding' must be str, not int
`,
    );
  });
  it("checks the 32-bit result size before allocating repeated replacements", async () => {
    await check(
      String.raw`import sys
for kind in bytes, bytearray:
    s = kind(b"A" * 65536)
    for old, new in [(b"", s), (b"A", s), (b"AA", s+s)]:
        try:
            s.replace(old, new)
        except OverflowError as e:
            print(str(e))
    print(len(s.replace(b"A", s, 2)), len(s.replace(b"B", s)))
    try:
        kind(sys.maxsize)
    except (MemoryError, OverflowError):
        print("size rejected")
`,
      String.raw`replace bytes is too long
replace bytes is too long
replace bytes is too long
196606 65536
size rejected
replace bytes is too long
replace bytes is too long
replace bytes is too long
196606 65536
size rejected
`,
    );
  });
});
