// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Output from CPython 3.14.6 on 32-bit WASI, including Py_ssize_t limits.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython byte strings and wide Unicode codecs on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("keeps ASCII classification, title boundaries and the original high bytes", async () => {
    await check(
      String.raw`for kind in bytes, bytearray:
    data = kind(range(256))
    for op in ('isalpha','isalnum','isdigit','islower','isupper','istitle','isspace','isascii'):
        print(op,sum(getattr(data[i:i+1],op)() for i in range(256)))
    text = kind(b"ABC\xdfdEF_1Az\x85")
    print(text.title(), text.capitalize(), text.swapcase(), text.lower(), text.upper())
    print(text.title().istitle(),kind(b'Ab_Az').istitle(),kind(b'A1b').istitle())
    print(kind().isascii(),kind().isalpha(),kind(b'\x1c').isspace(),kind(b'\v\r\t\n\f ').isspace())
    print(text[3:4].upper()==kind(b"\xdf"))
`,
      String.raw`isalpha 52
isalnum 62
isdigit 10
islower 26
isupper 26
istitle 26
isspace 6
isascii 128
b'Abc\xdfDef_1Az\x85' b'Abc\xdfdef_1az\x85' b'abc\xdfDef_1aZ\x85' b'abc\xdfdef_1az\x85' b'ABC\xdfDEF_1AZ\x85'
True True False
True False False True
True
isalpha 52
isalnum 62
isdigit 10
islower 26
isupper 26
istitle 26
isspace 6
isascii 128
bytearray(b'Abc\xdfDef_1Az\x85') bytearray(b'Abc\xdfdef_1az\x85') bytearray(b'abc\xdfDef_1aZ\x85') bytearray(b'abc\xdfdef_1az\x85') bytearray(b'ABC\xdfDEF_1AZ\x85')
True True False
True False False True
True
`,
    );
  });
  it("validates widths, counts columns by byte and checks the total before allocating", async () => {
    await check(
      String.raw`import sys
class Width:
    def __index__(self): return 5
for kind in bytes,bytearray:
    x=kind(b"xy")
    print(x.center(Width(),bytearray(b'!')),x.ljust(4),x.rjust(4),kind(b'-12').zfill(Width()))
    y=kind(b'\xff\tb\t\r\n\tz')
    print(y.expandtabs(tabsize=4),y.expandtabs(-1))
    for f,args in [(x.isalpha,(42,)),(x.center,(2,32)),(x.rjust,(4,memoryview(b'!'))),(x.hex,(':',2**1000)),(x.expandtabs,(2**40,)),(kind(b'\ta\n\t').expandtabs,(sys.maxsize,))]:
        try:
            f(*args)
        except (OverflowError,TypeError) as e:
            print(str(e))
`,
      String.raw`b'!!xy!' b'xy  ' b'  xy' b'-0012'
b'\xff   b   \r\n    z' b'\xffb\r\nz'
bytes.isalpha() takes no arguments (1 given)
center() argument 2 must be a byte string of length 1, not int
rjust() argument 2 must be a byte string of length 1, not memoryview
Python int too large to convert to C int
Python int too large to convert to C int
result too long
bytearray(b'!!xy!') bytearray(b'xy  ') bytearray(b'  xy') bytearray(b'-0012')
bytearray(b'\xff   b   \r\n    z') bytearray(b'\xffb\r\nz')
bytearray.isalpha() takes no arguments (1 given)
center() argument 2 must be a byte string of length 1, not int
rjust() argument 2 must be a byte string of length 1, not memoryview
Python int too large to convert to C int
Python int too large to convert to C int
result too long
`,
    );
  });
  it("dispatches factories and descriptors and deletes before translating bytes", async () => {
    await check(
      String.raw`import array
for kind in bytes,bytearray:
    a = kind.fromhex(array.array('B',b' 41\t62 0a '))
    print(a,kind.hex(a),a.fromhex(memoryview(b'00ff')))
    t=kind.maketrans(b'AAb',b'12A')
    print(type(t).__name__,a.translate(t),a.translate(t,delete=b'A'),a.translate(None) is a)
    for v in ('abc','1 x','x\xff',b'x\xff',()):
        try:
            kind.fromhex(v)
        except (TypeError,ValueError) as e:
            print(str(e))
    try:
        kind.hex(1)
    except TypeError as e:
        print(str(e))
`,
      String.raw`b'Ab\n' 41620a b'\x00\xff'
bytes b'2A\n' b'A\n' True
fromhex() arg must contain an even number of hexadecimal digits
non-hexadecimal number found in fromhex() arg at position 1
non-hexadecimal number found in fromhex() arg at position 1
non-hexadecimal number found in fromhex() arg at position 0
fromhex() argument must be str or bytes-like, not tuple
descriptor 'hex' for 'bytes' objects doesn't apply to a 'int' object
bytearray(b'Ab\n') 41620a bytearray(b'\x00\xff')
bytes bytearray(b'2A\n') bytearray(b'A\n') False
fromhex() arg must contain an even number of hexadecimal digits
non-hexadecimal number found in fromhex() arg at position 1
non-hexadecimal number found in fromhex() arg at position 1
non-hexadecimal number found in fromhex() arg at position 0
fromhex() argument must be str or bytes-like, not tuple
descriptor 'hex' for 'bytearray' objects doesn't apply to a 'int' object
`,
    );
  });
  it("handles index conversion, reentrant separator calls and repetition overflow", async () => {
    await check(
      String.raw`import sys
data=bytearray(b'AB')
class S(bytes):
    def __len__(self):
        data.clear()
        return 1
try:
    data.hex(S(b'.'))
except BufferError as e:
    print(str(e))
print(data)
data.clear()
print(data)
class Twice:
    def __index__(self): return 2
for b in (b'abc',bytearray(b'abc')):
    print(Twice()*b,b*Twice(),b*1 is b)
    try:
        b*sys.maxsize
    except (MemoryError,OverflowError) as e:
        print(type(e).__name__,repr(str(e)))
    try:
        b*=sys.maxsize
    except (MemoryError,OverflowError) as e:
        print(type(e).__name__,repr(str(e)),b)
`,
      String.raw`Existing exports of data: object cannot be re-sized
bytearray(b'AB')
bytearray(b'')
b'abcabc' b'abcabc' True
OverflowError 'repeated bytes are too long'
OverflowError 'repeated bytes are too long' b'abc'
bytearray(b'abcabc') bytearray(b'abcabc') False
MemoryError ''
MemoryError '' bytearray(b'abc')
`,
    );
  });
  it("uses the original codecs for every byte split, byte order and stream reset", async () => {
    await check(
      String.raw`import codecs,io
for enc in ('utf16','utf_16_le','utf-16be','utf32','utf_32_le','utf-32be'):
    sample='a\U00010203\ufeff\0'
    buf=sample.encode(enc)
    print(codecs.lookup(enc).name,buf.hex())
    for i in range(len(buf)+1):
        dec=codecs.getincrementaldecoder(enc)()
        a=dec.decode(buf[:i])
        state=dec.getstate()
        d=codecs.getincrementaldecoder(enc)()
        d.setstate(state)
        assert a+d.decode(buf[i:],True)==sample
    stream=io.BytesIO()
    w=codecs.getwriter(enc)(stream)
    w.write(sample[:1])
    w.write(sample[1:])
    print(stream.getvalue()==buf, codecs.getreader(enc)(io.BytesIO(buf)).read()==sample)
`,
      String.raw`utf-16 fffe610000d803defffe0000
True True
utf-16-le 610000d803defffe0000
True True
utf-16-be 0061d800de03feff0000
True True
utf-32 fffe00006100000003020100fffe000000000000
True True
utf-32-le 6100000003020100fffe000000000000
True True
utf-32-be 00000061000102030000feff00000000
True True
`,
    );
  });
  it("preserves byte offsets and errors at truncated and invalid code points", async () => {
    await check(
      String.raw`import codecs
for encoding in ('utf-16-le','utf-16-be','utf-32-le','utf-32-be'):
    for errors in ('replace','ignore','surrogatepass','backslashreplace','xmlcharrefreplace','namereplace'):
        print('a\udc80b'.encode(encoding,errors).hex())
    for raw in (b'\xff',b'\x00\xd8x',b'\xd8\x00\x00A',b'\x00\xdc\x00\x00',b'\xff\xff\xff\xff'):
        try:
            raw.decode(encoding)
        except UnicodeDecodeError as e:
            print(e.encoding,e.start,e.end,e.reason,repr(raw.decode(encoding,'backslashreplace')))
print(codecs.utf_16_ex_decode(b'\xff\xfe\x00\xd8'))
print(codecs.utf_32_ex_decode(b'\x00\x00\xfe\xff\x00\x00\x00A'))
print(codecs.readbuffer_encode('é'))
`,
      String.raw`61003f006200
61006200
610080dc6200
61005c00750064006300380030006200
610026002300350036003400340038003b006200
61005c00750064006300380030006200
utf-16-le 0 1 truncated data '\\xff'
utf-16-le 0 3 unexpected end of data '\\x00\\xd8\\x78'
utf-16-le 0 2 illegal encoding '\\x00\\xdc\x00'
0061003f0062
00610062
0061dc800062
0061005c007500640063003800300062
00610026002300350036003400340038003b0062
0061005c007500640063003800300062
utf-16-be 0 1 truncated data '\\xff'
utf-16-be 2 3 truncated data 'Ø\\x78'
utf-16-be 0 2 illegal UTF-16 surrogate '\\xd8\\x00A'
610000003f00000062000000
6100000062000000
6100000080dc000062000000
610000005c000000750000006400000063000000380000003000000062000000
61000000260000002300000035000000360000003400000034000000380000003b00000062000000
610000005c000000750000006400000063000000380000003000000062000000
utf-32-le 0 1 truncated data '\\xff'
utf-32-le 0 3 truncated data '\\x00\\xd8\\x78'
utf-32-le 0 4 code point not in range(0x110000) '\\xd8\\x00\\x00\\x41'
utf-32-le 0 4 code point in surrogate code point range(0xd800, 0xe000) '\\x00\\xdc\\x00\\x00'
utf-32-le 0 4 code point not in range(0x110000) '\\xff\\xff\\xff\\xff'
000000610000003f00000062
0000006100000062
000000610000dc8000000062
000000610000005c000000750000006400000063000000380000003000000062
00000061000000260000002300000035000000360000003400000034000000380000003b00000062
000000610000005c000000750000006400000063000000380000003000000062
utf-32-be 0 1 truncated data '\\xff'
utf-32-be 0 3 truncated data '\\x00\\xd8\\x78'
utf-32-be 0 4 code point not in range(0x110000) '\\xd8\\x00\\x00\\x41'
utf-32-be 0 4 code point not in range(0x110000) '\\x00\\xdc\\x00\\x00'
utf-32-be 0 4 code point not in range(0x110000) '\\xff\\xff\\xff\\xff'
('', 2, -1)
('A', 8, 1)
(b'\xc3\xa9', 2)
`,
    );
  });
});
