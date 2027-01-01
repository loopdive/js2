// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs from the embedded CPython 3.14.6 guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python text scans on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("indexes and slices by Unicode code point", async () => {
    await check(
      `s = "ab🐟z" * 150
print(len(s), s[2], s[-2], s[1:6], s[-1:-6:-2], s[::203], s[500:1])
s = "abcd" * 150
print(len(s), s[2], s[-2], s[1:6], s[-1:-6:-2], s[::203], s[500:1])
s = ("X" + chr(0xdc80) + "Y") * 300
print(len(s), ord(s[1]), len(s[::-3]))
try: s[::0]
except ValueError as exc: print(exc)
`,
      "600 🐟 🐟 b🐟zab zbz az🐟 \n600 c c bcdab dbd adc \n900 56448 300\nslice step cannot be zero\n",
    );
  });

  it("preserves scanner positions across nested searches and Wasm growth", async () => {
    await check(
      `import re
s = "🐟ab" * 300
p = re.compile("(🐟)(a)")
scan = p.scanner(s, 1, len(s)-3)
print(scan.search().span(), scan.search().group(2))
def replace(m):
    if m.start() == 0:
        q = re.compile("x")
        print(q.search("a" * 500000 + "x").span())
    return m[1] + str(m.start())
value, n = p.subn(replace, s)
print(n, len(value), value[:8], value[-10:])
print(scan.search().span(), scan.search().pos)
print(re.subn("(?=🐟)|🐟", "-", s, 4)[0][:11])
`,
      "(3, 5) a\n(500000, 500001)\n300 1462 🐟0b🐟3b🐟6 🐟894b🐟897b\n(9, 11) 1\n--ab--ab🐟ab\n",
    );
  });

  it("reads changed byte buffers and isolates programs with shared subjects", async () => {
    await check(
      `import re
s = bytearray(b"aba" * 100)
p = re.compile(b"a")
scan = p.scanner(s)
print(scan.search().span())
s[2] = 98
print(scan.search().span())
t = b"ab" * 256
print(len(p.findall(t)), p.search(t, 123, 142).span())
print(re.compile(b"(a)b").search(t, 11).regs)
print(re.compile(b"ba").search(t, 11).regs)
`,
      "(0, 1)\n(3, 4)\n256 (124, 125)\n((12, 14), (12, 13))\n((11, 13),)\n",
    );
  });

  it("executes the original path replacement callback at scale", async () => {
    await check(
      `import os, posixpath
os.environ["A"] = "B"
n = 2000
print(posixpath.expandvars("$A" * n) == "B" * n)
print(posixpath.expandvars("\${A}A" * n) == "BA" * n)
print(posixpath.expandvars("\${" * n) == "\${" * n)
`,
      "True\nTrue\nTrue\n",
    );
  });

  it("retains each match, closure updates, captures, errors and limits", async () => {
    await check(
      `import re
def run():
    counter = 0
    saved = []
    def repl(m):
        nonlocal counter
        counter += 1
        if counter == 1 or counter == 300:
            saved.append(m)
        if counter == 2:
            return None
        return m["key"]
    out, n = re.subn("(?P<key>x)y", repl, "xy" * 300)
    print(n, counter, len(out), saved[0].span(), saved[1].span(), saved[0].lastgroup)
run()
print(re.split("(x)|(y)", "xy"))
print(re.subn("a", "b", "aaaa", count=-1))
class Limit:
    def __index__(self): return 2
print(re.subn("a", "b", "aaaa", count=Limit()))
try:
    re.sub("a", lambda m: 1/0, "a" * 400)
except ZeroDivisionError:
    print("raised")
`,
      "300 300 299 (0, 2) (598, 600) key\n['', 'x', None, '', None, 'y', '']\n('aaaa', 0)\n('bbaa', 2)\nraised\n",
    );
  });

  it("exposes non-callable values as catchable Python errors", async () => {
    await check(
      `import os
for value in (os.path.sep, None, 42, [], {}, True, b"a"):
    try: value()
    except TypeError as e: print(e)
`,
      "'str' object is not callable\n'NoneType' object is not callable\n'int' object is not callable\n'list' object is not callable\n'dict' object is not callable\n'bool' object is not callable\n'bytes' object is not callable\n",
    );
  });

  it("reserves match creation for the engine", async () => {
    await check(
      `import re
for args in ((), ("x",)):
    try: re.Match(*args)
    except TypeError as exc: print(exc)
`,
      "cannot create 're.Match' instances\ncannot create 're.Match' instances\n",
    );
  });

  it("observes changes to the subject made by the replacement", async () => {
    await check(
      `import re
s = bytearray(b"aba" * 110)
def change(m):
    if m.start() == 0:
        s[2] = 99
    return b"x"
out, n = re.subn(b"a", change, s)
print(out[:8], n)
`,
      "b'xbcxbxxb' 219\n",
    );
  });
});
