// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython print and exec on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("reports the exact legacy expression range, including Unicode, multiple values and inline suites", async () => {
    await check(
      `for source in ('print var;', 'if 1: print x,y,', 'print "😀"   # note', 'exec "pass" in g, l', 'x = print 4', 'print {1:2}', 'print True', 'print f"x{3}"', 'print a + b, c', 'print not x', 'print lambda: 1', 'print 1; print(2)', 'for x in a: print x', 'print 1,', 'exec code', 'print "a" "b"', 'print 3 if x else 1'):
    try:
        exec(source)
    except SyntaxError as e:
        print(e.msg, e.lineno, e.offset, e.end_lineno, e.end_offset)
`,
      `Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 10
Missing parentheses in call to 'print'. Did you mean print(...)? 1 7 1 17
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 10
Missing parentheses in call to 'exec'. Did you mean exec(...)? 1 1 1 20
Missing parentheses in call to 'print'. Did you mean print(...)? 1 5 1 12
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 12
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 11
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 14
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 15
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 12
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 16
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 8
Missing parentheses in call to 'print'. Did you mean print(...)? 1 13 1 20
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 9
Missing parentheses in call to 'exec'. Did you mean exec(...)? 1 1 1 10
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 14
Missing parentheses in call to 'print'. Did you mean print(...)? 1 1 1 20
`,
    );
  });
  it("keeps ordinary calls, subscripts, comprehension variables and conditional expressions valid", async () => {
    await check(
      `import io
def f(print, exec):
    return (print[0], print + 2 if False else print, exec(4), [print for _ in range(1)])
print(f([3], lambda x: x + 1))
print('A', 2, sep=None, end=None, flush=True)
print(1,2,sep='-',end='!')
print()
`,
      `(3, [3], 5, [[3]])
A 2
1-2!
`,
    );
  });
  it("validates options before conversion and dispatches each part to write", async () => {
    await check(
      `import io, sys
class Flag:
    def __bool__(self):
        print("flush?")
        return True
class Sink:
    def write(self, text):
        print("write", repr(text))
    def flush(self):
        print("flush!")
class Item:
    def __str__(self):
        print("format")
        return "ok"
s = Sink()
print(Item(), 2, sep='-', end='', file=s, flush=Flag())
for target in (None, s):
    for option in (dict(sep=1), dict(end=[])):
        try:
            print(Item(), file=target, flush=Flag(), **option)
        except TypeError as e:
            print(str(e))
try:
    print('x', file='')
except AttributeError as e:
    print(str(e))
`,
      `flush?
format
write 'ok'
write '-'
write '2'
write ''
flush!
flush?
sep must be None or a string, not int
flush?
end must be None or a string, not list
flush?
sep must be None or a string, not int
flush?
end must be None or a string, not list
'str' object has no attribute 'write'
`,
    );
  });
  it("preserves prior writes across callbacks, broken conversions and disconnected stdout", async () => {
    await check(
      `import io, sys
class Marker(str):
    def __str__(self):
        print("marker", end=':')
        return '!'
class Object:
    def __str__(self):
        print("inside", end=':')
        return "converted"
class Bad:
    def __str__(self):
        raise ValueError("boom")
print('before', Object(), 'after', sep=Marker('-'), end=Marker('.'))
try:
    print('first', Bad(), 'last', sep=",")
except ValueError as exc:
    print(str(exc))
class Flag:
    def __bool__(self):
        print("flag", file=saved)
        return True
saved = sys.stdout
sys.stdout = None
try:
    print('ignored', sep=4, flush=Flag())
finally:
    sys.stdout = saved
try:
    print('oops', bogus=1, flush=Flag())
except TypeError as exc:
    print(str(exc))
`,
      `beforemarker:!inside:convertedmarker:!aftermarker:!first,boom
flag
print() got an unexpected keyword argument 'bogus'
`,
    );
  });
  it("resolves stdout after the flush flag and retains it across conversions", async () => {
    await check(
      `import sys
class Sink:
    def write(self, text):
        print('received', repr(text), file=saved)
    def flush(self):
        print("flushed", file=saved)
class Redirect:
    def __bool__(self):
        sys.stdout = Sink()
        return True
class Restore:
    def __str__(self):
        sys.stdout = saved
        return "restored"
saved = sys.stdout
try:
    print('x', Restore(), 3, flush=Redirect())
finally:
    sys.stdout = saved
`,
      `received 'x'
received ' '
received 'restored'
received ' '
received '3'
received '\\n'
flushed
`,
    );
  });
});
