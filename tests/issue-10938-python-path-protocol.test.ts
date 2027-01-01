// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs from the embedded CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python path protocol on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("uses the original PathLike subclass hook and class subscription", async () => {
    await check(
      String.raw`import os, types
class Root:
    def __fspath__(self): return "ROOT"
class Inherited(Root):
    pass
class Blocked(Root):
    __fspath__ = None
class Real(os.PathLike):
    __slots__ = ()
    def __fspath__(self): return b"bytes"
class Other(os.PathLike):
    pass
for T in (Root,Inherited,Blocked,Real,str,bytes):
    print(T.__name__, issubclass(T, os.PathLike), isinstance(T(), os.PathLike))
print(issubclass(Root, Other), isinstance(os.PathLike[bytes], types.GenericAlias))
print(os.fspath(Real()),os.fsencode(Inherited()),os.fsdecode(Real()),hasattr(Real(),"__dict__"))
`,
      "Root True True\nInherited True True\nBlocked False False\nReal True True\nstr False False\nbytes False False\nFalse True\nb'bytes' b'ROOT' bytes False\n",
    );
  });

  it("propagates errors and resolves special methods on the type", async () => {
    await check(
      String.raw`import os
class Wrong:
    def __fspath__(self): return 42
class Empty:
    __fspath__ = None
class Fails:
    def __fspath__(self): raise AttributeError("callback")
class Absent: pass
x = Absent()
x.__fspath__ = lambda: "unexpected"
for f in (os.fspath, os._fspath):
    for obj in (Wrong(),Empty(),Fails(),x):
        try: print(f(obj))
        except (TypeError,AttributeError) as e: print(type(e).__name__,str(e))
`,
      "TypeError expected Wrong.__fspath__() to return str or bytes, not int\nTypeError expected str, bytes or os.PathLike object, not Empty\nAttributeError callback\nTypeError expected str, bytes or os.PathLike object, not Absent\nTypeError expected Wrong.__fspath__() to return str or bytes, not int\nTypeError expected str, bytes or os.PathLike object, not Empty\nAttributeError callback\nTypeError expected str, bytes or os.PathLike object, not Absent\n",
    );
  });

  it("preserves bool and int key representatives in path comparisons", async () => {
    await check(
      String.raw`def flags(a):
    return {i for i in a}
for a in ([True,False],[0,True,False,1],[False,1,True],[5,True,False,6,2]):
    print(list(flags(a)))
print(sorted([x for x in flags([True,False])]))
import posixpath
for paths in (["/one", "two"], ["one","/two"]):
    try: print(posixpath.commonpath(paths))
    except ValueError as e: print(e)
`,
      "[False, True]\n[0, True]\n[False, 1]\n[False, True, 2, 5, 6]\n[False, True]\nCan't mix absolute and relative paths\nCan't mix absolute and relative paths\n",
    );
  });

  it("imports the pinned ntpath implementation with drive and UNC paths", async () => {
    await check(
      String.raw`import ntpath
class Drive:
    def __fspath__(self): return "D:/a/../b"
print(ntpath.normpath(Drive()))
print(ntpath.splitroot(r"\\server\share\dir\file.txt"))
print(ntpath.splitext(b"C:/tmp/x.py"), ntpath.join("C:/tmp","D:dir"))
print(ntpath.commonpath(["C:/x/one", "C:/x/other"]))
`,
      "D:\\b\n('\\\\\\\\server\\\\share', '\\\\', 'dir\\\\file.txt')\n(b'C:/tmp/x', b'.py') D:dir\nC:\\x\n",
    );
  });

  it("accepts path and string subclasses in both native operations", async () => {
    await check(
      String.raw`import os
class Directory(os.PathLike):
    def __fspath__(self): return "a/../b"
class Bad:
    def __fspath__(self): return 12
class Sub(str): pass
class Indirect:
    def __fspath__(self): return Sub("a/../b")
for x in (Sub("a/../b"), Directory(), Indirect(), Bad()):
    try: print(os.path.normpath(x), os.path.splitroot(x))
    except TypeError as exc: print(exc)
print(issubclass(Directory, os.PathLike), issubclass(int, os.PathLike))
print("__fspath__" in str.__dict__, "__fspath__" in bytes.__dict__)
try: os.PathLike()
except TypeError: print("abstract")
`,
      "b ('', '', 'a/../b')\nb ('', '', 'a/../b')\nb ('', '', 'a/../b')\nexpected Bad.__fspath__() to return str or bytes, not int\nTrue False\nFalse False\nabstract\n",
    );
  });

  it("runs CPython fileutils on POSIX roots, raw bytes and NULs", async () => {
    await check(
      String.raw`import posix, posixpath
class Path:
    def __init__(self, value): self.value = value
    def __fspath__(self): return self.value
for s in ('', '.', '..', './..', './/abc///..//b', '/', '//', '///', '//u/../v', 'f/🐟/../ä', b'//a/../\xff', 'a/\x00/b', b'\x00//.'):
    print(posixpath.splitroot(s), posixpath.normpath(Path(s)))
print(posixpath.normpath(path='//a///b'), posixpath.splitroot(p='///x'))
print(posixpath.splitroot is posix._path_splitroot_ex, posixpath.normpath is posix._path_normpath)
for f in (posixpath.normpath, posixpath.splitroot):
    for args in ((), ('x','y'), (None,)):
        try: print(f(*args))
        except TypeError as e: print(e)
`,
      "('', '', '') .\n('', '', '.') .\n('', '', '..') ..\n('', '', './..') ..\n('', '', './/abc///..//b') b\n('', '/', '') /\n('', '//', '') //\n('', '/', '//') /\n('', '//', 'u/../v') //v\n('', '', 'f/🐟/../ä') f/ä\n(b'', b'//', b'a/../\\xff') b'//\\xff'\n('', '', 'a/\\x00/b') a/\u0000/b\n(b'', b'', b'\\x00//.') b'\\x00'\n//a/b ('', '/', '//x')\nTrue True\n_path_normpath() missing required argument 'path' (pos 1)\n_path_normpath() takes at most 1 argument (2 given)\n_path_normpath: path should be string, bytes or os.PathLike, not NoneType\n_path_splitroot_ex() missing required argument 'p' (pos 1)\n_path_splitroot_ex() takes at most 1 argument (2 given)\n_path_splitroot_ex: path should be string, bytes or os.PathLike, not NoneType\n",
    );
  });
});
