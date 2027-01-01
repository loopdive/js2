// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython integer math and ratios on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("preserves exact gcd and lcm across signs, zero and wide operands", async () => {
    await check(
      `import math
for values in [(), (0,), (-3,), (-1, 0), (42, -28, 70), (True,), (False, 3), (2**90*9,2**121*7), (2**60+1, 2**80+1, -3), (0, 0, 0)]:
    for f in (math.gcd, math.lcm):
        n = f(*values)
        print(n, type(n).__name__)
`,
      `0 int
1 int
0 int
0 int
3 int
3 int
1 int
0 int
14 int
420 int
1 int
1 int
3 int
0 int
1237940039285380274899124224 int
167482727468899399985879689595323416576 int
1 int
4181389724724491842664728093729969127030787 int
0 int
0 int
`,
    );
  });
  it("converts all indices in order and bypasses int subclass hooks", async () => {
    await check(
      `import math
class Index:
    def __init__(self, value): self.value = value
    def __index__(self):
        print('index', self.value)
        return self.value
class Wrong:
    def __index__(self): return "3"
class Bad(int):
    def __index__(self): raise AssertionError
    def __abs__(self): raise AssertionError
class Stop:
    def __index__(self): raise RuntimeError("stop")
for f in (math.gcd, math.lcm):
    print(f(Bad(-25), Index(15), Index(10)))
    for values in [(0,1,Index(6),Wrong()),(0,1,1.0),(Index(2), Stop(), Index(3)),(None,)]:
        try: print(f(*values))
        except (TypeError, RuntimeError) as e: print(str(e))
    try: print(f(a=1))
    except TypeError as e: print(str(e))
`,
      `index 15
index 10
5
index 6
__index__ returned non-int (type str)
'float' object cannot be interpreted as an integer
index 2
stop
'NoneType' object cannot be interpreted as an integer
math.gcd() takes no keyword arguments
index 15
index 10
150
index 6
__index__ returned non-int (type str)
'float' object cannot be interpreted as an integer
index 2
stop
'NoneType' object cannot be interpreted as an integer
math.lcm() takes no keyword arguments
`,
    );
  });
  it("uses the typed math functions for runtime indices", async () => {
    await check(
      `import math, random
random.seed(117)
a = random.randrange(1,100)
b = random.randrange(1,100)
print(a,b,math.gcd(-a,b,18),math.lcm(a,b,12))
print(math.gcd(a),math.lcm(-a),math.gcd(0,a),math.lcm(a,0))
`,
      `31 24 1 744
31 31 31 0
`,
    );
  });
  it("returns reduced ratios from signed zero through the largest finite float", async () => {
    await check(
      `class N(int): pass
for v in [True,False,-5, 2**91+1, N(-7)]:
    print(v.numerator, v.denominator, v.as_integer_ratio(), int.as_integer_ratio(v))
for x in [0.0, -0.0, 0.875, -2.1, 9007199254740992.0, 5e-324, 1.7976931348623157e308]:
    print(x.as_integer_ratio() == float.as_integer_ratio(x), x.as_integer_ratio())
for v in [float('inf'), -float('inf'), float('nan')]:
    try: print(v.as_integer_ratio())
    except (ValueError, OverflowError) as e: print(type(e).__name__, str(e))
print(hasattr('abc', 'as_integer_ratio'),hasattr('abc', 'startswith'))
`,
      `1 1 (1, 1) (1, 1)
0 1 (0, 1) (0, 1)
-5 1 (-5, 1) (-5, 1)
2475880078570760549798248449 1 (2475880078570760549798248449, 1) (2475880078570760549798248449, 1)
-7 1 (-7, 1) (-7, 1)
True (0, 1)
True (0, 1)
True (7, 8)
True (-4728779608739021, 2251799813685248)
True (9007199254740992, 1)
True (1, 202402253307310618352495346718917307049556649764142118356901358027430339567995346891960383701437124495187077864316811911389808737385793476867013399940738509921517424276566361364466907742093216341239767678472745068562007483424692698618103355649159556340810056512358769552333414615230502532186327508646006263307707741093494784)
True (179769313486231570814527423731704356798070567525844996598917476803157260780028538760589558632766878171540458953514382464234321326889464182768467546703537516986049910576551282076245490090389328944075868508455133942304583236903222948165808559332123348274797826204144723168738177180919299881250404026184124858368, 1)
OverflowError cannot convert Infinity to integer ratio
OverflowError cannot convert Infinity to integer ratio
ValueError cannot convert NaN to integer ratio
False True
`,
    );
  });
  it("handles infinite values and runtime tolerance arguments", async () => {
    await check(
      `import math, random
class Real:
    def __float__(self): return 3.25
print(math.isclose(Real(), 3.25), math.isclose(3, 3.001, abs_tol=0.01))
for x,y in [(math.inf,math.inf),(-math.inf, math.inf),(0.0,-0.0),(math.nan, math.nan), (0.0,1e-12)]:
    print(math.isclose(x,y),math.isclose(x,y,abs_tol=1e-11))
try: math.isclose(2,2,rel_tol=-1)
except ValueError as e: print(str(e))
random.seed(8)
n = random.randrange(10,20)
print(math.isclose(n,n+1,rel_tol=0.2),math.isclose(n,n+1))
`,
      `True True
True True
False False
True True
False False
False True
tolerances must be non-negative
True False
`,
    );
  });
  it("rounds integer roots and half-integer powers without intermediate overflow", async () => {
    await check(
      `import math, random
class Index:
    def __index__(self): return 1729
for n in [0,1,2,3,4,True,Index(),(1<<200)-1,1<<200,10**81+12345,-1,1.0]:
    try: print(math.isqrt(n))
    except (ValueError,TypeError) as e: print(type(e).__name__, str(e))
for n,p in [(2.25,1.5),(4/9,-1.5),(27.0,-2.5),(1e80,1.5),(1e-70,-2.5)]:
    try: print(n**p)
    except OverflowError as e: print(str(e))
random.seed(8)
print(math.isqrt(random.randrange(100,999)))
`,
      `0
1
1
1
2
1
41
1267650600228229401496703205375
1267650600228229401496703205376
31622776601683793319988935444327185337195
ValueError isqrt() argument must be nonnegative
TypeError 'float' object cannot be interpreted as an integer
3.375
3.3750000000000004
0.00026399189263357376
1e+120
1e+175
18
`,
    );
  });
  it("honors reflected division after a declined slot", async () => {
    await check(
      `class A:
    def __truediv__(self, x):
        print('left')
        return NotImplemented
    def __rtruediv__(self, x):
        print('reverse')
        return 2
class B(A):
    def __rtruediv__(self, x):
        print('before')
        return NotImplemented
class C(A): pass
class Right:
    def __rtruediv__(self, x): return None
for x,y in [(A(),A()), (A(),B()), (B(),A()), (A(),C()), (A(),Right()), (A(),1), (12,A())]:
    try: print(x/y)
    except TypeError as e: print(str(e))
`,
      `left
unsupported operand type(s) for /: 'A' and 'A'
before
left
unsupported operand type(s) for /: 'A' and 'B'
left
reverse
2
left
reverse
2
left
None
left
unsupported operand type(s) for /: 'A' and 'int'
reverse
2
`,
    );
  });
  it("checks runtime numeric protocols without invoking properties", async () => {
    await check(
      `from typing import SupportsInt, SupportsFloat, SupportsIndex, SupportsComplex, SupportsBytes, SupportsRound, SupportsAbs
class A:
    def __int__(self): return 3
class B(A):
    __int__=None
class C(A): pass
class D:
    @property
    def __int__(self): raise AssertionError
class E: pass
e=E()
e.__int__=lambda: 7
for x in [False,1,1.2,2j,'',b'',[],None,A(),B(),C(),D(),e]:
    flags = ""
    for t in (SupportsInt, SupportsFloat, SupportsIndex, SupportsComplex, SupportsBytes, SupportsRound, SupportsAbs):
        flags += "I" if isinstance(x,t) else "-"
        flags += "S" if issubclass(type(x),t) else "-"
    print(type(x).__name__,flags)
`,
      `bool ISISIS----ISIS
int ISISIS----ISIS
float ISIS------ISIS
complex ------IS----IS
str --------------
bytes --------IS----
list --------------
NoneType --------------
A IS------------
B --------------
C IS------------
D IS------------
E I-------------
`,
    );
  });
  it("distinguishes inherited initialization from a custom allocator", async () => {
    await check(
      `class A: pass
class B:
    def __new__(cls, x=2): return object.__new__(cls)
class C:
    def __init__(self, x): pass
for v in [A(),B(),C(3)]:
    try: print(object.__init__(v,3))
    except TypeError as e: print(str(e))
    try: print(v.__init__(3))
    except TypeError as e: print(str(e))
`,
      `A.__init__() takes exactly one argument (the instance to initialize)
A.__init__() takes exactly one argument (the instance to initialize)
None
None
object.__init__() takes exactly one argument (the instance to initialize)
None
`,
    );
  });
});
