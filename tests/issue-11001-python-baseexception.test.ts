// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython exception handling on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("exposes built-in exception bases and preserves SystemExit codes", async () => {
    await check(
      String.raw`for cls, base in ((SystemExit, BaseException), (PythonFinalizationError, RuntimeError), (ReferenceError, Exception), (UnicodeTranslateError, UnicodeError)):
    print(cls.__name__, issubclass(cls, base))
for args in ((), (3,), ("x",), (None,), (1, "b")):
    exc = SystemExit(*args)
    print(exc.args, exc.code, repr(exc), repr(str(exc)))
    exc.__init__()
    print(exc.args, exc.code)
try:
    raise SystemExit(4, "a")
except Exception:
    print("wrong")
except SystemExit as exc:
    print(exc.code is exc.args)
`,
      `SystemExit True
PythonFinalizationError True
ReferenceError True
UnicodeTranslateError True
() None SystemExit() ''
() None
(3,) 3 SystemExit(3) '3'
() 3
('x',) x SystemExit('x') 'x'
() x
(None,) None SystemExit(None) 'None'
() None
(1, 'b') (1, 'b') SystemExit(1, 'b') "(1, 'b')"
() (1, 'b')
True
`,
    );
  });
  it("checks every handler entry against the original BaseException class", async () => {
    await check(
      String.raw`class Unrelated:
    pass
class BaseException:
    pass
for candidate in (object, int, Unrelated, Unrelated(), BaseException, (ValueError, str), ((),), (), (Exception,)):
    try:
        try:
            raise ValueError("first")
        except candidate:
            print("caught")
    except TypeError as e:
        print(str(e), type(e.__context__).__name__)
    except ValueError:
        print("unhandled")
`,
      `catching classes that do not inherit from BaseException is not allowed ValueError
catching classes that do not inherit from BaseException is not allowed ValueError
catching classes that do not inherit from BaseException is not allowed ValueError
catching classes that do not inherit from BaseException is not allowed ValueError
catching classes that do not inherit from BaseException is not allowed ValueError
catching classes that do not inherit from BaseException is not allowed ValueError
catching classes that do not inherit from BaseException is not allowed ValueError
unhandled
caught
`,
    );
  });
  it("restores exception state and validates keys and containers", async () => {
    await check(
      String.raw`e = Exception("x")
for state in (None, {}, {"n": 4}, 12, {1: "x"}, {"args": (7,)}):
    try:
        print(e.__setstate__(state), getattr(e, "n", None), e.args)
    except TypeError as error:
        print(str(error))
`,
      `None None ('x',)
None None ('x',)
None 4 ('x',)
state is not a dictionary
attribute name must be string, not 'int'
None 4 (7,)
`,
    );
  });
  it("formats Unicode translation failures using code point positions", async () => {
    await check(
      String.raw`for text, start, end in (("x",0,1), ("é",0,1), ("π",0,1), ("a😀b",1,2), ("abc",0,3), ("abc",-1,1)):
    e = UnicodeTranslateError(text, start, end, "bad")
    print(str(e), e.encoding, e.object, e.start, e.end, e.reason)
for args in ((1,0,1,"bad"), ("a","x",1,"bad"), ("a",0,1,1)):
    try:
        UnicodeTranslateError(*args)
    except TypeError as error:
        print(str(error))
`,
      `can't translate character '\\x78' in position 0: bad None x 0 1 bad
can't translate character '\\xe9' in position 0: bad None é 0 1 bad
can't translate character '\\u03c0' in position 0: bad None π 0 1 bad
can't translate character '\\U0001f600' in position 1: bad None a😀b 1 2 bad
can't translate characters in position 0-2: bad None abc 0 3 bad
can't translate characters in position -1-0: bad None abc -1 1 bad
argument 1 must be str, not int
'str' object cannot be interpreted as an integer
argument 4 must be str, not int
`,
    );
  });
  it("preserves the original context for invalid generator handlers", async () => {
    await check(
      String.raw`def f(candidate):
    try:
        yield 1
        raise RuntimeError("inside")
    except candidate:
        yield 2
for candidate in (RuntimeError, (RuntimeError, int), (str,), 3):
    try:
        print(list(f(candidate)))
    except TypeError as e:
        print(str(e), type(e.__context__).__name__)
`,
      `[1, 2]
catching classes that do not inherit from BaseException is not allowed RuntimeError
catching classes that do not inherit from BaseException is not allowed RuntimeError
catching classes that do not inherit from BaseException is not allowed RuntimeError
`,
    );
  });
  it("retains key and value during reentrant exception state restoration", async () => {
    await check(
      String.raw`events = []
class Key(str):
    def __hash__(self):
        events.append("hash")
        state.clear()
        return super().__hash__()
state = {}
state[Key("payload")] = 91
e = Exception()
e.__setstate__(state)
print(events, len(state), e.payload)
class State(dict):
    def items(self):
        raise AssertionError
e.__setstate__(State(extra=73))
print(e.extra)
`,
      `['hash', 'hash', 'hash'] 0 91
73
`,
    );
  });
  it("validates except-star targets before splitting an exception group", async () => {
    await check(
      String.raw`try:
    try:
        raise ExceptionGroup("eg", [ValueError("problem")])
    except* (ValueError, str):
        print("wrong")
except TypeError as e:
    print(str(e), type(e.__context__).__name__)
try:
    try:
        raise ValueError("plain")
    except* (TypeError, ExceptionGroup):
        print("wrong")
except TypeError as e:
    print(str(e), type(e.__context__).__name__)
`,
      `catching classes that do not inherit from BaseException is not allowed ExceptionGroup
catching ExceptionGroup with except* is not allowed. Use except instead. ValueError
`,
    );
  });
  it("matches actual inheritance without calling metaclass instance checks", async () => {
    await check(
      String.raw`class Meta(type):
    def __instancecheck__(cls, obj):
        raise AssertionError
class E(Exception, metaclass=Meta):
    pass
class F(E):
    pass
for candidate in (ValueError, F):
    try:
        raise candidate()
    except E:
        print("matched")
    except ValueError:
        print("other")
`,
      `other
matched
`,
    );
  });
  it("preserves string subclass keys through descriptors and attribute storage", async () => {
    await check(
      String.raw`events = []
class Key(str):
    def __hash__(self):
        events.append("hash")
        return super().__hash__()
class Holder:
    def __setattr__(self, key, value):
        events.append(type(key).__name__)
        super().__setattr__(key, value)
o = Holder()
key = Key("item")
setattr(o, key, 18)
print(events, o.item, type(next(iter(o.__dict__))).__name__)
events.clear()
class Descriptor:
    def __set__(self, obj, value):
        events.append(value)
class With:
    item = Descriptor()
setattr(With(), key, 91)
print(events)
`,
      `['Key', 'hash', 'hash'] 18 Key
['hash', 91]
`,
    );
  });
});
