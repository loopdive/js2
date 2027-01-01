// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Output measured on the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython frozen imports on %s", (backend) => {
  const build = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(build(text))).toMatchObject({ output, error: undefined });
  }
  it("keeps bootstrap modules when freezing is disabled", async () => {
    await check(
      String.raw`import sys,_imp
from importlib.machinery import FrozenImporter
for value in (-1,1,0):
    _imp._override_frozen_modules_for_tests(value)
    print(_imp.is_frozen("os"),_imp.is_frozen("_frozen_importlib"),_imp.is_frozen("zipimport"))
    print(_imp.find_frozen("__hello_alias__"))
    print(_imp.find_frozen("__phello__"))
    print(_imp.is_frozen("unknown"),_imp.find_frozen("unknown"))
    try: print(_imp.is_frozen_package("unknown"))
    except ImportError as e: print(e)
    copy=_imp._frozen_module_names()
    copy.clear()
    print(len(_imp._frozen_module_names()))
class Mode:
    def __index__(self): return -1
_imp._override_frozen_modules_for_tests(Mode())
print(_imp.is_frozen("abc"))
_imp._override_frozen_modules_for_tests(0)
`,
      String.raw`False True True
None
None
False None
No such frozen object named 'unknown'
3
True True True
(None, False, '__hello__')
(None, True, '__phello__')
False None
No such frozen object named 'unknown'
28
True True True
(None, False, '__hello__')
(None, True, '__phello__')
False None
No such frozen object named 'unknown'
28
False
`,
    );
  });
  it("validates overrides, aliases and package queries", async () => {
    await check(
      String.raw`import _imp
for name in ("_frozen_importlib","__hello_alias__","__phello_alias__","__phello__.ham.__init__","__hello_only__"):
    print(name,_imp.find_frozen(name),_imp.is_frozen_package(name))
for v in (None, 3.2, 2**38,"os",False):
    try: print(_imp._override_frozen_modules_for_tests(v))
    except Exception as e: print(type(e).__name__,str(e))
for func in (_imp.find_frozen,_imp.is_frozen_package,_imp.is_frozen):
    try: print(func(42))
    except Exception as e: print(type(e).__name__,e)
`,
      String.raw`_frozen_importlib (None, False, 'importlib._bootstrap') False
__hello_alias__ (None, False, '__hello__') False
__phello_alias__ (None, True, '__hello__') True
__phello__.ham.__init__ (None, False, '<__phello__.ham') False
__hello_only__ (None, False, None) False
TypeError 'NoneType' object cannot be interpreted as an integer
TypeError 'float' object cannot be interpreted as an integer
OverflowError Python int too large to convert to C int
TypeError 'str' object cannot be interpreted as an integer
None
TypeError find_frozen() argument 1 must be str, not int
TypeError is_frozen_package() argument must be str, not int
TypeError is_frozen() argument must be str, not int
`,
    );
  });
  it("returns real FrozenImporter specs and search locations", async () => {
    await check(
      String.raw`import _imp,importlib.machinery as m
for name in ('abc','os','stat','__phello__','__hello_alias__','__phello_alias__','__phello__.__init__','__hello_only__','nosuch'):
    spec=m.FrozenImporter.find_spec(name)
    if spec is None:
        print(name,None)
    else:
        print(spec.name,spec.origin,spec.loader is m.FrozenImporter,spec.has_location,spec.submodule_search_locations)
        print(spec.loader_state.filename,spec.loader_state.origname)
`,
      String.raw`abc frozen True False None
/python/lib/python3.14/abc.py abc
os frozen True False None
/python/lib/python3.14/os.py os
stat frozen True False None
/python/lib/python3.14/stat.py stat
__phello__ frozen True False ['/python/lib/python3.14/__phello__']
/python/lib/python3.14/__phello__/__init__.py __phello__
__hello_alias__ frozen True False None
/python/lib/python3.14/__hello__.py __hello__
__phello_alias__ frozen True False []
/python/lib/python3.14/__hello__.py __hello__
__phello__.__init__ frozen True False None
/python/lib/python3.14/__phello__/__init__.py <__phello__
__hello_only__ frozen True False None
None None
nosuch None
`,
    );
  });
  it("retains the loader chosen separately for each import", async () => {
    await check(
      String.raw`import _imp,importlib.machinery as m,sys
_imp._override_frozen_modules_for_tests(-1)
import __phello__
_imp._override_frozen_modules_for_tests(1)
import __phello__.spam as spam
_imp._override_frozen_modules_for_tests(0)
for mod in (__phello__,spam):
    print(mod.__name__, mod.__package__,mod.__file__)
    spec=mod.__spec__
    print(spec.loader is mod.__loader__,spec.origin,spec.has_location,spec.submodule_search_locations)
    print(mod.initialized)
print(spam is __phello__.spam)
del sys.modules["__phello__.spam"]
_imp._override_frozen_modules_for_tests(-1)
import __phello__.spam as fresh
print(spam is fresh, fresh is __phello__.spam, fresh.__loader__ is m.FrozenImporter)
_imp._override_frozen_modules_for_tests(0)
`,
      String.raw`__phello__ __phello__ /python/lib/python3.14/__phello__/__init__.py
True /python/lib/python3.14/__phello__/__init__.py True ['/python/lib/python3.14/__phello__']
True
__phello__.spam __phello__ /python/lib/python3.14/__phello__/spam.py
True frozen False None
True
True
False True False
`,
    );
  });
  it("respects sys.stdout redirection, explicit streams and None", async () => {
    await check(
      String.raw`import sys,io
original=sys.stdout
s=io.StringIO()
sys.stdout=s
print("one",2,sep="|",flush=True)
print("end",file=None,end="!")
print("original",file=original)
original.write("direct\n")
sys.stdout=None
print("unused")
sys.stdout=original
print(repr(s.getvalue()))
`,
      String.raw`original
direct
'one|2\nend!'
`,
    );
  });
  it("shares the override across imports of _imp in the same interpreter", async () => {
    await check(
      String.raw`import _imp,sys
_imp._override_frozen_modules_for_tests(-1)
del sys.modules["_imp"]
import _imp as fresh
print(fresh is _imp, fresh.is_frozen("stat"),_imp.is_frozen("stat"))
fresh._override_frozen_modules_for_tests(1)
print(fresh.is_frozen("stat"),_imp.is_frozen("stat"))
fresh._override_frozen_modules_for_tests(0)
`,
      String.raw`False False False
True True
`,
    );
  });

  it("keeps override state local to one evaluation", async () => {
    await check("import _imp\n_imp._override_frozen_modules_for_tests(-1)\nprint(_imp.is_frozen('stat'))", "False\n");
    await check("import _imp\nprint(_imp.is_frozen('stat'))", "True\n");
  });
  it("refuses requests for raw marshal bytes explicitly", () => {
    expect(() => build("import _imp\n_imp.find_frozen('os',withdata=True)")).toThrow(/marshalled frozen module data/);
  });
});
