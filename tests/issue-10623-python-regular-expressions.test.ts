// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython 3.14.6 Lib/test/test_re.py and the imports used by tokenize and textwrap. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython regular expressions on %s", (backend) => {
  const build = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(build(text))).toMatchObject({ output, error: undefined });
  }
  it("uses original bytecode for Unicode, lookbehind, backtracking and empty matches", async () => {
    await check(
      String.raw`import re
m = re.search(r"(?P<word>\w+)-(\d+)?", "🐠Äbc-23")
print(m.span(), m.groupdict(), m.groups(), m.lastindex, m.lastgroup)
print(re.fullmatch("a+b", "AaB", re.I)[0], re.escape("a b@?🐠"))
print(re.findall("[Ѓกä]+", "ЃกÄ", re.I))
print(re.findall(r"(?<=_)([a-z]+)\1", "_abab_zx"))
print(re.fullmatch("a++a", "aa"), re.match("(?>a|ab)c", "abc"))
print(re.findall(rb"(a)|(b)", bytearray(b"ab")))
print(re.subn(r"(\w+)", r"<\1>", "Hi! abc"), re.split(r"(\d+)", "a12b3c"))
print([(m.span(), m.pos, m.endpos) for m in re.finditer(r".*?", "ab")])
print(re.compile("foo", re.I|re.M), re.search("foo", "foo"))
try: re.compile("a(")
except re.PatternError as e: print(e.pos, e.msg)
try: re.search("abc", b"abc")
except TypeError: print("mixed")
`,
      "(1, 7) {'word': 'Äbc'} ('Äbc', '23') 2 None\nAaB a\\ b@\\?🐠\n['ЃกÄ']\n['ab']\nNone None\n[(b'a', b''), (b'', b'b')]\n('<Hi>! <abc>', 2) ['a', '12', 'b', '3', 'c']\n[((0, 0), 0, 2), ((0, 1), 0, 2), ((1, 1), 0, 2), ((1, 2), 0, 2), ((2, 2), 0, 2)]\nre.compile('foo', re.IGNORECASE|re.MULTILINE) <re.Match object; span=(0, 3), match='foo'>\n1 missing ), unterminated subpattern\nmixed\n",
    );
  });
  it("keeps native word views live and bytearray snapshots independent", async () => {
    await check(
      String.raw`data = bytearray(b"abcdefgh")
words = memoryview(data).cast("I")
print(words.itemsize, words.strides, words.tolist(), list(words[::-1]), words[0])
words[0] = 4294967295
print(data, words.cast("B").tolist())
words[::-1] = words
print(data, words.nbytes)
try: memoryview(b"xyz").cast("I")
except TypeError as e: print(e)
data = bytearray(65536)
copy = bytes(data)
for i in range(65536):
    data[i] = i & 255
print(sum(copy),sum(data),data[65530:])
`,
      "4 (4,) [1684234849, 1751606885] [1751606885, 1684234849] 1684234849\nbytearray(b'\\xff\\xff\\xff\\xffefgh') [255, 255, 255, 255, 101, 102, 103, 104]\nbytearray(b'efgh\\xff\\xff\\xff\\xff') 8\nmemoryview: length is not a multiple of itemsize\n0 8355840 bytearray(b'\\xfa\\xfb\\xfc\\xfd\\xfe\\xff')\n",
    );
  });
  it("reads supplied source and enumerates prefix choices in order", async () => {
    await check(
      String.raw`import io
import itertools as it
with open(__file__) as f:
    print(f.mode, f.readable(), f.writable(), f.readline().strip())
with io.open(__file__, 'rb') as f:
    print(f.mode, f.read(9), f.writable())
    try: f.write(b"x")
    except io.UnsupportedOperation: print("read-only")
print(list(it.permutations("abc",2)),list(it.product("ab", repeat=2)))
print(list(it.takewhile(lambda n: n < 9, it.count(2, 3))))
print("%(x)s%(y)d%(x)s" % {"x":"@", "y":3})
print("a🐠b".translate({97: "A", 98: None}))
`,
      "r True False import io\nrb b'import io' False\nread-only\n[('a', 'b'), ('a', 'c'), ('b', 'a'), ('b', 'c'), ('c', 'a'), ('c', 'b')] [('a', 'a'), ('a', 'b'), ('b', 'a'), ('b', 'b')]\n[2, 5, 8]\n@3@\nA🐠\n",
    );
  });
  it("uses the original RawIOBase read and readall methods", async () => {
    await check(
      `import io
class Pipe(io.RawIOBase):
    def __init__(self): self.i = 0
    def readinto(self, b):
        if self.i > 1: return 0
        self.i += 1
        b[:2] = b"ab"
        return 2
p = Pipe()
print(io.DEFAULT_BUFFER_SIZE, p.read(3), p.readall(),p.read(3))
`,
      "131072 b'ab' b'ab' b''\n",
    );
  });
  it("rejects malformed bytecode before matching and bounds staged I/O", async () => {
    await check(
      `import _sre
try:
    _sre.compile("x", 0, [0], 0, {}, (None,))
except RuntimeError as err:
    print(err)
`,
      "invalid SRE code\n",
    );
    expect(() => build('open("not-uploaded.txt")')).toThrow(/supplied source/);
    expect(() => build('open(__file__, "wb")')).toThrow(/read-only/);
  });
});
