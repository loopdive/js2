// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

// Expected output from CPython. Include wire bytes so a symmetric encoding bug cannot hide in round trips.
const examples = [
  {
    name: "binary",
    text: String.raw`import struct, pickle, _pyio, sys, math
from itertools import batched
def label(x):
    print(x)
    return x
def call(*args, k):
    print(args, k)
call(k=label(1), *(label(2),label(3)))
print(list(batched(range(7), 3)))
print(int.from_bytes(memoryview(b"\x01\xff\xfe")[::-1], signed=True))
n = -2**100 + 7
b = n.to_bytes(16, byteorder="little", signed=True)
print(b.hex(), int.from_bytes(b, "little", signed=True) == n)
print(int.to_bytes(42), int.from_bytes(bytes=[1, 2, 3]))
for x in [128,-129]:
    try:
        x.to_bytes(signed=True)
    except OverflowError as e:
        print(str(e))
class Octets:
    def __bytes__(self):
        return b"\x02\x00"
print(bytes(Octets()), int.from_bytes(Octets()))
f = struct.Struct(">qQ?3s5p")
raw = f.pack(-2**63, 2**64-1, True, b"a", b"hello")
print(raw.hex(), f.unpack(raw))
w = bytearray(b"01234567")
struct.pack_into("<H",memoryview(w)[1:6], -3, 0x1234)
print(w, struct.unpack_from("<H", w, -5))
print(list(struct.iter_unpack(">H",b"\x00\x01\x00\x02")))
for x in (-0.0,2**-25,3*2**-25,1.0+2**-11,1.0+2**-11+2**-32,65504.0):
    print(struct.pack(">e",x).hex())
for fmt in ("<e",">f"):
    try:
        struct.pack(fmt, 1e100)
    except OverflowError as e:
        print(str(e))
try:
    struct.pack(">q",2**63)
except struct.error as e:
    print(str(e))
print(math.ldexp(1.0,-1074)==5e-324, math.copysign(1,-0.0))
print(b"\xf0\xd2\xc9\xd7\xc5\xd4".decode("koi8-r"))
class Boom(Exception):
    def __str__(self):
        raise AssertionError("formatting an exception that will be caught")
try:
    raise Boom()
except Boom:
    print("caught")
`,
    output: String.raw`2
3
1
(2, 3) 1
[(0, 1, 2), (3, 4, 5), (6,)]
-65791
070000000000000000000000f0ffffff True
b'*' 66051
int too big to convert
int too big to convert
b'\x02\x00' 512
8000000000000000ffffffffffffffff016100000468656c6c (-9223372036854775808, 18446744073709551615, True, b'a\x00\x00', b'hell')
bytearray(b'0124\x12567') (4660,)
[(1,), (2,)]
8000
0000
0002
3c00
3c01
7bff
float too large to pack with e format
float too large to pack with f format
'q' format requires -9223372036854775808 <= number <= 9223372036854775807
True -1.0
Привет
caught
`,
  },
  {
    name: "pickle",
    text: String.raw`import pickle, _pyio, sys
class T:
    def __init__(self, value):
        self.value = value
        print("init")
one = T(12345)
for proto in (2,3,4,5):
    raw = pickle.dumps(one, protocol=proto)
    print(raw.hex(), pickle.loads(raw).value)
    child = [None,True,False,-1,2**80,3.125,"hi",b"data"]
    data = {"both": (child,child)}
    data["self"] = data
    other = pickle.loads(pickle.dumps(data,proto))
    x,y = other["both"]
    print(x == child, x is y, other is other["self"])
    for stream in (_pyio.BytesIO(b"line"),_pyio.StringIO("line")):
        stream.seek(2)
        stream.foo = 73
        encoded = pickle.dumps(stream,proto)
        assert b"_pyio" in encoded
        out = pickle.loads(encoded)
        print(type(stream) is type(out), out.tell(), out.foo, out.read())
        out.close()
        try:
            pickle.dumps(out,proto)
        except ValueError:
            print("closed")
print(sys.modules["pickle"] is pickle)
`,
    output: String.raw`init
8002635f5f6d61696e5f5f0a540a7100298171017d7102580500000076616c756571034d393073622e 12345
True True True
True 2 73 b'ne'
closed
True 2 73 ne
closed
8003635f5f6d61696e5f5f0a540a7100298171017d7102580500000076616c756571034d393073622e 12345
True True True
True 2 73 b'ne'
closed
True 2 73 ne
closed
80049524000000000000008c085f5f6d61696e5f5f948c01549493942981947d948c0576616c7565944d393073622e 12345
True True True
True 2 73 b'ne'
closed
True 2 73 ne
closed
80059524000000000000008c085f5f6d61696e5f5f948c01549493942981947d948c0576616c7565944d393073622e 12345
True True True
True 2 73 b'ne'
closed
True 2 73 ne
closed
True
`,
  },
];
for (const { name, text, output } of examples)
  it.each(["wasmgc", "linear"] as const)("compiles " + name + " operations on %s", async (backend) => {
    const result = await runPython(compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend }));
    expect(result.error).toBeUndefined();
    expect(result.output).toBe(output);
  });

it("rejects iterable unpacking after a keyword spread", () => {
  expect(() =>
    compileEvaluatedPython({ name: "main.py", text: "print(**{}, *[1])" }, () => undefined, { backend: "linear" }),
  ).toThrow(/iterable argument unpacking follows keyword argument unpacking/);
});

it.each(["wasmgc", "linear"] as const)("keeps completed fields and verifies aliasing on %s", async (backend) => {
  const text = `import struct,sys
buf=bytearray(b"111111")
try:
    struct.pack_into(">bH",buf,1,7,-1)
except struct.error:
    print(buf.hex())
class Pair:
    def __init__(self):
        self.shared=42
a,b=Pair(),Pair()
left=next(iter(a.__dict__))
right=next(iter(b.__dict__.copy()))
print(id(left)==id(right), id(True)==id(True), id(2)==id(2))
print(sys.intern("shared") is left)
`;
  const result = await runPython(compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend }));
  expect(result).toMatchObject({ output: "310700003131\nTrue True True\nTrue\n", error: undefined });
});
