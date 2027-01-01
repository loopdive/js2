// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Output measured on the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython stat results on %s", (backend) => {
  const build = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(build(text))).toMatchObject({ output, error: undefined });
  }
  it("keeps tuple indices distinct from named timestamps", async () => {
    await check(
      String.raw`import os
for t in (range(9), range(10), range(13), range(20)):
    try: r = os.stat_result(t)
    except TypeError as e: print(e); continue
    print(type(r),r,isinstance(r,tuple),tuple(r))
    print(r.st_atime,r.st_mtime,r.st_ctime,r.st_blksize,r.st_atime_ns)
    print(r.n_fields, r.n_sequence_fields, r.n_unnamed_fields)
r=os.stat_result(tuple(range(10)), {"st_mtime":4.5})
print(r.st_mtime,r[8])
`,
      String.raw`os.stat_result() takes an at least 10-sequence (9-sequence given)
<class 'os.stat_result'> os.stat_result(st_mode=0, st_ino=1, st_dev=2, st_nlink=3, st_uid=4, st_gid=5, st_size=6, st_atime=7, st_mtime=8, st_ctime=9) True (0, 1, 2, 3, 4, 5, 6, 7, 8, 9)
7 8 9 None None
19 10 3
<class 'os.stat_result'> os.stat_result(st_mode=0, st_ino=1, st_dev=2, st_nlink=3, st_uid=4, st_gid=5, st_size=6, st_atime=7, st_mtime=8, st_ctime=9) True (0, 1, 2, 3, 4, 5, 6, 7, 8, 9)
10 11 12 None None
19 10 3
os.stat_result() takes an at most 19-sequence (20-sequence given)
4.5 8
`,
    );
  });
  it("restores optional fields and rejects duplicate names", async () => {
    await check(
      String.raw`import os
for args in ((1,), (range(10),None), (range(11),{"st_atime":9}), (range(10),{"st_ino":1})):
    try: os.stat_result(*args)
    except TypeError as e: print(e)
for r in (os.stat_result(range(19)),os.stat_result(sequence=range(10),dict={"st_atime":None,"st_mtime_ns":5800,"st_rdev":21})):
    print(r,r.st_atime,r.st_mtime,r.st_ctime)
    print(r.st_atime_ns,r.st_mtime_ns,r.st_ctime_ns,r.st_blksize,r.st_blocks,r.st_rdev)
    print(r.st_mode,r.st_ino,r.st_dev,r.st_nlink,r.st_uid,r.st_gid,r.st_size)
    try: r.st_mode=123
    except AttributeError as e: print(str(e))
    print(r==tuple(range(10)),r[7:],len(r))
`,
      String.raw`constructor requires a sequence
os.stat_result() takes a dict as second arg, if any
os.stat_result() got duplicate or unexpected field name(s)
os.stat_result() got duplicate or unexpected field name(s)
os.stat_result(st_mode=0, st_ino=1, st_dev=2, st_nlink=3, st_uid=4, st_gid=5, st_size=6, st_atime=7, st_mtime=8, st_ctime=9) 10 11 12
13 14 15 16 17 18
0 1 2 3 4 5 6
readonly attribute
True (7, 8, 9) 10
os.stat_result(st_mode=0, st_ino=1, st_dev=2, st_nlink=3, st_uid=4, st_gid=5, st_size=6, st_atime=7, st_mtime=8, st_ctime=9) 7 8 9
None 5800 None None None 21
0 1 2 3 4 5 6
readonly attribute
True (7, 8, 9) 10
`,
    );
  });
  it("exposes immutable stat snapshots for files, directories and pipes", async () => {
    await check(
      String.raw`import os, posix, stat
print(os.stat_result is posix.stat_result)
os.chdir("/tmp")
fd=os.open("data",os.O_CREAT|os.O_RDWR,0o600)
before=os.stat("data")
os.write(fd,b"test")
os.link("data","hard")
after=os.fstat(fd)
print(before.st_size,before.st_nlink,after.st_size,after.st_nlink)
print(after==os.stat("hard"),os.path.samefile("data","hard"))
os.unlink("hard")
print(after.st_nlink,os.stat("data").st_nlink)
r,w=os.pipe()
for s in (after,os.stat("."),os.fstat(r)):
    print(len(s), isinstance(s,tuple),type(s) is posix.stat_result,s.st_mode==s[0],s.st_dev==s[2],s.st_ino==s[1],s.st_size==s[6])
    print(s[8]==int(s.st_mtime),s.st_mtime_ns//1000000000==s[8],s.st_ctime_ns//1000000000==s[9])
for f in (fd,r,w): os.close(f)
`,
      String.raw`True
0 1 4 2
True True
2 1
10 True True True True True True
True True True
10 True True True True True True
True True True
10 True True True True True True
True True True
`,
    );
  });
  it("validates filesystem encoding again after links and parent components", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
os.mkdir("private")
os.symlink("/","root")
os.symlink("/tmp","tmp")
for path in (b"private/../not-here/\xff", b"private/../../not-here/\xff", b"root/missing/\xff",b"tmp/missing/\xff"):
    try: os.lstat(path)
    except OSError as e: print(type(e).__name__,e.errno)
for path in ("/" + "é"*2047,"/" + "é"*2048):
    try: os.stat(path)
    except OSError as e: print(type(e).__name__,e.errno)
`,
      String.raw`FileNotFoundError 44
OSError 25
OSError 25
FileNotFoundError 44
FileNotFoundError 44
OSError 37
`,
    );
  });
  it("preserves encoding errors, filenames and NUL precedence", async () => {
    await check(
      String.raw`import os
for path in ('/\udfff', '/\udc7f','/\udc80', b'/\xff', '/\U00010400', '/\x00', '/\udfff\x00',b'/\xff\x00'):
    try: os.stat(path)
    except UnicodeEncodeError as e: print(type(e).__name__,e.start,e.end,e.reason)
    except OSError as e: print(type(e).__name__,e.errno,repr(e.filename))
    except ValueError as e: print(type(e).__name__,str(e))
`,
      String.raw`UnicodeEncodeError 1 2 surrogates not allowed
UnicodeEncodeError 1 2 surrogates not allowed
OSError 25 '/\udc80'
OSError 25 b'/\xff'
FileNotFoundError 44 '/𐐀'
ValueError stat: embedded null character in path
UnicodeEncodeError 1 2 surrogates not allowed
ValueError stat: embedded null character in path
`,
    );
  });
  it("keeps the WASI layout and reduction protocol", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
fd=os.open("data",os.O_CREAT|os.O_RDWR,0o600)
r,w=os.pipe()
for s in (os.stat("/tmp"),os.fstat(fd),os.fstat(r)):
    print(s.st_uid,s.st_gid,s.st_blksize,s.st_blocks,s.st_rdev,s.st_nlink)
for f in (fd,r,w): os.close(f)
s=os.stat_result(range(10))
print(hasattr(s,"st_birthtime"),hasattr(s,"__dict__"))
try: del s.st_size
except AttributeError as e: print(e)
try: s.foo=42
except AttributeError as e: print(e)
cls,args=s.__reduce__()
print(cls(*args)==s)
try:
    class Sub(os.stat_result): pass
except TypeError as e: print(e)
`,
      String.raw`0 1000 0 0 0 1
0 1000 0 0 0 1
0 1000 0 0 0 1
False False
readonly attribute
'os.stat_result' object has no attribute 'foo' and no __dict__ for setting new attributes
True
type 'os.stat_result' is not an acceptable base type
`,
    );
  });
});
