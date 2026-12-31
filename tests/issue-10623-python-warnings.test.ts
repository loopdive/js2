// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython warnings on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("uses the caller's registry and restores filters after an exception", async () => {
    await check(
      `import warnings
def twice():
    warnings.warn("same", UserWarning)
with warnings.catch_warnings(record=True) as outer:
    warnings.resetwarnings()
    twice()
    twice()
    try:
        with warnings.catch_warnings(action="error", category=UserWarning):
            twice()
    except UserWarning as err:
        print(str(err))
    twice()
    print(len(outer), outer[0].filename, outer[0].lineno, outer[0].category.__name__)
    warnings.filterwarnings("ignore", "sa.*", UserWarning, r"__main__\\z")
    twice()
    print(len(outer))
`,
      "same\n2 main.py 3 UserWarning\n2\n",
    );
  });

  it("honours stacklevel and redirected stderr", async () => {
    await check(
      `import io, sys, warnings
sys.stderr = io.StringIO()
def report():
    warnings.warn("old", FutureWarning, stacklevel=2)
report()
print(sys.stderr.getvalue(), end="")
`,
      "main.py:5: FutureWarning: old\n  report()\n",
    );
  });

  it("keeps both components of a converted real and checks the imaginary input before warning", async () => {
    await check(
      `import warnings
class Number:
    def __complex__(self): return 4j
class Derived(complex):
    def __complex__(self): return self
with warnings.catch_warnings(record=True, action="always") as seen:
    print(complex(Number(), 3))
    print(complex(real=2j, imag=1j))
    print(complex(Derived(3j)))
    try:
        complex(2j, Number())
    except TypeError:
        print(len(seen))
    for msg in seen:
        print(msg.category.__name__, str(msg.message).split(" must")[0].split(" (")[0])
`,
      "7j\n(-1+2j)\n3j\n4\nDeprecationWarning complex() argument 'real'\nDeprecationWarning complex() argument 'real'\nDeprecationWarning complex() argument 'imag'\nDeprecationWarning __complex__ returned non-complex\n",
    );
  });

  it("reports the first bad escape after a successful decode and preserves byte values", async () => {
    await check(
      String.raw`import codecs, warnings
with warnings.catch_warnings(record=True, action="always") as log:
    print(codecs.escape_decode(rb"\x\501\q", "replace"))
    print(codecs.unicode_escape_decode(rb"\501"))
    print(codecs.raw_unicode_escape_decode(rb"\z"))
    try:
        codecs.escape_decode(rb"\q\x")
    except ValueError:
        print(len(log))
    print(str(log[0].message).split(" is")[0])
    print(str(log[1].message).split(" is")[0])
print(codecs.escape_encode(b"'\xff"))
print(b"%b:%03o:%c" % (b'ab'.upper(), 7, 255), "%c" % 65)
`,
      String.raw`(b'?A\\q', 8)
('Ł', 4)
('\\z', 2)
2
b"\501"
"\501"
(b"\\'\\xff", 2)
b'AB:007:\xff' A
`,
    );
  });

  it("uses the caller's class for inherited deprecation hooks", async () => {
    await check(
      `import warnings
class Base:
    def __init_subclass__(cls, label):
        cls.label = label
@warnings.deprecated("old")
class Old(Base, label="base"): pass
with warnings.catch_warnings(record=True, action="always") as log:
    class New(Old, label="child"): pass
    print(New.label, len(log), str(log[0].message))
`,
      "child 1 old\n",
    );
  });

  it("uses the same CPython pattern compiler for message and module filters", async () => {
    await check(
      `import warnings
with warnings.catch_warnings(record=True) as seen:
    warnings.simplefilter("always")
    warnings.filterwarnings("ignore", "[ab](?=c)", UserWarning, r"__main__\\z")
    for value in ("Ac", "bc", "cd", "ba"):
        warnings.warn(value)
    print([str(w.message) for w in seen])
`,
      "['cd', 'ba']\n",
    );
  });
});
