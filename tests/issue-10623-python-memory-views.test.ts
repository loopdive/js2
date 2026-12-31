// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

// Outputs checked with the pinned CPython 3.14.6 WASI build.
describe.each(["linear", "wasmgc"] as const)("Python shaped memory views on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("shares storage through native casts, indexing and read-only children", async () => {
    await check(
      `from binascii import hexlify
b=bytearray(range(24))
for f,shape in (('B',(2,3,4)), ('I',[2,3]), ('B',(24,)), ('I',(1,6))):
    v=memoryview(b).cast(f,shape)
    print(v.format, v.shape, v.strides, v.ndim, v.itemsize, len(v), v.nbytes)
    print(v.readonly,v.c_contiguous, v.f_contiguous,v.contiguous, v.suboffsets)
    print(v.tolist(), v[(-1,)*v.ndim])
    print(v.cast('B').shape, memoryview(v).shape, v.toreadonly().shape)
    print(hexlify(v)==hexlify(b),v.tobytes()==b)
v=memoryview(b).cast('B',(2,3,4))
v[1,2,-1]=42
print(b[-1],v[1,2,3])
for k in (0,(0,1),(0,1,2,3), (0,3,0),(0,1,-5),(), ('x',1,1)):
    try: print(v[k])
    except Exception as e: print(type(e).__name__,str(e))
`,
      "B (2, 3, 4) (12, 4, 1) 3 1 2 24\nFalse True False True ()\n[[[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11]], [[12, 13, 14, 15], [16, 17, 18, 19], [20, 21, 22, 23]]] 23\n(24,) (2, 3, 4) (2, 3, 4)\nTrue True\nI (2, 3) (12, 4) 2 4 2 24\nFalse True False True ()\n[[50462976, 117835012, 185207048], [252579084, 319951120, 387323156]] 387323156\n(24,) (2, 3) (2, 3)\nTrue True\nB (24,) (1,) 1 1 24 24\nFalse True True True ()\n[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23] 23\n(24,) (24,) (24,)\nTrue True\nI (1, 6) (24, 4) 2 4 1 24\nFalse True True True ()\n[[50462976, 117835012, 185207048, 252579084, 319951120, 387323156]] 387323156\n(24,) (1, 6) (1, 6)\nTrue True\n42 42\nNotImplementedError multi-dimensional sub-views are not implemented\nNotImplementedError sub-views are not implemented\nTypeError cannot index 3-dimension view with 4-element tuple\nIndexError index out of bounds on dimension 2\nIndexError index out of bounds on dimension 3\nNotImplementedError sub-views are not implemented\nTypeError memoryview: invalid slice key\n",
    );
  });
  it("validates dimensions and zero-dimensional views", async () => {
    await check(
      `b=memoryview(bytes(4))
for shape in (None, (), [], (0,), (-1,), (2.0,2), (1,1,1,1), (2,2), [4],4,'4',(1,)*65, (2**80,)):
    try:
        v=b.cast('B',shape)
        print(v.shape,v.strides,v.tolist())
    except Exception as e: print(type(e).__name__,str(e))
for v in (b.cast('I',()),b.cast('B',(2,2))):
    print(v.ndim, v.shape, v.strides, v.nbytes,v.tolist(),v[... ] is v if not v.ndim else 0)
    for op in (lambda:len(v),lambda:list(v),lambda:v[0],lambda:v[()],lambda:v.cast('B',(4,1)),lambda:v.cast('B')):
        try:
            a=op()
            print(a.shape if isinstance(a,memoryview) else a)
        except Exception as e: print(type(e).__name__,str(e))
`,
      "TypeError shape must be a list or a tuple\nTypeError memoryview: product(shape) * itemsize != buffer size\nTypeError memoryview: product(shape) * itemsize != buffer size\nValueError memoryview.cast(): elements of shape must be integers > 0\nValueError memoryview.cast(): elements of shape must be integers > 0\nTypeError memoryview.cast(): elements of shape must be integers\nTypeError memoryview: product(shape) * itemsize != buffer size\n(2, 2) (2, 1) [[0, 0], [0, 0]]\n(4,) (1,) [0, 0, 0, 0]\nTypeError shape must be a list or a tuple\nTypeError shape must be a list or a tuple\nValueError memoryview: number of dimensions must not exceed 64\nOverflowError Python int too large to convert to C ssize_t\n0 () () 4 0 True\nTypeError 0-dim memory has no length\nTypeError invalid indexing of 0-dim memory\nTypeError invalid indexing of 0-dim memory\n0\nTypeError memoryview: cast must be 1D -> ND or ND -> 1D\n(4,)\n2 (2, 2) (2, 1) 4 [[0, 0], [0, 0]] 0\n2\nNotImplementedError multi-dimensional sub-views are not implemented\nNotImplementedError multi-dimensional sub-views are not implemented\nNotImplementedError sub-views are not implemented\nTypeError memoryview: cast must be 1D -> ND or ND -> 1D\n(4,)\n",
    );
  });
  it("raises TypeError for non-string search operands", async () => {
    await check(
      `for x in (None, 2, b'x', True, [], object()):
    try: print(x in 'abcd')
    except Exception as e: print(type(e).__name__,str(e))
`,
      "TypeError 'in <string>' requires string as left operand, not NoneType\nTypeError 'in <string>' requires string as left operand, not int\nTypeError 'in <string>' requires string as left operand, not bytes\nTypeError 'in <string>' requires string as left operand, not bool\nTypeError 'in <string>' requires string as left operand, not list\nTypeError 'in <string>' requires string as left operand, not object\n",
    );
  });
  it("preserves outer strides and reads in either order", async () => {
    await check(
      `b=bytearray(range(24))
v=memoryview(b).cast('B',(4,3,2))
for a in (v[::-2],v[1:3],v[1:2:2],v[:0],v[::3].toreadonly()):
    print(a.shape,a.strides,a.tolist(),a.tobytes(),a.c_contiguous,a.f_contiguous)
    print(a.tobytes('F'),a.tobytes('A'),a==v,a==a.cast('B') if a.contiguous and a.nbytes else False)
for op in (lambda:v[...],lambda:v[1:2,2:3],lambda:v[1,2:3],lambda:v.count(2),lambda:v.index(1),lambda:2 in v,lambda:iter(v).__next__(),lambda:memoryview(b'').cast('B',(0,))):
    try: print(op())
    except Exception as e: print(type(e).__name__,str(e))
s=memoryview(b'x').cast('B',())
for op in (lambda:s[:],lambda:bool(s),lambda:s.count(2),lambda:s.index(1),lambda:1 in s,lambda:s.cast('B',(1,)),lambda:s.cast('B')):
    try:
        a=op()
        print(a.shape if isinstance(a,memoryview) else a)
    except Exception as e: print(type(e).__name__,str(e))
for k in (0,(1,1),(slice(1),slice(1)),slice(0,1), (0,0,1)):
    try: v[k] = 9
    except Exception as e: print(type(e).__name__,str(e))
print(b[:3])
`,
      "(2, 3, 2) (-12, 2, 1) [[[18, 19], [20, 21], [22, 23]], [[6, 7], [8, 9], [10, 11]]] b'\\x12\\x13\\x14\\x15\\x16\\x17\\x06\\x07\\x08\\t\\n\\x0b' False False\nb'\\x12\\x06\\x14\\x08\\x16\\n\\x13\\x07\\x15\\t\\x17\\x0b' b'\\x12\\x13\\x14\\x15\\x16\\x17\\x06\\x07\\x08\\t\\n\\x0b' False False\n(2, 3, 2) (6, 2, 1) [[[6, 7], [8, 9], [10, 11]], [[12, 13], [14, 15], [16, 17]]] b'\\x06\\x07\\x08\\t\\n\\x0b\\x0c\\r\\x0e\\x0f\\x10\\x11' True False\nb'\\x06\\x0c\\x08\\x0e\\n\\x10\\x07\\r\\t\\x0f\\x0b\\x11' b'\\x06\\x07\\x08\\t\\n\\x0b\\x0c\\r\\x0e\\x0f\\x10\\x11' False False\n(1, 3, 2) (12, 2, 1) [[[6, 7], [8, 9], [10, 11]]] b'\\x06\\x07\\x08\\t\\n\\x0b' True False\nb'\\x06\\x08\\n\\x07\\t\\x0b' b'\\x06\\x07\\x08\\t\\n\\x0b' False False\n(0, 3, 2) (6, 2, 1) [] b'' True True\nb'' b'' False False\n(2, 3, 2) (18, 2, 1) [[[0, 1], [2, 3], [4, 5]], [[18, 19], [20, 21], [22, 23]]] b'\\x00\\x01\\x02\\x03\\x04\\x05\\x12\\x13\\x14\\x15\\x16\\x17' False False\nb'\\x00\\x12\\x02\\x14\\x04\\x16\\x01\\x13\\x03\\x15\\x05\\x17' b'\\x00\\x01\\x02\\x03\\x04\\x05\\x12\\x13\\x14\\x15\\x16\\x17' False False\nTypeError memoryview: invalid slice key\nNotImplementedError multi-dimensional slicing is not implemented\nTypeError memoryview: invalid slice key\nNotImplementedError multi-dimensional sub-views are not implemented\nNotImplementedError multi-dimensional lookup is not implemented\nNotImplementedError multi-dimensional sub-views are not implemented\nNotImplementedError multi-dimensional sub-views are not implemented\nTypeError memoryview: cannot cast view with zeros in shape or strides\nTypeError invalid indexing of 0-dim memory\nTypeError 0-dim memory has no length\nTypeError invalid indexing of 0-dim memory\nTypeError invalid lookup on 0-dim memory\nTypeError argument of type 'memoryview' is not a container or iterable\n(1,)\n(1,)\nNotImplementedError sub-views are not implemented\nNotImplementedError sub-views are not implemented\nNotImplementedError memoryview slice assignments are currently restricted to ndim = 1\nNotImplementedError memoryview slice assignments are currently restricted to ndim = 1\nbytearray(b'\\x00\\t\\x02')\n",
    );
  });
  it("checks native format names and widths", async () => {
    await check(
      `for x in ('B','@B','I','@I','c','i','b','f','H','l','?', 'd','x','>I','1B', '',None):
    try:
        v=memoryview(bytes(8)).cast(x)
        print(v.format,v.shape,v.strides, v.tolist())
    except Exception as e: print(type(e).__name__,str(e))
`,
      "B (8,) (1,) [0, 0, 0, 0, 0, 0, 0, 0]\n@B (8,) (1,) [0, 0, 0, 0, 0, 0, 0, 0]\nI (2,) (4,) [0, 0]\n@I (2,) (4,) [0, 0]\nc (8,) (1,) [b'\\x00', b'\\x00', b'\\x00', b'\\x00', b'\\x00', b'\\x00', b'\\x00', b'\\x00']\ni (2,) (4,) [0, 0]\nb (8,) (1,) [0, 0, 0, 0, 0, 0, 0, 0]\nf (2,) (4,) [0.0, 0.0]\nH (4,) (2,) [0, 0, 0, 0]\nl (2,) (4,) [0, 0]\n? (8,) (1,) [False, False, False, False, False, False, False, False]\nd (1,) (8,) [0.0]\nValueError memoryview: destination format must be a native single character format prefixed with an optional '@'\nValueError memoryview: destination format must be a native single character format prefixed with an optional '@'\nValueError memoryview: destination format must be a native single character format prefixed with an optional '@'\nValueError memoryview: destination format must be a native single character format prefixed with an optional '@'\nTypeError cast() argument 'format' must be str, not None\n",
    );
  });
  it("writes signed, unsigned, character and floating-point fields", async () => {
    await check(
      `for f,x in (('c',b'X'),('b',-1),('?',True),('H',513),('h',-123),('i',-256),('I',0xffffffff),('L',256),('q',-2**50),('Q',2**64-1),('P',-1),('n',-5),('N',4),('f',2.5),('d',-1.0),('e',1.25)):
    try:
        v=memoryview(bytearray(8)).cast(f)
        v[-1]=x
        print(f,v[-1],v.hex(), v.tolist())
    except Exception as e: print(f,type(e).__name__,str(e))
for f,x in (('c',b'ab'),('c','x'),('B',-1),('B',256),('B',None),('@I',-1),('I',2**40),('b',128),('d','x')):
    v=memoryview(bytearray(8)).cast(f)
    try: v[0]=x
    except Exception as e: print(f,type(e).__name__,str(e))
`,
      "c b'X' 0000000000000058 [b'\\x00', b'\\x00', b'\\x00', b'\\x00', b'\\x00', b'\\x00', b'\\x00', b'X']\nb -1 00000000000000ff [0, 0, 0, 0, 0, 0, 0, -1]\n? True 0000000000000001 [False, False, False, False, False, False, False, True]\nH 513 0000000000000102 [0, 0, 0, 513]\nh -123 00000000000085ff [0, 0, 0, -123]\ni -256 0000000000ffffff [0, -256]\nI 4294967295 00000000ffffffff [0, 4294967295]\nL 256 0000000000010000 [0, 256]\nq -1125899906842624 000000000000fcff [-1125899906842624]\nQ 18446744073709551615 ffffffffffffffff [18446744073709551615]\nP 4294967295 00000000ffffffff [0, 4294967295]\nn -5 00000000fbffffff [0, -5]\nN 4 0000000004000000 [0, 4]\nf 2.5 0000000000002040 [0.0, 2.5]\nd -1.0 000000000000f0bf [-1.0]\ne 1.25 000000000000003d [0.0, 0.0, 0.0, 1.25]\nc ValueError memoryview: invalid value for format 'c'\nc TypeError memoryview: invalid type for format 'c'\nB ValueError memoryview: invalid value for format 'B'\nB ValueError memoryview: invalid value for format 'B'\nB TypeError memoryview: invalid type for format 'B'\n@I ValueError memoryview: invalid value for format 'I'\nI ValueError memoryview: invalid value for format 'I'\nb ValueError memoryview: invalid value for format 'b'\nd TypeError memoryview: invalid type for format 'd'\n",
    );
  });
  it("uses byte offsets for struct access through shaped views", async () => {
    await check(
      `import struct
data=bytearray(range(16))
v=memoryview(data).cast(format='I',shape=[2,2])
print(struct.unpack('4I',v))
struct.pack_into('I',v,12,123)
print(v[1,1],struct.unpack_from('I',v,12))
print(v.tobytes(order='F'),v.hex())
print(v==v.cast('B'), v==memoryview(data).cast('I'),v==memoryview(data).cast('i',(2,2)))
print(v.tobytes(None)==bytes(data))
for order in ('x', 'f', 1):
    try: print(v.tobytes(order))
    except Exception as e: print(type(e).__name__,str(e))
`,
      "(50462976, 117835012, 185207048, 252579084)\n123 (123,)\nb'\\x00\\x01\\x02\\x03\\x08\\t\\n\\x0b\\x04\\x05\\x06\\x07{\\x00\\x00\\x00' 000102030405060708090a0b7b000000\nFalse False True\nTrue\nValueError order must be 'C', 'F' or 'A'\nValueError order must be 'C', 'F' or 'A'\nTypeError tobytes() argument 'order' must be str or None, not int\n",
    );
  });
  it("pins a packed array until the last view releases it", async () => {
    await check(
      `from array import array
import struct
for code in "BHIf":
    a=array(code,[1,2,3])
    v=memoryview(a)
    print(v.format,v.shape,v.strides,v.obj is a,v.readonly)
    v[-1]=7
    a[0]=4
    print(a.tolist(),v.tolist(), bytes(a)==v.tobytes())
    try: a.append(11)
    except BufferError: print("pinned")
    v.release()
    a.append(9)
    print(a[::-1].tolist())
a=array('I', [0,0])
struct.pack_into('II',a,0,123,456)
print(a.tolist(), list(struct.iter_unpack('I',a)))
`,
      "B (3,) (1,) True False\n[4, 2, 7] [4, 2, 7] True\npinned\n[9, 7, 2, 4]\nH (3,) (2,) True False\n[4, 2, 7] [4, 2, 7] True\npinned\n[9, 7, 2, 4]\nI (3,) (4,) True False\n[4, 2, 7] [4, 2, 7] True\npinned\n[9, 7, 2, 4]\nf (3,) (4,) True False\n[4.0, 2.0, 7.0] [4.0, 2.0, 7.0] True\npinned\n[9.0, 7.0, 2.0, 4.0]\n[123, 456] [(123,), (456,)]\n",
    );
  });
});
