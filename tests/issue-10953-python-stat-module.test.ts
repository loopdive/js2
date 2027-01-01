// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython _stat on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("imports the guest constants and builtins into stat.py", async () => {
    await check(
      `import _stat as s
import stat
print(s.filemode is stat.filemode, stat.S_ISDIR is s.S_ISDIR, s.S_ISDIR.__self__ is s)
print(s.__name__,s.S_IMODE.__module__,s.filemode.__doc__,s.SF_SETTABLE)
print(len([k for k in dir(s) if not k.startswith("_")]), hasattr(s,"SF_RESTRICTED"))
for mode in (0,0o140755,0o100644,0o40755,0o120777,0o10600,0o20620,0o60660,0o107000,0o107777,0xffffffff):
    print(s.filemode(mode),s.S_IFMT(mode),s.S_IMODE(mode),s.S_ISREG(mode),s.S_ISDIR(mode))
`,
      `True True True
_stat _stat Convert a file's mode to a string of the form '-rwxrwxrwx' -65536
70 False
?--------- 0 0 False False
srwxr-xr-x 49152 493 False False
-rw-r--r-- 32768 420 True False
drwxr-xr-x 16384 493 False True
lrwxrwxrwx 40960 511 False False
prw------- 4096 384 False False
crw--w---- 8192 400 False False
brw-rw---- 24576 432 False False
---S--S--T 32768 3584 True False
-rwsrwsrwt 32768 4095 True False
?rwsrwsrwt 61440 4095 False False
`,
    );
  });
  it("keeps the pure Python implementation when the extension is blocked and rebuilds fresh modules", async () => {
    await check(
      `import sys
import stat, _stat
fun = stat.filemode
del sys.modules["stat"]
sys.modules["_stat"] = None
import stat as pure
print(pure is stat, pure.filemode is fun, pure.filemode.__module__, pure.filemode(-1))
print(pure.SF_SETTABLE,stat.SF_SETTABLE)
del sys.modules["_stat"],sys.modules["stat"]
import stat as again
import _stat as new
print(new is _stat, again is stat, again.filemode is new.filemode,fun is again.filemode,fun.__module__,fun(0o40700))
`,
      `False False stat ?rwsrwsrwt
4294901760 -65536
False False True False _stat drwx------
`,
    );
  });
  it("applies the unsigned long conversion before the file mode masks", async () => {
    await check(
      `import _stat
class Index:
    def __index__(self): return 0o40754
class Bad:
    def __index__(self): return None
class Sub(int):
    def __index__(self): return 0o100777
for x in [Index(),Bad(),Sub(0o40700),True,2**32-1,2**32,-1,1.5]:
    try: print(_stat.filemode(x))
    except Exception as e: print(type(e).__name__,str(e))
for args,kwargs in [((),{}),((1,2),{}),((),{"mode":1})]:
    try: print(_stat.S_ISDIR(*args,**kwargs))
    except Exception as e: print(type(e).__name__,str(e))
`,
      `drwxr-xr--
TypeError __index__ returned non-int (type NoneType)
drwx------
?--------x
?rwsrwsrwt
OverflowError Python int too large to convert to C unsigned long
OverflowError can't convert negative value to unsigned int
TypeError 'float' object cannot be interpreted as an integer
TypeError _stat.S_ISDIR() takes exactly one argument (0 given)
TypeError _stat.S_ISDIR() takes exactly one argument (2 given)
TypeError _stat.S_ISDIR() takes no keyword arguments
`,
    );
  });
  it("keeps the file-type predicates distinct for all sixteen type fields", async () => {
    await check(
      `import _stat
names=sorted(n for n in vars(_stat) if n.startswith('S_IS') and callable(getattr(_stat,n)))
print(names)
for i in range(16):
    mode=(i<<12)|0o1754
    print(i,[n for n in names if getattr(_stat,n)(mode)])
`,
      `['S_ISBLK', 'S_ISCHR', 'S_ISDIR', 'S_ISDOOR', 'S_ISFIFO', 'S_ISLNK', 'S_ISPORT', 'S_ISREG', 'S_ISSOCK', 'S_ISWHT']
0 []
1 ['S_ISFIFO']
2 ['S_ISCHR']
3 []
4 ['S_ISDIR']
5 []
6 ['S_ISBLK']
7 []
8 ['S_ISREG']
9 []
10 ['S_ISLNK']
11 []
12 ['S_ISSOCK']
13 []
14 []
15 []
`,
    );
  });
});
