// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython selectors and WASI descriptors on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("distinguishes unsupported platform modules from Python modules", async () => {
    await check(
      `import importlib,os,sys,subprocess
print(sys.platform,subprocess._mswindows,subprocess._can_fork_exec)
for name in "msvcrt _winapi fcntl _posixsubprocess".split():
    try: importlib.import_module(name)
    except ModuleNotFoundError as e: print(str(e))
print(hasattr(os,"O_TMPFILE"),hasattr(os,"POSIX_SPAWN_CLOSEFROM"))
`,
      "wasi False False\nNo module named 'msvcrt'\nNo module named '_winapi'\nNo module named 'fcntl'\nNo module named '_posixsubprocess'\nFalse False\n",
    );
  });

  it("copies property getter docs and preserves OS exception details", async () => {
    await check(
      `import os
print(hasattr(os,"pipe2"),hasattr(os,"POSIX_SPAWN_CLOSEFROM"),hasattr(os,"O_TEMPORARY"))
def get(self):
    "from getter"
    return 17
p=property(get)
print(p.__doc__)
p.__doc__="changed"
q=p.setter(lambda self,value:None)
print(q.__doc__,p.__doc__)
p.__doc__="later"
print(q.__doc__,p.__doc__)
print(property(fget=get,doc="explicit").__doc__)
try: property(get, fget=get)
except TypeError as e: print(e)
for e in (FileNotFoundError(44,"Missing","x"),OSError(52,"Function not implemented"),OSError("bad")):
    print(str(e), e.errno, e.filename,e.args)
`,
      "False False False\nfrom getter\nfrom getter changed\nfrom getter later\nexplicit\nargument for property() given by name ('fget') and position (1)\n[Errno 44] Missing: 'x' 44 x (44, 'Missing')\n[Errno 52] Function not implemented 52 None (52, 'Function not implemented')\nbad None None ('bad',)\n",
    );
  });

  it("selects a poll implementation through the original selectors module", async () => {
    await check(
      `import selectors
with selectors.DefaultSelector() as sel:
    print(sel.select(0))
    k=sel.register(102,selectors.EVENT_READ,"test")
    print(k.fd,k.events,k.data,len(sel.get_map()))
    print(sel.select(0)==[(k,selectors.EVENT_READ)])
    print(sel.unregister(k.fd)==k)
print(selectors.SelectorKey.fd.__doc__)
`,
      "[]\n102 1 test 1\nTrue\nTrue\nUnderlying file descriptor.\n",
    );
  });

  it("reports the WASI target and nonblocking select results", async () => {
    await check(
      `import select, selectors, os, subprocess
print(subprocess._mswindows,subprocess._can_fork_exec,selectors.DefaultSelector.__name__)
def report(f):
    try: print(f())
    except Exception as e: print(type(e).__name__,e)
for f in (lambda: select.select([],[],[],0),lambda: select.select([100],[],[],0),lambda:select.select([-1],[],[],0),lambda: select.select([],[],[],-1),lambda:select.poll().poll(0)):
    report(f)
p=select.poll()
for f in (lambda:p.register(-1),lambda:p.register(100, -1),lambda:p.modify(100,select.POLLIN),lambda:p.unregister(100),lambda:p.register(100,select.POLLIN),lambda:p.poll(0),lambda:p.unregister(100),lambda:p.register(100,0),lambda:p.poll(0)):
    report(f)
for fd in (0,1,2):
    q=select.poll()
    q.register(fd)
    report(lambda:q.poll(0))
    report(lambda:select.select([fd],[fd],[],0))
`,
      "False False PollSelector\n([], [], [])\n([], [], [])\nValueError file descriptor cannot be a negative integer (-1)\nValueError timeout must be non-negative\n[]\nValueError file descriptor cannot be a negative integer (-1)\nValueError Cannot convert negative int\nFileNotFoundError [Errno 44] No such file or directory\nKeyError 100\nNone\n[(100, 16384)]\nNone\nNone\n[]\n[(0, 4096)]\n([], [], [])\n[(1, 4096)]\n([], [], [])\n[(2, 4096)]\n([], [], [])\n",
    );
  });

  it("checks masks, timeout arguments and descriptor conversions", async () => {
    await check(
      `import select
def check(f):
    try: print(f())
    except Exception as e: print(type(e).__name__,e)
for event in (0,1,2,3,4,0xffff,0x10000):
    p=select.poll()
    for fd in (0,1,2,100): check(lambda:p.register(fd,event))
    check(lambda:p.poll(0))
for arg in (1,"x",None):
    check(lambda:select.select(arg,[],[],0))
    check(lambda:select.poll().register(arg))
check(lambda:select.select([1024],[],[],0))
`,
      "None\nNone\nNone\nNone\n[]\nNone\nNone\nNone\nNone\n[(0, 4096), (1, 4096), (2, 4096), (100, 16384)]\nNone\nNone\nNone\nNone\n[(0, 4096), (1, 4096), (2, 4096), (100, 16384)]\nNone\nNone\nNone\nNone\n[(0, 4096), (1, 4096), (2, 4096), (100, 16384)]\nNone\nNone\nNone\nNone\nOSError [Errno 52] Function not implemented\nNone\nNone\nNone\nNone\n[(0, 4096), (1, 4096), (2, 4096), (100, 16384)]\nOverflowError Python int too large for C unsigned short\nOverflowError Python int too large for C unsigned short\nOverflowError Python int too large for C unsigned short\nOverflowError Python int too large for C unsigned short\n[]\nTypeError arguments 1-3 must be sequences\nNone\nTypeError argument must be an int, or have a fileno() method.\nTypeError argument must be an int, or have a fileno() method.\nTypeError arguments 1-3 must be sequences\nTypeError argument must be an int, or have a fileno() method.\nValueError filedescriptor out of range in select()\n",
    );
  });

  it("combines invalid directions with readable data and hangup", async () => {
    await check(
      `import select,os
p=select.poll()
print(type(p).__name__)
try: type(p)()
except TypeError as e: print(e)
for i in range(6):
    p.register(i)
print(p.poll(0))
r,w=os.pipe()
os.set_blocking(w,False)
q=select.poll()
q.register(r)
q.register(w)
def show(): print([(fd==r,mask) for fd,mask in q.poll(0)])
show()
print(os.write(w,b"x"*65536))
show()
print(len(os.read(r,1)))
show()
print(len(os.read(r,4095)))
show()
os.close(w)
show()
os.close(r)
`,
      "poll\ncannot create 'select.poll' instances\n[(0, 4096), (1, 4096), (2, 4096), (3, 4096), (4, 4096), (5, 16384)]\n[(True, 16384), (False, 16386)]\n65536\n[(True, 16385), (False, 16384)]\n1\n[(True, 16385), (False, 16386)]\n4095\n[(True, 16385), (False, 16386)]\n[(True, 24577), (False, 16384)]\n",
    );
  });

  it("transfers bytes between nonblocking pipe ends and detects EOF", async () => {
    await check(
      `import select,os
r,w=os.pipe()
print(type(r).__name__,type(w).__name__, r!=w)
p=select.poll()
p.register(r,select.POLLIN)
p.register(w,select.POLLOUT)
def show():
    print([(fd==r,mask) for fd,mask in p.poll(0)])
def report(f):
    try: print(f())
    except Exception as e: print(type(e).__name__,e)
for fd in (r,w):
    report(lambda:os.get_blocking(fd))
    report(lambda:os.set_blocking(fd,False))
    report(lambda:os.get_blocking(fd))
    report(lambda:os.isatty(fd))
show()
report(lambda:os.write(w,b"hello"))
show()
report(lambda:os.read(r,3))
report(lambda:os.read(r,5))
show()
os.close(w)
show()
report(lambda:os.read(r,5))
os.close(r)
show()
`,
      "int int True\nTrue\nNone\nFalse\nFalse\nTrue\nNone\nFalse\nFalse\n[(False, 2)]\n5\n[(True, 1), (False, 2)]\nb'hel'\nb'lo'\n[(False, 2)]\n[(True, 8193), (False, 16384)]\nb''\n[(True, 16384), (False, 16384)]\n",
    );
  });

  it("distinguishes empty, closed and disconnected pipes", async () => {
    await check(
      `import os,select,stat
r,w=os.pipe()
os.set_blocking(r,False)
os.set_blocking(w,False)
def report(f):
    try: print(f())
    except Exception as e: print(type(e).__name__,e)
for fd in (r,w):
    report(lambda:stat.S_ISFIFO(os.fstat(fd).st_mode))
    report(lambda:os.fstat(fd).st_mode)
    report(lambda:os.fstat(fd).st_size)
report(lambda:os.read(r,7))
report(lambda:os.write(r,b"!"))
report(lambda:os.read(w,7))
report(lambda:os.write(w,b""))
p=select.poll()
p.register(w,select.POLLOUT)
os.close(r)
report(lambda:[mask for fd,mask in p.poll(0)])
report(lambda:os.write(w,b"hi"))
os.close(w)
report(lambda:os.close(r))
report(lambda:os.isatty(r))
report(lambda:os.read(w,3))
`,
      "True\n4480\n0\nTrue\n4480\n0\nBlockingIOError [Errno 6] Resource temporarily unavailable\nOSError [Errno 8] Bad file descriptor\nOSError [Errno 8] Bad file descriptor\n0\n[8192]\nBrokenPipeError [Errno 64] Broken pipe\nOSError [Errno 8] Bad file descriptor\nFalse\nOSError [Errno 8] Bad file descriptor\n",
    );
  });

  it("shares state across dup and observes the last close after dup2", async () => {
    await check(
      `import os
r,w=os.pipe()
a,b=os.pipe()
copy=os.dup(r)
print(os.path.sameopenfile(r,w),os.path.sameopenfile(r,a))
os.set_blocking(copy, False)
print(os.get_blocking(r),os.get_blocking(w))
os.dup2(w,b)
os.close(w)
print(os.read(a,1))
print(os.write(b,b"abc"),os.read(copy,2),os.read(r,1))
print(os.write(b,b"x"*65536),len(os.read(copy,4095)))
os.set_blocking(b,False)
try: os.write(b,b"y"*4096)
except BlockingIOError as e: print(e.errno)
print(os.write(b,b"z"*8192))
os.close(b)
print(os.read(r,65536)==b"x"*(65536-4095)+b"z"*4095)
print(os.read(copy,5))
for fd in (r,a,copy): os.close(fd)
`,
      "True False\nFalse True\nb''\n3 b'ab' b'c'\n65536 4095\n6\n4095\nTrue\nb''\n",
    );
  });

  it("reserves two descriptor slots together or leaves both untouched", async () => {
    await check(
      `import os, stat, errno
def check_error(code, fn, *args):
    try:
        fn(*args)
    except OSError as exc:
        if exc.errno != code: raise
    else:
        raise AssertionError((code, fn))

r, w = os.pipe()
copies = []
while True:
    try: copies.append(os.dup(r))
    except OSError as exc:
        if exc.errno != errno.EMFILE: raise
        break
slot = copies.pop()
os.close(slot)
check_error(errno.EMFILE, os.pipe)
print(os.dup(w) == slot)
os.close(slot)
for fd in copies: os.close(fd)
os.close(r)
os.close(w)
a, b = os.pipe()
print((a, b) == (r, w))
os.close(a)
os.close(b)
`,
      "True\nTrue\n",
    );
  });

  it("refuses a real wait instead of returning a fabricated timeout", () => {
    expect(() => compile("import select\nselect.poll().poll(1)")).toThrow(/blocking poll/);
    expect(() => compile("import select\nselect.select([],[],[],1)")).toThrow(/blocking select/);
  });
});
