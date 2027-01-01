// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython numeric protocols on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("uses a supplied numbers module and follows the module published by its initializer", async () => {
    const files = new Map([
      [
        "numbers",
        `"""Numeric interface"""
import sys, implementation
implementation.__doc__ = __doc__
sys.modules[__name__] = implementation
`,
      ],
      ["implementation", "class Number: pass\n"],
    ]);
    const binary = compileEvaluatedPython(
      {
        name: "main.py",
        text: `from numbers import Number
import numbers, implementation
print(numbers is implementation, Number is implementation.Number)
print(numbers.__doc__, repr(numbers))
`,
      },
      (name) => (files.has(name) ? { name: name + ".py", text: files.get(name)! } : undefined),
      { backend },
    );
    expect(await runPython(binary)).toMatchObject({
      output: "True True\nNumeric interface <module 'implementation' from '/implementation.py'>\n",
      error: undefined,
    });
  });
  it("keeps the numeric predicates available without a library directory", async () => {
    await check(
      `from numbers import Integral, Real, Number
class I(int): pass
print(isinstance(1, Integral), isinstance(2.5, Real), isinstance(2j, Number))
print(I(513).bit_length(), I(513).bit_count())
`,
      "True True True\n10 2\n",
    );
  });
  it("gives a strict subclass priority only for a new reflected slot", async () => {
    await check(
      `class Left:
    def __divmod__(self, other):
        print('left', type(other).__name__)
        return 'first'
    def __rdivmod__(self, other):
        print('right', type(other).__name__)
        return 'second'
class Inherited(Left): pass
class Right(Left):
    def __rdivmod__(self, other):
        print('right subclass')
        return 'sub'
class Decline(Left):
    def __rdivmod__(self, other):
        print('declined')
        return NotImplemented
print(divmod(Left(),Left()))
print(divmod(Left(),Inherited()))
print(divmod(Left(),Right()))
print(divmod(Left(),Decline()))
print(divmod(Inherited(),Left()))
print(divmod(4,Left()))
`,
      `left Left
first
left Inherited
first
right subclass
sub
declined
left Decline
first
left Left
first
right int
second
`,
    );
  });
  it("declines without repeating a slot or trying the component operators", async () => {
    await check(
      `class A:
    def __divmod__(self,other):
        print('decline')
        return NotImplemented
    def __rdivmod__(self,other):
        return "unexpected"
class B:
    def __rdivmod__(self,other):
        return None
class Parts:
    def __floordiv__(self,other): return "floor"
    def __mod__(self,other): return "mod"
for a,b in [(A(),A()), (A(),B()), (Parts(),3), ("foo",1), ([],2), (1, {}), (A(),1), (1,None)]:
    try: print(divmod(a,b))
    except TypeError as e: print(str(e))
`,
      `decline
unsupported operand type(s) for divmod(): 'A' and 'A'
decline
None
unsupported operand type(s) for divmod(): 'Parts' and 'int'
unsupported operand type(s) for divmod(): 'str' and 'int'
unsupported operand type(s) for divmod(): 'list' and 'int'
unsupported operand type(s) for divmod(): 'int' and 'dict'
decline
unsupported operand type(s) for divmod(): 'A' and 'int'
unsupported operand type(s) for divmod(): 'int' and 'NoneType'
`,
    );
  });
  it("matches signed quotients, remainders, zero and call errors", async () => {
    await check(
      `for a,b in [(12,7),(-12,7),(12,-7),(-12,-7),(-2147483648,-1),(3.25,1.0),(-3.25,1.0),(3.25,-1.0),(-3.25,-1.0),(1.0,0.1),(False,-1),(True,True),(1,0),(0.0,0),(1,0.0),(1<<66,0)]:
    try: print(divmod(a,b))
    except ZeroDivisionError as e: print(str(e))
for args in ((),(1,),(1,2,3)):
    try: print(divmod(*args))
    except TypeError as e: print(str(e))
try: print(divmod(x=1,y=2))
except TypeError as e: print(str(e))
`,
      `(1, 5)
(-2, 2)
(-2, -2)
(1, -5)
(2147483648, 0)
(3.0, 0.25)
(-4.0, 0.75)
(-4.0, -0.75)
(3.0, -0.25)
(9.0, 0.09999999999999995)
(0, 0)
(1, 0)
division by zero
division by zero
division by zero
division by zero
divmod expected 2 arguments, got 0
divmod expected 2 arguments, got 1
divmod expected 2 arguments, got 3
divmod() takes no keyword arguments
`,
    );
  });
  it("keeps inherited int and float slots independent of floor and remainder overrides", async () => {
    await check(
      `class X(int):
    def __rdivmod__(self,other): return 'rdiv'
class Y(int):
    def __divmod__(self,other): return 'div'
class Z(int):
    def __floordiv__(self,other): return 100
    def __mod__(self,other): return 101
class F(float):
    def __rdivmod__(self,other): return 'rfloat'
for x,y in [(15,X(4)),(X(15),X(4)),(Y(15),X(4)),(X(15),Y(4)),(Z(15),4),(15,F(4)),(15.0,X(4)),(Y(15),4)]:
    try: print(divmod(x,y))
    except TypeError as e: print(str(e))
`,
      `rdiv
(3, 3)
div
(3, 3)
(3, 3)
rfloat
(3.0, 3.0)
div
`,
    );
  });
  it("preserves operand identity and retries a distinct inherited numeric slot", async () => {
    await check(
      `class A:
    def __divmod__(self,other): return NotImplemented
    def __rdivmod__(self,other): return "base"
class B(A): pass
class Z(int):
    def __divmod__(self,other): return NotImplemented
    def __rdivmod__(self,other): return NotImplemented
class I(int): pass
class F(float): pass
class U:
    def __rdivmod__(self,other): return type(other).__name__
for a,b in [(A(),B()),(Z(8),Z(3)),(Z(8),3),(8,Z(3)),(Z(8),I(3)),(I(8),Z(3)),(F(8),Z(3)),(Z(8),3.0),(I(4),U())]:
    try: print(divmod(a,b))
    except TypeError as e: print(str(e))
`,
      `base
unsupported operand type(s) for divmod(): 'Z' and 'Z'
(2, 2)
(2, 2)
(2, 2)
(2, 2)
(2.0, 2.0)
(2.0, 2.0)
I
`,
    );
  });
  it("honors rounding hooks before conversion and preserves wide integers", async () => {
    await check(
      `import math
class R:
    def __trunc__(self): return "cut"
    def __floor__(self): return "lower"
    def __ceil__(self): return "upper"
    def __float__(self): raise AssertionError
class FloatOnly:
    def __float__(self): return -2.25
class Index:
    def __index__(self): return 12
class I(int):
    def __float__(self): return 100.25
for v in [R(), FloatOnly(), Index(), I(7), 2**91+1, 0.9, -1.7, True, 'x']:
    for f in (math.trunc, math.floor, math.ceil):
        try: print(f(v))
        except TypeError as e: print(str(e))
`,
      `cut
lower
upper
type FloatOnly doesn't define __trunc__ method
-3
-2
type Index doesn't define __trunc__ method
12
12
7
7
7
2475880078570760549798248449
2475880078570760549798248449
2475880078570760549798248449
0
0
1
-1
-2
-1
1
1
1
type str doesn't define __trunc__ method
must be real number, not str
must be real number, not str
`,
    );
  });
  it("reduces modular powers with both exponent and modulus signs", async () => {
    await check(
      `for args in ((2,10,7), (-5,3,-7), (0,0,-4), (0,0,1), (2,-3,5), (-3,-2,-7), (10,2**61-3,2**61-1), (2,1,0), (6,-1,12), (1.0,2,4), (2,3,None)):
    try: print(pow(*args))
    except (ValueError,TypeError) as e: print(type(e).__name__,str(e))
`,
      `2
-6
-3
0
2
-3
2075258708292324556
ValueError pow() 3rd argument cannot be 0
ValueError base is not invertible for the given modulus
TypeError pow() 3rd argument not allowed unless all arguments are integers
8
`,
    );
  });
  it("binds unbound integer methods and formats built-in modules", async () => {
    await check(
      `import sys, math
print(repr(sys), "%r" % math)
class Bits(int): pass
for v in [True, -37, 2**99, Bits(130)]:
    print(int.bit_length(v),int.bit_count(v),int.is_integer(v))
try: int.bit_length("42")
except TypeError as e: print(str(e))
`,
      `<module 'sys' (built-in)> <module 'math' (built-in)>
1 1 True
6 3 True
100 1 True
8 2 True
descriptor 'bit_length' for 'int' objects doesn't apply to a 'str' object
`,
    );
  });
});
