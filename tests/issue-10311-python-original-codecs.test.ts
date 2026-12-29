// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10311. Refresh the fixture with python3 -I stdlib-codecs.py > stdlib-codecs.txt. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

const fixture = (ext: string) => readFileSync(new URL("fixtures/python/stdlib-codecs." + ext, import.meta.url), "utf8");

describe.each(["wasmgc", "linear"] as const)("CPython codecs on %s", (backend) => {
  const build = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  it("runs original modules, including incremental decoding, aliases and error paths", async () => {
    const result = await runPython(build(fixture("py")));
    expect(result.error).toBeUndefined();
    expect(result.output).toBe(fixture("txt"));
  });
  it("preserves iterator identity, repeated reads and tuple subclass storage", async () => {
    const result = await runPython(
      build(`class Sequence(tuple):
    def __new__(cls, data):
        obj = tuple.__new__(cls, data)
        obj.state = iter(obj)
        return obj
    def __next__(self): return next(self.state)
class Source:
    def __init__(self, data): self.data = data
    def __iter__(self): return self
    def __next__(self): return next(self.data)
s = Sequence([1,2,3])
it = Source(s)
print(iter(it) is it, next(it), list(it), next(it, "end"))
print(s, s[1:], s == (1,2,3), s.index(3), s.count(1), issubclass(Sequence, tuple))
print(tuple(s) != s, s.index.__self__ is s, 2 in s, Sequence.__mro__[-1] is object, len({s: 1, (1,2,3): 2}))
class Different(tuple):
    def __eq__(self, value): return False
d=Different(s)
print(d==d,d!=d, (1,2)<s,hasattr(s,'_extends'))`),
    );
    expect(result.error).toBeUndefined();
    expect(result.output).toBe(
      "True 1 [2, 3] end\n(1, 2, 3) (2, 3) True 2 1 True\nFalse True True True 1\nFalse False True False\n",
    );
  });
  it("keeps registry changes local and distinguishes text codecs", async () => {
    const first = await runPython(
      build(`import codecs
def custom(name):
    if name == 'custom':
        return codecs.CodecInfo(codecs.ascii_encode, codecs.ascii_decode, name=name, _is_text_encoding=False)
codecs.register(custom)
print(codecs.encode('x','custom'))
try: 'x'.encode('custom')
except LookupError: print('not text')
try: b'x'.decode('custom')
except LookupError: print('not text')`),
    );
    expect(first.error).toBeUndefined();
    expect(first.output).toBe("b'x'\nnot text\nnot text\n");
    const fresh = await runPython(
      build("import codecs\ntry: codecs.lookup('custom')\nexcept LookupError: print('fresh')"),
    );
    expect(fresh.output).toBe("fresh\n");
  });
  it("reports uncaught decoding errors and preserves the input to codecs.decode", async () => {
    const failed = await runPython(build("b'\\xff'.decode()"));
    expect(failed.error).toBe(
      "UnicodeDecodeError: 'utf-8' codec can't decode byte 0xff in position 0: invalid start byte",
    );
    const define = `import codecs
def decoder(data):
    return (type(data).__name__, len(data))
codecs.register(lambda name: (None, decoder, None, None))
`;
    const generic = await runPython(build(define + "print(codecs.decode(b'abc', 'custom'))"));
    expect(generic.output).toBe("bytes\n");
    expect(() => build(define + "b'abc'.decode('custom')")).toThrow("needs memoryview");
  });
  it("refuses unsupported operations before a different codec can be selected", () => {
    expect(() =>
      build("import codecs\ncodecs.register(lambda name: codecs.lookup('ascii'))\nprint(codecs.lookup('UTF-16').name)"),
    ).toThrow("not supplied");
    expect(() => build("import codecs\ncodecs.charmap_decode(b'ab','strict',{97:0xd800,98:0xdc00})")).toThrow(
      "half of a character",
    );
    expect(() => build("import codecs\ncodecs.utf_16_encode('x')")).toThrow("not supported");
    expect(() => build("b'\\xff'.decode('utf8','custom')")).toThrow("unsupported codec error handler");
    expect(() => build("__import__('../x')")).toThrow("absolute module name");
  });
});
