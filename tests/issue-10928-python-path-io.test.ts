// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Output measured on the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python staged filesystem on %s", (backend) => {
  const build = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(build(text))).toMatchObject({ output, error: undefined });
  }
  it("resolves dangling and cyclic links with descriptor-relative opens", async () => {
    await check(
      String.raw`import os,stat
os.chdir("/tmp")
def test(f,*args,**kw):
    try: print(f(*args,**kw))
    except OSError as e: print(type(e).__name__,e.errno)
    except ValueError as e: print(type(e).__name__,str(e))
os.mkdir("work")
fd=os.open("work",os.O_RDONLY)
os.symlink("café", "pointer",dir_fd=fd)
p="work/pointer"
print(os.readlink(p),os.readlink(os.fsencode(p)),os.path.lexists(p),os.path.exists(p))
l=os.lstat(p)
print(oct(l.st_mode),l.st_size,l.st_nlink)
test(os.open,p,os.O_CREAT|os.O_EXCL|os.O_WRONLY)
test(os.open,p,os.O_NOFOLLOW|os.O_RDONLY)
os.close(os.open("pointer",os.O_WRONLY|os.O_CREAT,0o600,dir_fd=fd))
os.close(fd)
print(os.path.samefile(p,"work/café"))
os.link(p,"alias")
print(os.path.islink("alias"),os.lstat(p).st_nlink,os.stat("work/café").st_nlink)
os.symlink("work","sym")
os.symlink("loop","loop")
for path in ("loop","sym/café","sym/café/","work/pointer","work/missing/../café","sym/.."):
    test(os.path.getsize,path)
test(os.readlink,"sym/café")
test(os.rmdir,"sym")
test(os.unlink,"sym/")
test(os.symlink,"","empty")
test(os.link,"work","link")
test(os.link,"work/café","work/pointer")
`,
      String.raw`café b'caf\xc3\xa9' True False
0o120777 5 1
FileExistsError 20
OSError 32
True
True 2 1
OSError 32
0
NotADirectoryError 54
0
FileNotFoundError 44
0
OSError 28
NotADirectoryError 54
NotADirectoryError 54
FileNotFoundError 44
PermissionError 63
FileExistsError 20
`,
    );
  });
  it("honors WASI link options and directory entry types", async () => {
    await check(
      String.raw`import os
print(os.link in os.supports_follow_symlinks,os.symlink in os.supports_dir_fd,os.link in os.supports_dir_fd)
os.chdir("/tmp")
os.symlink("f","l")
with open("f","wb") as file: file.write(b"A")
for i in [True,False]:
    try: os.link("l","h",follow_symlinks=i)
    except NotImplementedError as e:
        print(i,e)
        continue
    print(os.path.islink("h"),os.lstat("h").st_nlink,os.stat("h").st_nlink)
    os.unlink("h")
for a in sorted(os.scandir("."),key=lambda a:a.name):
    print(a.name, a.is_file(),a.is_file(follow_symlinks=False),a.is_symlink())
`,
      String.raw`False True False
True link: follow_symlinks unavailable on this platform
False link: follow_symlinks unavailable on this platform
f True True False
l True False True
`,
    );
  });
  it("handles trailing separators, invalid parents and mixed path types", async () => {
    await check(
      String.raw`import os,stat
os.chdir("/tmp")
def test(f,*args,**kw):
    try:
        v=f(*args,**kw)
        print("ok" if not isinstance(v,(bool,str)) else v)
    except OSError as e: print(type(e).__name__,e.errno)
    except (ValueError,TypeError,NotImplementedError) as e: print(type(e).__name__,str(e))
os.mkdir("work")
os.symlink("work","sym")
os.symlink("no","broken")
for f in (os.unlink,os.rmdir,os.readlink,os.lstat):
    test(f,"sym/")
test(os.symlink,"a","sym")
test(os.symlink,"a","new/")
test(os.stat,"/tmp/missing/..")
test(os.path.isdir,".")
test(os.stat,".")
test(os.link,"broken","h")
test(os.link,"broken","g",src_dir_fd=os.open(".",os.O_RDONLY))
test(os.symlink,b"a","string")
test(os.symlink,"a",b"data")
test(os.symlink,"../a","/no")
test(os.path.isdir,"/tmp/..")
for p in ("/tmp","/","/tmp/work"):
    st=os.stat(p)
    print(p,st.st_size,st.st_mode,st.st_dev)
`,
      String.raw`NotADirectoryError 54
NotADirectoryError 54
OSError 28
ok
FileExistsError 20
FileNotFoundError 44
FileNotFoundError 44
True
ok
ok
NotImplementedError link: src_dir_fd and dst_dir_fd unavailable on this platform
ok
ok
OSError 69
True
/tmp 0 16895 1
/ 0 16749 1
/tmp/work 0 16877 1
`,
    );
  });
  it("shares a named stream across links and duplicate descriptors", async () => {
    await check(
      String.raw`import os,stat
os.chdir("/tmp")
def check(call,*args):
    try: print(call(*args))
    except OSError as e: print(type(e).__name__,e.errno)
read=os.O_RDONLY|os.O_NONBLOCK
write=os.O_WRONLY|os.O_NONBLOCK
os.umask(0o027)
d=os.open(".",os.O_RDONLY)
os.mkfifo("p",0o777,dir_fd=d)
print(oct(os.stat("p").st_mode),os.mkfifo in os.supports_dir_fd)
os.symlink("p","sym")
os.link("p","hard")
check(os.open,"p",write)
check(os.open,"sym",os.O_RDONLY)
a=os.open("sym",read)
b=os.open("hard",read)
print(os.read(a,4))
w=os.open("p",write)
c=os.dup(w)
os.close(w)
os.close(b)
os.fchmod(c,0o600)
print(os.path.samestat(os.stat("p"),os.fstat(a)),oct(os.stat("p").st_mode))
check(os.lseek,a,0,0)
check(os.read,a,2)
os.unlink("p")
os.unlink("hard")
os.mkfifo("p")
check(os.open,"p",write)
print(os.write(c,b"abc"),os.read(a,4),os.fstat(c).st_nlink)
os.close(a)
check(os.write,c,b"d")
os.close(c)
pair=os.open("p",os.O_RDWR)
os.write(pair,b"drop")
os.close(pair)
r=os.open("p",read)
print(os.read(r,7))
os.close(r)
os.close(d)
`,
      String.raw`0o10750 True
OSError 60
OSError 16
b''
True 0o10600
OSError 70
BlockingIOError 6
OSError 60
3 b'abc' 0
BrokenPipeError 64
b''
`,
    );
  });
  it("resolves symbolic links before parent components and checks traversal rights", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
os.makedirs("d/child/")
os.makedirs("d/child",exist_ok=True)
with open("d/name","wb") as f: f.write(b"inside")
with open("name","wb") as f: f.write(b"outside")
os.symlink("d/child","relative")
os.symlink("/tmp/relative","absolute")
with open("absolute/../name","rb") as f: print(f.read())
d=os.open("d",os.O_RDONLY)
with os.scandir(d) as entries:
    for e in sorted(entries,key=lambda e:e.name):
        print(e.name, e.path, e.is_dir(), e.is_file(), e.inode()==e.stat().st_ino)
os.close(d)
os.chmod("d",0o400)
try: os.stat("absolute")
except OSError as e: print(type(e).__name__,e.errno)
os.chmod("d",0o755)
os.unlink("d/name")
os.removedirs("d/child")
print(os.path.islink("absolute"),os.path.exists("absolute"),os.path.exists("d"))
`,
      String.raw`b'inside'
child child True False True
name name False True True
PermissionError 2
True False False
`,
    );
  });
  it("keeps byte and text environment mappings synchronized", async () => {
    await check(
      String.raw`import os
name="JS2_VAR_FOR_TEST"
os.environ[name]="ä"
print(os.getenvb(name.encode()),os.path.expandvars(b"$JS2_VAR_FOR_TEST"))
os.environb[name.encode()]=b"123"
print(os.getenv(name),os.path.expandvars("$" "{JS2_VAR_FOR_TEST}"))
del os.environ[name]
print(os.getenvb(name.encode()),os.path.expandvars("$JS2_VAR_FOR_TEST"))
`,
      String.raw`b'\xc3\xa4' b'\xc3\xa4'
123 123
None $JS2_VAR_FOR_TEST
`,
    );
  });
  it("emits CPython deprecation warnings for legacy path APIs", async () => {
    await check(
      String.raw`import warnings
with warnings.catch_warnings(record=True) as seen:
    warnings.simplefilter("always")
    warnings._deprecated("glob.fn",remove=(3,15))
    print(len(seen),seen[0].category.__name__,str(seen[0].message))
try: warnings._deprecated("gone",remove=(3,12))
except RuntimeError as e: print(e)
`,
      String.raw`1 DeprecationWarning 'glob.fn' is deprecated and slated for removal in Python 3.15
'gone' was slated for removal after Python 3.12 alpha
`,
    );
  });
  it("protects directory entries when a link ends with a slash or dot", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
def error(fn,*args):
    try: fn(*args)
    except OSError as e: print(type(e).__name__,e.errno)
    else: print("ok")
os.mkdir("d")
os.symlink("d","s")
error(os.rmdir,"s/.")
print(os.path.isdir("d"))
error(os.unlink,"s/.")
error(os.mkdir,"s/")
error(os.mkdir,"d/.")
error(os.rmdir,"d/..")
error(os.rmdir,"s/")
error(os.symlink,"a"*4096,"toolong")
error(os.symlink,b"\xc0\x80","invalid")
error(os.open,"s",os.O_RDONLY|os.O_NOFOLLOW)
os.symlink("missing","dangling")
error(os.open,"dangling",os.O_RDONLY|os.O_NOFOLLOW)
error(os.symlink,"no","s/")
error(os.symlink,"no","s/.")
`,
      String.raw`OSError 28
True
IsADirectoryError 31
NotADirectoryError 54
FileExistsError 20
OSError 28
NotADirectoryError 54
OSError 37
OSError 25
OSError 32
OSError 32
NotADirectoryError 54
FileExistsError 20
`,
    );
  });
  it("keeps open files live across descriptor-relative unlink", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
os.mkdir("child")
fd=os.open("child",os.O_RDONLY)
os.symlink("target","l",dir_fd=fd)
f=os.open("l",os.O_CREAT|os.O_RDWR,dir_fd=fd)
os.write(f,b"abc")
print(os.path.samefile("child/l","child/target"), os.stat("l",dir_fd=fd).st_size)
os.chmod("l",0o400,dir_fd=fd)
print(oct(os.stat("l",dir_fd=fd).st_mode))
os.unlink("l",dir_fd=fd)
os.unlink("target",dir_fd=fd)
print(os.fstat(f).st_nlink,os.fstat(f).st_size)
os.close(f)
os.close(fd)
os.rmdir("child")
`,
      String.raw`True 3
0o100400
0 3
`,
    );
  });
  it("isolates process environment updates until reload", async () => {
    await check(
      String.raw`import os
name="JS2_VAR_FOR_TEST"
print(os.getenv(name),os.supports_bytes_environ)
os.putenv(name,"x")
print(os.getenv(name))
os.reload_environ()
print(os.getenv(name))
os.unsetenv(name)
os.reload_environ()
print(os.getenv(name))
for key,value in (("x=y","1"),("a","x\0y")):
    try: os.environ[key]=value
    except Exception as e: print(type(e).__name__,e)
`,
      String.raw`None True
None
x
None
ValueError illegal environment variable name
ValueError embedded null byte
`,
    );
  });
  it("implements the MutableMapping mixins used by environment guards", async () => {
    await check(
      String.raw`from collections.abc import MutableMapping
class M(MutableMapping):
    def __init__(self): self.data={}
    def __getitem__(self,k): return self.data[k]
    def __setitem__(self,k,v): self.data[k]=v
    def __delitem__(self,k): del self.data[k]
    def __iter__(self): return iter(self.data)
    def __len__(self): return len(self.data)
m=M()
m.update(a=1,b=2)
print(m.get("a"),"z" in m,m.setdefault("a",9),m.setdefault("c",3))
print(m.popitem())
m.clear()
print(len(m),m.get("c"))
try: m.popitem()
except KeyError: print("empty")
`,
      String.raw`1 False 1 3
('a', 1)
0 None
empty
`,
    );
  });
  it("preserves byte paths in writable directories", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
with open(b"/tmp/\xff","wb") as file: file.write(b"raw")
os.symlink("/tmp","private")
with open(b"private/\xff","rb") as file: print(file.read())
print(b"\xff" in os.listdir(b"private"))
`,
      String.raw`b'raw'
True
`,
    );
  });
  it("counts independent pipe opens until the last writer closes", async () => {
    await check(
      String.raw`import os
p="/tmp/channel"
os.mkfifo(p)
a=os.open(p,os.O_RDONLY|os.O_NONBLOCK)
b=os.open(p,os.O_RDONLY|os.O_NONBLOCK)
w=os.open(p,os.O_WRONLY|os.O_NONBLOCK)
v=os.open(p,os.O_WRONLY|os.O_NONBLOCK)
os.close(a)
os.close(v)
print(os.write(w,b"ok"),os.read(b,2))
try: os.read(b,2)
except OSError as e: print(type(e).__name__,e.errno)
os.close(w)
print(os.read(b,2))
os.close(b)
`,
      String.raw`2 b'ok'
BlockingIOError 6
b''
`,
    );
  });
  it("bounds link expansion including intermediate directories", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
os.mkdir("tree")
with open("tree/data","wb") as f: f.write(b"contents")
os.symlink("tree","dir")
os.symlink("dir/data","file")
for i in range(1,42):
    os.symlink("file" if i==1 else str(i-1), str(i))
for i in ("37","38","39","40"):
    try: print(os.stat(i).st_size)
    except OSError as e: print(type(e).__name__,e.errno)
os.unlink("dir/data")
print(os.path.exists("tree/data"),os.path.lexists("file"))
`,
      String.raw`8
8
OSError 32
OSError 32
False True
`,
    );
  });
  it("protects supplied source files through absolute and relative symlinks", async () => {
    const setup = 'import os\nos.symlink("/main.py","/tmp/absolute")\nos.symlink("absolute","/tmp/alias")\n';
    await check(
      setup +
        `print(os.path.samefile("main.py","/tmp/alias"))
f=os.open("/tmp/alias",os.O_RDONLY)
print(os.read(f,6),os.path.samestat(os.stat("main.py"),os.fstat(f)))
try: os.fchmod(f,0o777)
except OSError as e: print(e.errno)
os.close(f)
os.unlink("/tmp/alias")
print(os.path.isfile("main.py"))
`,
      "True\nb'import' True\n69\nTrue\n",
    );
    expect(() => build(setup + 'open("/tmp/alias","w")')).toThrow(/read-only/);
  });
});
