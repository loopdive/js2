// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";

// Both evaluation times must follow the same grammar. The expected output is CPython 3.14.6's.
const text = `class Base:
    def __init__(self, value: int) -> None:
        self.value = value
    def __index__(self) -> int:
        return self.value

class Other:
    def __int__(self) -> int:
        return 12
    def __float__(self) -> float:
        return 4.5
    def __index__(self) -> int:
        return 2

def mark(label: str) -> int:
    print(label)
    return 2

print(int(), float(), int("101", base=Base(36)), int(Base(4)), float(Base(3)))
print(int("101", Other()), int(Other()), float(Other()))
print(int("+0X_٢a", base=0), int("-０o_７", 0), int("0b11", 16), int("0_00", 0))
print(int("٣z", 36), float("-.１_٥e+２"), float(" ٣.١٤ "))
for radix in range(2, 37):
    if int("10", base=radix) != radix:
        print("wrong radix", radix)
for text in ["0x", "0x_", "0o8", "٠1", "1__0", "0b_2", "1\\x00"]:
    try:
        print(int(text, 0))
    except ValueError:
        pass
try:
    print(int(x=mark("x"), base=mark("base")))
except TypeError as exc:
    print(str(exc))
try:
    print(int("0", base=1))
except ValueError as exc:
    print(str(exc))
try:
    print(int("0", 3.5))
except TypeError as exc:
    print(str(exc))
try:
    print(int(" 0x_ ", 0))
except ValueError as exc:
    print(str(exc))

class Wrong:
    def __int__(self) -> str:
        print("integer")
        return "12"
    def __float__(self) -> int:
        return 2
    def __index__(self) -> float:
        return 3.5
class Index:
    def __index__(self) -> str:
        return "10"

try:
    print(int(Wrong()))
except TypeError as exc:
    print(str(exc))
try:
    print(float(Wrong()))
except TypeError as exc:
    print(str(exc))
try:
    print(int("10", Wrong()))
except TypeError as exc:
    print(str(exc))
try:
    print(float(Index()))
except TypeError as exc:
    print(str(exc))
try:
    print(int(Index()))
except TypeError as exc:
    print(str(exc))
`;
const output = `0 0.0 1297 4 3.0
5 12 4.5
42 -7 2833 0
143 -15.0 3.14
x
base
int() got an unexpected keyword argument 'x'
int() base must be >= 2 and <= 36, or 0
'float' object cannot be interpreted as an integer
invalid literal for int() with base 0: ' 0x_ '
integer
__int__ returned non-int (type str)
Wrong.__float__ returned non-float (type int)
__index__ returned non-int (type float)
__index__ returned non-int (type str)
__index__ returned non-int (type str)
`;

it.each(["linear", "wasmgc"] as const)(
  "parses numbers and honors the numeric conversion methods on %s",
  async (backend) => {
    const typed = compilePython(text, { backend });
    const staged = compileEvaluatedPython({ name: "numbers.py", text }, () => undefined, { backend });
    for (const binary of [typed, staged]) expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  },
);

it.each(["linear", "wasmgc"] as const)("converts ASCII bytes and preserves invalid input on %s", async (backend) => {
  const text = String.raw`print(int(b"  -1_2\t"), int(b"+0X_ab", base=0), int(bytes([49, 48, 48]), 2))
print(float(b"\r-.1_2e+2"), float(b"Inf"), float(b"-0"))
for value in [b"123\x00", b"123\xa0", b"0_.\xff9", b"\x1c1"]:
    try:
        print(int(value, 10))
    except ValueError as exc:
        print(str(exc))
    try:
        print(float(value))
    except ValueError as exc:
        print(str(exc))
try:
    print(int(b"bad", 1))
except ValueError as exc:
    print(str(exc))
class Plain:
    pass
try:
    print(int(Plain()))
except TypeError as exc:
    print(str(exc))
try:
    print(float(None))
except TypeError as exc:
    print(str(exc))
`;
  const output = String.raw`-12 171 4
-12.0 inf -0.0
invalid literal for int() with base 10: b'123\x00'
could not convert string to float: b'123\x00'
invalid literal for int() with base 10: b'123\xa0'
could not convert string to float: b'123\xa0'
invalid literal for int() with base 10: b'0_.\xff9'
could not convert string to float: b'0_.\xff9'
invalid literal for int() with base 10: b'\x1c1'
could not convert string to float: b'\x1c1'
int() base must be >= 2 and <= 36, or 0
int() argument must be a string, a bytes-like object or a real number, not 'Plain'
float() argument must be a string or a real number, not 'NoneType'
`;
  const binary = compileEvaluatedPython({ name: "bytes.py", text }, () => undefined, { backend });
  expect(await runPython(binary)).toMatchObject({ output, error: undefined });
});

it.each(["linear", "wasmgc"] as const)("converts runtime text and bases in staged programs on %s", async (backend) => {
  const text = `import torch
n = int(torch.ones(1).item()) + 1
s = str(n)
print(int(s), float(s), int("101", base=n), int(s + "1", 10))
`;
  const binary = compileEvaluatedPython({ name: "runtime.py", text }, () => undefined, { backend });
  expect(await runPython(binary)).toMatchObject({ output: "2 2.0 5 21\n", error: undefined });
});

