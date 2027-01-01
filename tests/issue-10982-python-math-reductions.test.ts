// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython math on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("evaluates inverse, hyperbolic, gamma and error functions with domain checks", async () => {
    await check(
      `import math
for f in (math.asin, math.atan, math.tan, math.cosh, math.erf, math.erfc, math.gamma, math.lgamma):
    print(f.__name__, [round(f(v), 10) for v in (0.25, 0.5, 1.)])
print(math.atan2(-0.0, -0.0),math.gamma(6.),math.erfc(math.inf),math.erfc(-math.inf))
for fn,x in ((math.tan,math.inf),(math.asin,2),(math.gamma,0),(math.lgamma,-2),(math.cosh,1000)):
    try: fn(x)
    except Exception as e: print(type(e).__name__,str(e))
`,
      `asin [0.2526802551, 0.5235987756, 1.5707963268]
atan [0.2449786631, 0.463647609, 0.7853981634]
tan [0.2553419212, 0.5463024898, 1.5574077247]
cosh [1.0314130999, 1.1276259652, 1.5430806348]
erf [0.2763263902, 0.5204998778, 0.8427007929]
erfc [0.7236736098, 0.4795001222, 0.1572992071]
gamma [3.6256099082, 1.7724538509, 1.0]
lgamma [1.2880225247, 0.5723649429, 0.0]
-3.141592653589793 120.0 0.0 2.0
ValueError expected a finite input, got inf
ValueError expected a number in range from -1 up to 1, got 2.0
ValueError expected a noninteger or positive integer, got 0.0
ValueError expected a noninteger or positive integer, got -2.0
OverflowError math range error
`,
    );
  });
  it("scales vector norms, consumes iterable coordinates and validates lengths", async () => {
    await check(
      `import math
print(math.hypot(), math.hypot(-10), math.hypot(3,4), math.hypot(*([3.0]*25)))
print(math.hypot(3e-320,4e-320)==5e-320,math.hypot(1e308,1e308)/1e308)
print(math.hypot(math.nan,math.inf), math.isnan(math.hypot(math.nan,2)))
print(math.dist((i for i in [3,0,4]), iter([0,0,0])), math.dist([], []))
for fn,args in [(math.dist,([1],[])),(math.hypot,("x",)),(math.dist,([1],)),(math.fsum,()),(math.sumprod,([1],)),(math.sumprod,([],[],[])),(math.sumprod,([1],[]))]:
    try: fn(*args)
    except Exception as e: print(type(e).__name__,str(e))
try: math.hypot(x=3)
except Exception as e: print(str(e))
`,
      `0.0 10.0 5.0 15.0
True 1.4142135623730951
inf True
5.0 0.0
ValueError both points must have the same number of dimensions
TypeError must be real number, not str
TypeError dist expected 2 arguments, got 1
TypeError math.fsum() takes exactly one argument (0 given)
TypeError sumprod expected 2 arguments, got 1
TypeError sumprod expected 2 arguments, got 3
ValueError Inputs are not the same length
math.hypot() takes no keyword arguments
`,
    );
  });
  it("retains small partials and promotes integer products without losing bits", async () => {
    await check(
      `import math
print(math.fsum([1e16,1.0,-1e16]), math.fsum([1e-16,1,1e16]), math.fsum([]))
print(math.fsum(1.0/x for x in range(1,11)))
print(math.fsum([1e-300, -1e-300, 5e-324]) == 5e-324)
for data in ([1e308,1e308],[-math.inf,math.inf],[math.inf,math.nan]):
    try: print(math.fsum(data))
    except Exception as e: print(type(e).__name__,str(e))
print(math.sumprod([10,20,30], (1,2,3)), math.sumprod([],[]))
print(math.sumprod([1.0,1e101,1.0,-1e101],[1.]*4),math.sumprod([0.1]*20,[True,False]*10))
print(math.sumprod((2**65,2**70),(2**75,2**80)))
print(math.sumprod((-5,-5,10),(1.5,2**62,2**61)))
`,
      `1.0 1.0000000000000002e+16 0.0
2.9289682539682538
True
OverflowError intermediate overflow in fsum
ValueError -inf + inf in fsum
nan
140 0
2.0 1.0
1428641489280868045004631951841535658976870400
0.0
`,
    );
  });
  it("preserves callback order, nested calls and the iterator position on overflow", async () => {
    await check(
      `import math
class X:
    def __init__(self,x): self.x=x
    def __float__(self):
        print('float', self.x)
        return math.fsum([self.x])
print(math.dist([X(3),X(4)],[X(0),X(0)]))
print(math.hypot(X(3),X(4)))
class Product:
    def __mul__(self, value):
        print('mul',value)
        return self
    def __radd__(self, value):
        print('add', value)
        return 15
print(math.sumprod([5,Product(),5],[2,3,4]))
def items():
    print('one')
    yield 1e308
    print('two')
    yield 1e308
    print('three')
    yield 0
it=items()
try: math.fsum(it)
except OverflowError: print('overflow')
print(next(it))
`,
      `float 3
float 0
float 4
float 0
5.0
float 3
float 4
5.0
mul 3
add 10
35
one
two
overflow
three
0
`,
    );
  });
  it("decomposes binary64 values and computes the spacing at each extreme", async () => {
    await check(
      `import math
for n in (0,1,2,3,2**70):
    print(math.nextafter(-5e-324,1.,steps=n),math.nextafter(1.,0.,steps=n))
try: math.nextafter(1.,0.,steps=-1)
except ValueError as e: print(e)
for x in [0.,-0.,1.,-1., 5e-324,1.7976931348623157e308, math.inf,-math.inf,math.nan]:
    m,e=math.frexp(x)
    print(m,e,math.ulp(x),math.ldexp(m,e))
`,
      `-5e-324 1.0
-0.0 0.9999999999999999
5e-324 0.9999999999999998
1e-323 0.9999999999999997
1.0 0.0
steps must be a non-negative integer
0.0 0 5e-324 0.0
-0.0 0 5e-324 -0.0
0.5 1 2.220446049250313e-16 1.0
-0.5 1 2.220446049250313e-16 -1.0
0.5 -1073 5e-324 5e-324
0.9999999999999999 1024 1.99584030953472e+292 1.7976931348623157e+308
inf 0 inf inf
-inf 0 inf -inf
nan 0 nan nan
`,
    );
  });
  it("propagates CPython inverse normal errors and handles both tails", async () => {
    await check(
      `from _statistics import _normal_dist_inv_cdf as inv
for p in (0.,0.5,1.0,0.25,1e-14,0.975,-1.0):
    try: print(round(inv(p,10.,3.),10))
    except Exception as e: print(type(e).__name__,str(e))
print(inv(0.5,0,1))
`,
      `ValueError inv_cdf undefined for these parameters
10.0
ValueError inv_cdf undefined for these parameters
7.9765307494
-12.9518842788
15.8798919536
ValueError inv_cdf undefined for these parameters
0.0
`,
    );
  });
});
