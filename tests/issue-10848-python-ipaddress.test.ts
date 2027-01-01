// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Outputs from CPython 3.14.6 on wasm32-wasi with the guest's fixed hash seed.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python ipaddress and key protocols on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("uses the original IPv4 and IPv6 classes, packed data and cached network properties", async () => {
    await check(
      String.raw`import ipaddress as ip
v4=ip.ip_address("192.0.2.1")
v6=ip.ip_address("2001:db8::1")
print(v4, v6, v6.packed.hex())
print(format(v4, "#_n"),format(v6,"#_n"))
print(v6 in ip.ip_network("2001:db8::/32"), v4.is_private)
print(ip.ip_address("::ffff:192.168.1.1").is_private)
net=ip.ip_network("2001:db8::/126")
print(net.broadcast_address, net.broadcast_address is net.broadcast_address)
print([str(x) for x in net.hosts()])
print({v6:42}[ip.ip_address(int(v6))])
`,
      `192.0.2.1 2001:db8::1 20010db8000000000000000000000001
0b1100_0000_0000_0000_0000_0010_0000_0001 0x2001_0db8_0000_0000_0000_0000_0000_0001
True True
True
2001:db8::3 True
['2001:db8::1', '2001:db8::2', '2001:db8::3']
42
`,
    );
  });
  it("slices and tests ranges without narrowing endpoints or forcing len on iteration", async () => {
    await check(
      String.raw`a=2**128
r=range(a-8,a,2)
print(list(r[::-2]),r[-1],len(r), a-3 in r,a-2 in r)
print(range(a)[a-1],bool(range(a)),range(a)[::a]==range(1))
try: len(range(a))
except OverflowError: print("overflow")
for x in range(2**40):
    print(x)
    break
it=iter([1,4,9])
print({1,2}.issuperset(it),next(it))
print({"a","b"}.issubset({"c","b","a"}),set("ab").isdisjoint("b"))
`,
      `[340282366920938463463374607431768211454, 340282366920938463463374607431768211450] 340282366920938463463374607431768211454 4 False True
340282366920938463463374607431768211455 True True
overflow
0
False 9
True False
`,
    );
  });
  it("resolves collisions per container across updates, deletion and nested keys", async () => {
    await check(
      String.raw`class Key:
    def __init__(self,n): self.n=n
    def __hash__(self): return 7
    def __eq__(self,other): return isinstance(other, Key) and self.n==other.n
a=Key(1)
b=Key(2)
d={a:"one",b:"two"}
d[Key(1)]="first"
print(len(d),next(iter(d)) is a,d[Key(1)])
del d[a]
print(a in d,d.pop(Key(2)),len(d))
print({((a,),()): 3}[((Key(1),),())])
print({a,b}=={Key(2),Key(1)},{a}=={b},{a}.isdisjoint({b}),{a}.issubset({b}))
print(len({a,b,Key(1)}),{a:1,b:2}=={Key(2):2,Key(1):1})
`,
      `2 True first
False two 0
3
True False True False
2 True
`,
    );
  });
  it("dispatches data descriptors before instance dictionary entries", async () => {
    await check(
      String.raw`class D:
    def __get__(self,obj,cls):
        if obj is None: return self
        return obj.x+1
    def __set__(self,obj,v): obj.x=v
    def __delete__(self,obj): del obj.x
class Owner:
    y=D()
o=Owner()
o.__dict__["y"]=99
o.y=10
print(o.y,Owner.y is Owner.y)
del o.y
print(hasattr(o,"x"),object.__eq__(o,object()) is NotImplemented)
`,
      `11 True
False True
`,
    );
  });
  it("requires the index protocol and groups sign-aware zero padding", async () => {
    await check(
      String.raw`import operator
class Missing:
    def __int__(self): return 3
class Bad:
    def __index__(self): return "hello"
class Good:
    def __index__(self): return 2
for f in (operator.index, range, hex):
    for obj in (Missing(),Bad()):
        try: f(obj)
        except TypeError as exc: print(exc)
print(operator.index(True),operator.index(Good()),hex(Good()))
print(format(255, "#010_x"),format(-(2**80), "#_X"),format(10,"+08,d"))
`,
      `'Missing' object cannot be interpreted as an integer
__index__ returned non-int (type str)
'Missing' object cannot be interpreted as an integer
__index__ returned non-int (type str)
'Missing' object cannot be interpreted as an integer
__index__ returned non-int (type str)
1 2 0x2
0x000_00ff -0X1_0000_0000_0000_0000_0000 +000,010
`,
    );
  });
  it("keeps exact iterator state and hints past the WASI long limit", async () => {
    await check(
      String.raw`for r in (range(2**40),range(2**128-10,2**128,2),range(2**128)):
    it=iter(r)
    print(type(it).__name__,it.__length_hint__())
    print(next(it))
    print(it.__length_hint__())
    it.__setstate__(1)
    print(next(it))
`,
      `longrange_iterator 1099511627776
0
1099511627775
2
longrange_iterator 5
340282366920938463463374607431768211446
4
340282366920938463463374607431768211450
longrange_iterator 340282366920938463463374607431768211456
0
340282366920938463463374607431768211455
2
`,
    );
  });
  it("matches compact Unicode, byte and recursive tuple hashes", async () => {
    await check(
      String.raw`import sys
for x in ["", "abc", b"abc", "\xe4", "a\u2603", "a\U0001f600", b"a\x00b", (), (1,2), (1,"test",None), ((-1,2**128),), 2**128]:
    print(hash(x))
`,
      `0
-1600925533
-1600925533
-880683291
-398820964
367277020
-1502925304
750394483
994727857
-1607984293
-1687924505
16
`,
    );
  });
});
