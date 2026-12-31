// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython thread and clock protocols on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("tracks the main thread, locks, conditions and events", async () => {
    await check(
      `import _thread as low
import threading as t
m=t.main_thread()
print(t.current_thread() is m, m.ident == low.get_ident(), m.is_alive(), m.name, m.daemon)
print(t.enumerate()==[m], t.active_count(), low._count())
l=t.Lock()
print(l.locked(),l.acquire(False),l.locked(),l.acquire(False),l.acquire(timeout=0))
l.release()
with l as acquired: print(acquired,l.locked())
print(l.locked())
try: l.release()
except RuntimeError as err: print(err)
r=t.RLock()
with r:
    print(r.locked(),r._recursion_count())
    with r:
        print(r._is_owned(),r._recursion_count())
    print(r._recursion_count())
print(r.locked(),r._is_owned())
e=t.Event()
print(e.is_set(),e.wait(0))
e.set()
print(e.is_set(),e.wait(0))
e.clear()
print(e.is_set())
with t.Condition() as held: print(bool(held))
print(t.Semaphore(0).acquire(False))
`,
      "True True True MainThread False\nTrue 1 0\nFalse True True False False\nTrue True\nFalse\nrelease unlocked lock\nTrue 1\nTrue 2\n1\nFalse False\nFalse False\nTrue True\nFalse\nTrue\nFalse\n",
    );
  });

  it("rejects worker creation on WASI without executing the target", async () => {
    await check(
      `import threading as t
import _thread
observed=[]
def run(): observed.append(1)
for f in (lambda: _thread.start_joinable_thread(run),lambda: _thread.start_new_thread(run,()), t.Thread(target=run).start):
    try: f()
    except RuntimeError as e: print(type(e).__name__,str(e))
print(observed,t.active_count())
local=t.local()
local.value = 12
print(local.value,hasattr(t.local(),'value'))
`,
      "RuntimeError can't start new thread\nRuntimeError can't start new thread\nRuntimeError can't start new thread\n[] 1\n12 False\n",
    );
  });

  it("removes unreachable WeakSet members", async () => {
    await check(
      `from _weakrefset import WeakSet
class Token: pass
x, y = Token(), Token()
w = WeakSet([x, y])
w.add(y)
print(len(w),x in w, y in w)
del x
print(len(w),list(w)==[y])
w.discard(y)
print(len(w))
w.add(y)
w.clear()
print(y in w)
`,
      "2 True True\n1 True\n0\nFalse\n",
    );
  });

  it("validates lock arguments, saved recursion state and stack sizes", async () => {
    await check(
      `import _thread as m,sys,os
print(sys.flags.thread_inherit_context)
def report(f):
    try: print(f())
    except BaseException as e: print(type(e).__name__,str(e))
for n in (32768,65536,28672,28671,0):
    report(lambda:m.stack_size(n))
for f in (lambda:m.lock(1),lambda:m.allocate_lock(1),lambda:m.start_new_thread(lambda:0,(),None),lambda:m._ThreadHandle()._set_done(),lambda:m.RLock().acquire(blocking=False, timeout=0)):
    report(f)
for typ in (m.lock,m.RLock):
    q=typ()
    for f in (lambda:q.acquire(0,0),lambda:q.acquire(None),lambda:q.acquire(timeout=None),lambda:q.acquire(timeout=-0.5),lambda:q.acquire(timeout=float('nan')),lambda:q.acquire(timeout=0)):
        report(f)
    print(q.locked())
    q.release()
r=m.RLock()
with r as a:
    with r as b:
        print(a,b,type(b))
        state=r._release_save()
        print(state[0],state[1]==m.get_ident(),r.locked(),r._recursion_count())
        print(r._acquire_restore(state))
        print(r._recursion_count())
`,
      "0\n0\n32768\nValueError size not valid: 28672 bytes\nValueError size must be at least 28672 bytes\n65536\nTypeError lock expected 0 arguments, got 1\nTypeError _thread.allocate_lock() takes no arguments (1 given)\nTypeError optional 3rd arg must be a dictionary\nRuntimeError thread not started\nValueError can't specify a timeout for a non-blocking call\nValueError can't specify a timeout for a non-blocking call\nTrue\nTypeError 'NoneType' object cannot be interpreted as an integer or float\nValueError timeout value must be a non-negative number\nValueError Invalid value NaN (not a number)\nFalse\nTrue\nValueError can't specify a timeout for a non-blocking call\nTrue\nTypeError 'NoneType' object cannot be interpreted as an integer or float\nValueError timeout value must be a non-negative number\nValueError Invalid value NaN (not a number)\nTrue\nTrue\nTrue True <class 'bool'>\n2 True False 0\nNone\n2\n",
    );
  });

  it("restores contexts on return and rejects token reuse", async () => {
    await check(
      `from contextvars import Context,ContextVar,copy_context
v=ContextVar("name",default="default")
print(v.name, v.get())
try: Context()[v]
except KeyError: print("missing")
one = v.set("one")
saved = copy_context()
v.set("two")
print(v.get(),saved[v],saved.run(v.get))
print(saved.run(lambda: v.set("local")).old_value)
print(saved.get(v),v.get())
v.reset(one)
print(v.get(),len(copy_context()))
try: v.reset(one)
except RuntimeError: print("used")
try: saved.run(saved.run, v.get)
except RuntimeError: print("reentry")
with v.set("temp") as token:
    print(v.get(),token.var is v)
print(v.get())
`,
      "name default\nmissing\ntwo one one\none\nlocal two\ndefault 0\nused\nreentry\ntemp True\ndefault\n",
    );
  });

  it("imports CPython logging including its shutdown callback", async () => {
    await check(
      `import logging
print(logging.INFO)
`,
      "20\n",
    );
  });

  it("distinguishes a missing binding from a binding to Token.MISSING", async () => {
    await check(
      `from contextvars import Token, ContextVar, copy_context
v=ContextVar("v")
v.set(Token.MISSING)
t=v.set(None)
for f in (lambda: Token(),lambda: Token(1,2,3),lambda: copy_context().run(v.reset,t),lambda: ContextVar("other").reset(t)):
    try: f()
    except Exception as e: print(type(e).__name__)
v.reset(t)
print(v.get() is Token.MISSING)
`,
      "RuntimeError\nRuntimeError\nValueError\nValueError\nTrue\n",
    );
  });

  it("preserves frame identity, caller locals and stack bounds", async () => {
    await check(
      `import sys
def called():
    a=sys._getframe()
    b=sys._getframe(1)
    if a:
        print(a.f_code.co_name, a.f_back is b, sys._getframe() is a)
    print(b.f_code.co_name,b.f_locals["name"])
    try: sys._getframe(10)
    except ValueError as e: print(e)
def caller(name): called()
caller("here")
`,
      "called True True\ncaller here\ncall stack is not deep enough\n",
    );
  });

  it("formats UTC dates on both sides of the epoch and leap days", async () => {
    await check(
      `import time
for stamp in (0,-1,951827696,1609459200,1709164800,2147483647):
    t = time.gmtime(stamp)
    print(tuple(t),t.tm_zone,t.tm_gmtoff)
    print(time.strftime("%Y-%m-%d %H:%M:%S %w %j %Z %z",t))
print(time.strftime("%4Y",time.gmtime(0)))
print(tuple(time.localtime(0)) == tuple(time.gmtime(0)))
print(time.timezone, time.daylight,time.tzname)
`,
      "(1970, 1, 1, 0, 0, 0, 3, 1, 0) UTC 0\n1970-01-01 00:00:00 4 001 UTC +0000\n(1969, 12, 31, 23, 59, 59, 2, 365, 0) UTC 0\n1969-12-31 23:59:59 3 365 UTC +0000\n(2000, 2, 29, 12, 34, 56, 1, 60, 0) UTC 0\n2000-02-29 12:34:56 2 060 UTC +0000\n(2021, 1, 1, 0, 0, 0, 4, 1, 0) UTC 0\n2021-01-01 00:00:00 5 001 UTC +0000\n(2024, 2, 29, 0, 0, 0, 3, 60, 0) UTC 0\n2024-02-29 00:00:00 4 060 UTC +0000\n(2038, 1, 19, 3, 14, 7, 1, 19, 0) UTC 0\n2038-01-19 03:14:07 2 019 UTC +0000\n1970\nTrue\n0 0 ('UTC', 'UTC')\n",
    );
  });

  it("keeps the nanosecond remainder through carries and borrows", async () => {
    await check(
      `import time
a=time.time_ns()
print((a+1000000000)-a,(a-1)-a, (a-a)==0,a//1000000000>0, (a+1)>a, a>0, a==int(a))
print((a+999999999)-a, ((a-1)-a)%1000000000, (a-a)-1,(a-a)+1)
`,
      "1000000000 -1 True True True True True\n999999999 999999999 -1 1\n",
    );
  });

  it("clears references before running the live callbacks in reverse order", async () => {
    await check(
      `import weakref
class Token: pass
seen = []
def done(r):
    seen.append((r(),r.__callback__))
x = Token()
one = weakref.ref(x, done)
two = weakref.ref(x, lambda ref: seen.append("first"))
values = weakref.WeakValueDictionary()
values["x"] = x
print(weakref.getweakrefcount(x), one.__callback__ is done, values.get("x") is x)
del x
print(seen,one(),two(),len(values),values.get("x"))
`,
      "3 True True\n['first', (None, None)] None None 0 None\n",
    );
  });

  it("retains the interpreter callback stack across atexit imports", async () => {
    await check(
      `import atexit, sys
def first(x, key=1): print("first",x,key)
atexit.register(first, 1,key=2)
atexit.register(print, "ignored")
atexit.unregister(print)
print(atexit._ncallbacks())
del sys.modules["atexit"]
import atexit as other
other.register(print,"last")
print(atexit is other)
`,
      "2\nFalse\nlast\nfirst 1 2\n",
    );
  });

  it("preserves insertion order, key identity and in-place dict aliases", async () => {
    await check(
      `d={1:"a","two":2}
alias=d
other={True:"b",3:4}
print(d|other,d,other)
d |= [("k",1),(1,5)]
print(alias is d,alias)
`,
      "{1: 'b', 'two': 2, 3: 4} {1: 'a', 'two': 2} {True: 'b', 3: 4}\nTrue {1: 5, 'two': 2, 'k': 1}\n",
    );
  });

  it("distinguishes object methods from user-defined ordering", async () => {
    await check(
      `from functools import total_ordering
@total_ordering
class Score:
    def __init__(self,v): self.v=v
    def __eq__(self,other): return self.v==other.v
    def __lt__(self,other): return self.v<other.v
a,b=Score(1),Score(2)
print(a<b,a<=b,b>a,b>=a,a>=a)
print(object.__lt__(a,b) is NotImplemented, Score.__gt__ is object.__gt__)
`,
      "True True True True True\nTrue False\n",
    );
  });

  it("exposes the target floating point layout and validates format names", async () => {
    await check(
      `for arg in ("double","float","bad",1):
    try: print(float.__getformat__(arg))
    except Exception as e: print(type(e).__name__,e)
`,
      "IEEE, little-endian\nIEEE, little-endian\nValueError __getformat__() argument 1 must be 'double' or 'float'\nTypeError __getformat__() argument must be str, not int\n",
    );
  });

  it("resolves absolute and relative module names", async () => {
    await check(
      `import importlib
print(importlib.import_module("os.path").join("a","b"))
print(importlib.import_module(".abc","collections").Mapping.__name__)
`,
      "a/b\nMapping\n",
    );
  });

  it("reports the interpreter features of the single-threaded AOT target", async () => {
    await check(
      `import sys
print(sys._jit.is_available(),sys._jit.is_enabled(),sys._jit.is_active())
print(getattr(sys,"_is_gil_enabled",lambda:None)())
`,
      "False False False\nTrue\n",
    );
  });

  it("loads the original import machinery and supports nested import locks", async () => {
    await check(
      `import _imp,importlib.machinery as m, importlib.util
print(_imp.extension_suffixes(),_imp.pyc_magic_number_token,_imp.check_hash_based_pycs)
print(m.all_suffixes())
s=m.ModuleSpec("foo.bar",None)
print(s.name,s.parent,s.has_location,s.cached,s.submodule_search_locations)
print(importlib.util.resolve_name(".x",s.parent))
print(_imp.lock_held())
_imp.acquire_lock()
print(_imp.lock_held())
_imp.release_lock()
try: _imp.release_lock()
except Exception as e: print(type(e).__name__,e)
`,
      "['.cpython-314-wasm32-wasi.so', '.abi3.so', '.so'] 168627755 default\n['.py', '.pyc', '.cpython-314-wasm32-wasi.so', '.abi3.so', '.so']\nfoo.bar foo False None None\nfoo.x\nFalse\nTrue\nRuntimeError not holding the import lock\n",
    );
  });

  it("constructs a class through CPython types.new_class", async () => {
    await check(
      `import types
class Base: pass
D=types.new_class("D",(Base,),exec_body=lambda ns: ns.update({"x":42}))
print(D.__name__,D.x,issubclass(D,Base))
`,
      "D 42 True\n",
    );
  });

  it("runs the metaclass hooks and reports descriptor failures", async () => {
    await check(
      `import types
class Meta(type):
    def __new__(meta, name, bases, ns, *, flag):
        return super().__new__(meta, name, bases, ns)
    def __init__(self, name, bases, ns, *, flag):
        super().__init__(name,bases,ns)
        self.flag = flag
class Demo(metaclass=Meta, flag=12): pass
print(Demo.__name__, Demo.flag)
class D:
    def __set_name__(self, owner, name):
        raise ValueError("oops")
try:
    class Broken:
        member=D()
except ValueError as e: print(e.__notes__)
class Replace(type):
    def __new__(cls, name, bases, ns): return 42
class Result(metaclass=Replace): pass
print(Result)
space={}
exec("class Sample: pass",space)
print(space["Sample"].__module__)
`,
      "Demo 12\n[\"Error calling __set_name__ on 'D' instance 'member' in 'Broken'\"]\n42\nbuiltins\n",
    );
  });

  it("compares slices and sets and preserves read-only range attributes", async () => {
    await check(
      `a=range(False,True,True)
print(a.start,a.stop,a.step,1==a)
try: a.stop=3
except AttributeError as e: print(type(e).__name__)
print(slice(3)==slice(None,3),slice(3)==slice(None,4))
print({1}<{1,2},{1}<=frozenset([1]),{1,2}>={2,3})
try: slice()
except TypeError as e: print(e)
`,
      "0 1 1 False\nAttributeError\nTrue False\nTrue True False\nslice expected at least 1 argument, got 0\n",
    );
  });

  it("roundtrips non-UTF-8 paths with the WASI filesystem codec", async () => {
    await check(
      `import sys,os
print(sys.getfilesystemencoding(), sys.getfilesystemencodeerrors(),os.getpid())
print(os.fsencode("ñ"),os.fsencode(os.fsdecode(b"\\xff")))
print(hasattr(os,"listxattr"),hasattr(os,"lchmod"),hasattr(os,"getuid"))
`,
      "utf-8 surrogateescape 42\nb'\\xc3\\xb1' b'\\xff'\nFalse False False\n",
    );
  });

  it("preserves escaped bytes across incremental decoding and reports unencodable positions", async () => {
    await check(
      `import codecs, os
for raw in [b"\\x80\\xff",b"a\\xe2\\x82Z",b"\\xf0\\x9f\\x8c", b"\\xed\\xa0\\x80",b"k\\xc3\\xb1\\x80"]:
    s=os.fsdecode(raw)
    print([ord(x) for x in s], os.fsencode(s)==raw)
for codec in ("ascii","latin-1","utf-8"):
    print(chr(0xdcff).encode(codec,"surrogateescape"))
    for s in (chr(0xdc01),chr(0xdcff)+chr(0xdc01)):
        try: s.encode(codec,"surrogateescape")
        except UnicodeEncodeError as e: print(e.start,e.end)
d=codecs.getincrementaldecoder("utf-8")("surrogateescape")
print(d.decode(b"\\xe2")=="" ,ord(d.decode(b"",True)))
`,
      "[56448, 56575] True\n[97, 56546, 56450, 90] True\n[56560, 56479, 56460] True\n[56557, 56480, 56448] True\n[107, 241, 56448] True\nb'\\xff'\n0 1\n1 2\nb'\\xff'\n0 1\n1 2\nb'\\xff'\n0 1\n1 2\nTrue 56546\n",
    );
  });

  it("keeps the WASI process mask local to the evaluator", async () => {
    await check(
      `import os
for m in (0,0o777,0o022,0o1777,0):
    try: print(os.umask(m))
    except Exception as e: print(type(e).__name__,e)
`,
      "18\n0\n511\n18\n511\n",
    );
  });

  it("reads source descriptors and rejects writes without accessing the host", async () => {
    await check(
      `import os
d=os.open("/",os.O_RDONLY|os.O_DIRECTORY)
f=os.open("main.py",os.O_RDONLY,dir_fd=d)
print(os.read(f,6),os.read(f,2),os.fstat(f).st_size==os.stat("main.py").st_size)
os.close(f)
try: os.read(f,1)
except OSError as e: print(e.errno)
print("main.py" in os.listdir(d))
with os.scandir("/") as it:
    print([x.name for x in it if x.name=="main.py" and x.is_file()])
try: os.unlink("main.py",dir_fd=d)
except OSError as e: print(e.errno)
os.close(d)
`,
      "b'import' b' o' True\n8\nTrue\n['main.py']\n69\n",
    );
  });

  it("uses the supplied source tree and the original WASI sysconfig data", async () => {
    await check(
      `import sysconfig,os
print(sysconfig.is_python_build(),sysconfig.get_config_var("Py_GIL_DISABLED"),sysconfig.get_config_var("MULTIARCH"))
print(os.getcwd(), os.path.isfile("main.py"),os.path.isdir("/"),os.path.exists("missing"))
print(sysconfig.get_platform())
`,
      "False 0 wasm32-wasi\n/ True True False\nwasi-0.0.0-wasm32\n",
    );
  });
  it("does not simulate a wakeup or silently discard user finalizers", () => {
    expect(() => compile("import _thread\nl=_thread.allocate_lock()\nl.acquire()\nl.acquire(timeout=0.1)")).toThrow(
      /waiting for a held lock/,
    );
    expect(() => compile("class X:\n    def __del__(self): pass\nx=X()")).toThrow(/instances with __del__/);
  });
});
