// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython conversion limits and data files on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("opens supplied UTF-8 data below the virtual root and isolates each evaluation", async () => {
    const main = {
      name: "main.py",
      text: `import os
os.chdir("/tmp")
with open("/data/sample.txt", encoding="utf-8") as values:
    print(values.read().strip())
print(os.stat("/data/sample.txt").st_size)
`,
    };
    for (const [path, data, expected] of [
      ["data/sample.txt", "π\n", "π\n3\n"],
      ["/data/sample.txt", "12.5\n", "12.5\n5\n"],
    ] as const) {
      const binary = compileEvaluatedPython(main, () => undefined, {
        backend,
        textFiles: new Map([[path, data]]),
      });
      expect(await runPython(binary)).toMatchObject({ output: expected, error: undefined });
    }
  });
  it("applies the decimal digit limit after validating separators and before formatting", async () => {
    await check(
      `import sys
print(sys.get_int_max_str_digits(),sys.int_info.default_max_str_digits,sys.int_info.str_digits_check_threshold)
for n in [0,-1,639,640,700,1.2,2**60]:
    try: print(sys.set_int_max_str_digits(n))
    except (TypeError,OverflowError,ValueError) as e: print(type(e).__name__,str(e))
    print(sys.get_int_max_str_digits())
sys.set_int_max_str_digits(640)
for f in [lambda: int('1'*641), lambda: int('_'.join('1'*641)),lambda: int('0'*641,0),lambda: int('a'*641,11),lambda: int('1'*641+'x'), lambda: str(10**640),lambda: repr(-10**640), lambda: format(10**640,'d')]:
    try: print(f())
    except ValueError as e: print(str(e)[:165])
print(int('1'*641,2).bit_length(),len(hex(10**640)),len(str(10**639)))
sys.set_int_max_str_digits(0)
print(len(str(10**640)))
`,
      `4300 4300 640
None
0
ValueError maxdigits must be >= 640 or 0 for unlimited
0
ValueError maxdigits must be >= 640 or 0 for unlimited
0
None
640
None
700
TypeError 'float' object cannot be interpreted as an integer
700
OverflowError Python int too large to convert to C int
700
Exceeds the limit (640 digits) for integer string conversion: value has 641 digits; use sys.set_int_max_str_digits() to increase the limit
Exceeds the limit (640 digits) for integer string conversion: value has 641 digits; use sys.set_int_max_str_digits() to increase the limit
Exceeds the limit (640 digits) for integer string conversion: value has 641 digits; use sys.set_int_max_str_digits() to increase the limit
Exceeds the limit (640 digits) for integer string conversion: value has 641 digits; use sys.set_int_max_str_digits() to increase the limit
invalid literal for int() with base 10: '1111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111
Exceeds the limit (640 digits) for integer string conversion; use sys.set_int_max_str_digits() to increase the limit
Exceeds the limit (640 digits) for integer string conversion; use sys.set_int_max_str_digits() to increase the limit
Exceeds the limit (640 digits) for integer string conversion; use sys.set_int_max_str_digits() to increase the limit
641 534 640
641
`,
    );
  });
  it("validates sys limit arguments including maxdigits by name", async () => {
    await check(
      `import sys
for args, kw in [((),{}), ((640,641),{}), ((),{'maxdigits':641}), ((640,),{'x':1}), ((None,),{}), ((10**90,),{})]:
    try: print(sys.set_int_max_str_digits(*args, **kw))
    except (TypeError, OverflowError) as e: print(str(e))
for f in [lambda:sys.get_int_max_str_digits(1),lambda:sys.get_int_max_str_digits(x=1)]:
    try: print(f())
    except TypeError as e: print(str(e))
`,
      `set_int_max_str_digits() missing required argument 'maxdigits' (pos 1)
set_int_max_str_digits() takes at most 1 argument (2 given)
None
set_int_max_str_digits() takes at most 1 argument (2 given)
'NoneType' object cannot be interpreted as an integer
Python int too large to convert to C int
sys.get_int_max_str_digits() takes no arguments (1 given)
sys.get_int_max_str_digits() takes no keyword arguments
`,
    );
  });
  it("dispatches ternary powers and validates format specifiers", async () => {
    await check(
      `class A:
    def __pow__(self, x, mod):
        print('pow',type(x).__name__)
        return NotImplemented
    def __rpow__(self, x, mod):
        return "reverse"
class B(A):
    def __rpow__(self, x, mod):
        print('sub',mod)
        return NotImplemented
class C:
    def __pow__(self, base, exp):
        print('third')
        return 'ok'
for a,b,c in [(A(),A(),2),(A(),B(),3),(A(),3,5),(2,A(),3),(2,3,A()),(4,5,C()),(2,3,4.0)]:
    try: print(pow(a,b,c))
    except TypeError as e: print(str(e))
for a,b,c in [(2,1j,3),(1j,2,3),(2,2,1j),(2,2.5,4)]:
    try: print(pow(a,b,c))
    except (TypeError,ValueError) as e: print(type(e).__name__,str(e))
for spec in (None, 42, False):
    try: print(format(2,spec))
    except TypeError as e: print(str(e))
`,
      `pow A
unsupported operand type(s) for ** or pow(): 'A', 'A', 'int'
sub 3
pow B
unsupported operand type(s) for ** or pow(): 'A', 'B', 'int'
pow int
unsupported operand type(s) for ** or pow(): 'A', 'int', 'int'
reverse
unsupported operand type(s) for ** or pow(): 'int', 'int', 'A'
unsupported operand type(s) for ** or pow(): 'int', 'int', 'C'
pow() 3rd argument not allowed unless all arguments are integers
ValueError complex modulo
ValueError complex modulo
ValueError complex modulo
TypeError pow() 3rd argument not allowed unless all arguments are integers
format() argument 2 must be str, not None
format() argument 2 must be str, not int
format() argument 2 must be str, not bool
`,
    );
  });
});
