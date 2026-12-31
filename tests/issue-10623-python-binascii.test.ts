// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

// Outputs checked with the pinned CPython 3.14.6 WASI build.
describe.each(["linear", "wasmgc"] as const)("Python binary codecs on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("converts contiguous Python buffers with the original C codecs", async () => {
    await check(
      `import binascii as b
from array import array
data = bytes(range(256))
for obj in (data, bytearray(data), memoryview(data), array('B',data)):
    print(len(b.hexlify(obj)), b.unhexlify(b.hexlify(obj)) == data)
    print(b.a2b_base64(b.b2a_base64(obj), strict_mode=False) == data)
    print(b.a2b_qp(b.b2a_qp(obj, istext=False)) == data)
    print(b.crc32(obj), b.crc_hqx(obj,1234))
for n in (0,1,44,45):
    value = data[:n]
    print(b.a2b_uu(b.b2a_uu(value,backtick=True)) == value)
`,
      "512 True\nTrue\nTrue\n688229491 48695\n512 True\nTrue\nTrue\n688229491 48695\n512 True\nTrue\nTrue\n688229491 48695\n512 True\nTrue\nTrue\n688229491 48695\nTrue\nTrue\nTrue\nTrue\n",
    );
  });
  it("groups hex digits and diagnoses invalid input", async () => {
    await check(
      `import binascii as b
for n in (-2,0,1,2,-2147483648):
    print(b.hexlify(b'abcde', ':', n))
for s in ('ff','Aa00','x','xxx','00  ', 'aa\\n0','ä'):
    try: print(b.a2b_hex(s))
    except Exception as e: print(type(e).__name__,str(e))
print(b.b2a_hex(data=b'abc',sep=b'\\xff'), b.hexlify(b"abc", 'é'))
for sep in ('ab','漢',None,bytearray(b'x')):
    try: print(b.hexlify(b'abc', sep))
    except Exception as e: print(type(e).__name__, str(e))`,
      "b'6162:6364:65'\nb'6162636465'\nb'61:62:63:64:65'\nb'61:6263:6465'\nb'6162636465'\nb'\\xff'\nb'\\xaa\\x00'\nError Odd-length string\nError Odd-length string\nError Non-hexadecimal digit found\nError Non-hexadecimal digit found\nValueError string argument should contain only ASCII characters\nb'61\\xff62\\xff63' b'61\\xe962\\xe963'\nValueError sep must be length 1.\nValueError sep must be ASCII.\nTypeError object of type 'NoneType' has no len()\nTypeError sep must be str or bytes.\n",
    );
  });
  it("distinguishes malformed padding and excess base64 data", async () => {
    await check(
      `from binascii import a2b_base64, b2a_base64, Error
for data in ('ab', 'A', 'ab=c=', 'YQ==', 'YQ==Z', 'ab!c=', '====', 'YQ==\\n'):
    try: print(a2b_base64(data, strict_mode=True))
    except Error as e: print(str(e))
print(b2a_base64(b'abc', newline=False), b2a_base64(b'a'))
`,
      "Incorrect padding\nInvalid base64-encoded string: number of data characters (1) cannot be 1 more than a multiple of 4\nDiscontinuous padding not allowed\nb'a'\nExcess data after padding\nOnly base64 data is allowed\nLeading padding not allowed\nOnly base64 data is allowed\nb'YWJj' b'YQ==\\n'\n",
    );
  });
  it("encodes legacy text formats and masks initial checksums", async () => {
    await check(
      `import binascii as b
for n in (0,1,45,46):
    try: print(b.b2a_uu(b'\\x00' * n, backtick=True))
    except b.Error as e: print(str(e))
print(b.a2b_uu("!80  "))
print(b.b2a_qp(b".\\r\\nA B\\r\\n\\xff", quotetabs=True),b.a2b_qp("a_b=5F",header=True))
for crc in (0,-1,0x12345678,2**64+1):
    a=b.crc32(b'1234',crc)
    print(b.crc32(b'56789',a),b.crc_hqx(b'123456789',crc))
`,
      "b'`\\n'\nb'!````\\n'\nb'M````````````````````````````````````````````````````````````\\n'\nAt most 45 bytes at once\nb'a'\nb'=2E\\r\\nA=20B\\r\\n=FF' b'a b_'\n3421780262 12739\n3523400311 10673\n32800891 51642\n3700370789 30224\n",
    );
  });
  it("diagnoses non-contiguous and invalid buffers", async () => {
    await check(
      `import binascii as b
m=memoryview(b'abcdef')[::2]
for func in (b.b2a_hex, b.unhexlify, b.crc32):
    try: func(m)
    except Exception as e: print(type(e).__name__,str(e))
class Fake:
    def tobytes(self): return b'a'
try: b.hexlify(Fake())
except TypeError: print('not a buffer')
print(b.hexlify.__call__(b'abc'))
`,
      "BufferError memoryview: underlying buffer is not C-contiguous\nTypeError argument should be bytes, buffer or ASCII string, not 'memoryview'\nBufferError memoryview: underlying buffer is not C-contiguous\nnot a buffer\nb'616263'\n",
    );
  });
  it("preserves aliases across set operations and exposes bound callables", async () => {
    await check(
      `a={1,2,3}
b=frozenset((2,3,4))
print(sorted(a-b), sorted(a&b), sorted(a^b),type(b-a).__name__)
alias=a
a -= b
print(alias is a, sorted(a))
a |= b
print(alias is a, sorted(a))
a &= {1,2}
print(alias is a, sorted(a))
a ^= {2,3}
print(alias is a, sorted(a))
a -= a
print(alias is a,len(a))
class C:
    def __repr__(self): return "instance"
    def f(self, x): return x+1
c=C()
print(repr(c.f),c.f.__call__(2))`,
      "[1] [2, 3] [1, 4] frozenset\nTrue [1]\nTrue [1, 2, 3, 4]\nTrue [1, 2]\nTrue [1, 3]\nTrue 0\n<bound method C.f of instance> 3\n",
    );
  });
  it("resolves lazy module members and custom directories", async () => {
    const binary = compileEvaluatedPython(
      {
        name: "main.py",
        text: "import hooks\nfrom hooks import lazy\nprint(lazy,hooks.lazy,hasattr(hooks,'missing'),dir(hooks))",
      },
      (name) =>
        name === "hooks"
          ? {
              name: "hooks.py",
              text: "def __getattr__(name):\n    if name == 'lazy': return 42\n    raise AttributeError(name)\ndef __dir__(): return ['z','a']",
            }
          : undefined,
      { backend },
    );
    expect(await runPython(binary)).toMatchObject({ output: "42 42 False ['a', 'z']\n", error: undefined });
  });
});