it.each(["linear", "wasmgc"] as const)(
  "reads the selected bytes and shares writes between views on %s",
  async (backend) => {
    const text = String.raw`source = bytearray(b"012345")
part = memoryview(object=source)[1:5]
back = part[::-1]
print(part.obj is source, part.nbytes, part.format, part.shape, part.strides, part.readonly)
print(int(part), float(part), int(source, base=10), list(back), back.hex(":"))
source[1] = 55
part[-1] = 56
print(source, bytes(part), back.tobytes(), part == b"7238", 55 in part)
part[1:3] = b"65"
back[2] = 50
print(int(source), int(part), back.tolist(), bytearray(part))
readonly = part.toreadonly()
try:
    readonly[0] = 55
except TypeError as exc:
    print(str(exc))
with memoryview(b"12.30!")[0:5] as data:
    print(float(data), bytes(data), len(data))
try:
    print(len(data))
except ValueError as exc:
    print(str(exc))
try:
    print(int(part, 10))
except TypeError as exc:
    print(str(exc))
try:
    print(int(back))
except TypeError as exc:
    print(str(exc))
part.release()
print(back.tolist(), bytes(readonly))
print(back.count(50), back.index(50,-3), back.index(56))
print(bytearray(b":").join([b"abc",readonly]), memoryview(b"abcde")[::-1].hex(":",2))
print(b"abcde".hex(sep=":",bytes_per_sep=-2))
source[1:5] = back
print(bytes(source), bytes(readonly), back.tolist())
for x in [b"123", b"123\x00", b"123 ", b"123A", b"1234"]:
    print(int(memoryview(x)[1:3]))
for x in [b"12.3", b"12.3\x00", b"12.3 ", b"12.3A", b"12.34"]:
    print(float(memoryview(x)[1:4]))
`;
    const output = String.raw`True 4 B (4,) (1,) False
1234 1234.0 12345 [52, 51, 50, 49] 34:33:32:31
bytearray(b'072385') b'7238' b'8327' True True
72585 7258 [56, 53, 50, 55] bytearray(b'7258')
cannot modify read-only memory
12.3 b'12.30' 5
operation forbidden on released memoryview object
int() can't convert non-string with explicit base
int() argument must be a string, a bytes-like object or a real number, not 'memoryview'
[56, 53, 50, 55] b'7258'
1 2 0
bytearray(b'abc:7258') 65:6463:6261
6162:6364:65
b'085275' b'8527' [55, 50, 53, 56]
23
23
23
23
23
2.3
2.3
2.3
2.3
2.3
`;
    const binary = compileEvaluatedPython({ name: "buffers.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  },
);

it.each(["linear", "wasmgc"] as const)(
  "preserves bytearray aliases across resize and explicit view release on %s",
  async (backend) => {
    const text = String.raw`b = bytearray(b"12")
alias = b
b += b"3"
b *= 2
print(alias is b, int(alias))
b[1:4] = [52, 53]
b[::2] = b""
print(alias)
with memoryview(b) as v:
    v[1] = 48
    b.reverse()
    print(bytes(v))
b.resize(5)
print(b.hex())
b.extend(b)
b[::2] = b'12345'
print(b, b.pop(-2), b.copy())
try:
    b.extend([0,256])
except ValueError:
    print(b)
try:
    b.resize(-1)
except ValueError as exc:
    print(str(exc))
`;
    const output = String.raw`True 123123
bytearray(b'42')
b'04'
3034000000
bytearray(b'142\x00304\x00\x00') 53 bytearray(b'142\x00304\x00\x00')
bytearray(b'142\x00304\x00\x00')
Can only resize to positive sizes, got -1
`;
    const binary = compileEvaluatedPython({ name: "mutation.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
    expect(() =>
      compileEvaluatedPython(
        { name: "active.py", text: "a = bytearray()\nv = [memoryview(a)]\nv.append(v)\ndel v\na.append(1)\n" },
        () => undefined,
        { backend },
      ),
    ).toThrow(/possibly active memoryviews/);
  },
);

it.each(["linear", "wasmgc"] as const)("keeps large integers exact during evaluation on %s", async (backend) => {
  const text = String.raw`n = 2 ** 80 + 19
print(n, type(n).__name__, isinstance(n, int), n.bit_length())
print(divmod(n, 1 << 64), divmod(-n, 1 << 64), divmod(n, -(1 << 64)))
print(n == int(str(n)), n == 1208925819614629174706195, n > 2.0**80)
print(n << 129 | n, n >> 78, (~n) & 255)
print(9007199254740991+3, -9007199254740991*3)
print({n:"ok"}[n], {(1<<80):1}[2.0**80])
print(Ellipsis is ...)
h=1<<40000
print((666*h+(h>>1))/h, h/(-h), 1/h, 0/(-h), h//-h)
print(1/(1<<1074), 1/(1<<1075), 3/(1<<1075))
print((h+1)//h, sum([2**52,2**52,1]),abs(-h).bit_length())
print(bin(-n), oct(n),hex(n),n.bit_count())
print([1,2,3][-h:h])
for x in [h, -h]:
    try:
        print(float(x))
    except OverflowError as e:
        print(str(e))
`;
  const output =
    "1208925819614629174706195 int True 81\n(65536, 19) (-65537, 18446744073709551597) (-65537, -18446744073709551597)\nTrue True True\n822752278660603021077497522008618248154188466871486968041046035 4 236\n9007199254740994 -27021597764222973\nok 1\nTrue\n666.5 -1.0 0.0 -0.0 -1\n5e-324 0.0 1e-323\n1 9007199254740993 40001\n-0b100000000000000000000000000000000000000000000000000000000000000000000000000010011 0o400000000000000000000000023 0x100000000000000000013 4\n[1, 2, 3]\nint too large to convert to float\nint too large to convert to float\n";
  const binary = compileEvaluatedPython({ name: "widecase.py", text }, () => undefined, { backend });
  expect(await runPython(binary)).toMatchObject({ output, error: undefined });
});
