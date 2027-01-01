// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** File behavior compared with the embedded wasm32-wasi CPython 3.14.6 guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python temporary files on %s", (backend) => {
  const build = (text: string, name = "main.py") =>
    compileEvaluatedPython({ name, text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(build(text))).toMatchObject({ output, error: undefined });
  }
  it("shares offsets only across duplicates and preserves unlinked open files", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
d=os.open(".",os.O_RDONLY|os.O_DIRECTORY)
os.mkdir("sub",0o750,dir_fd=d)
a=os.open("sub/file",os.O_RDWR|os.O_CREAT|os.O_EXCL,0o666,dir_fd=d)
print(oct(os.stat("sub").st_mode),os.listdir(d))
b=os.dup(a)
c=os.open("sub/file", os.O_RDONLY)
os.write(a,b"abcdef")
os.lseek(b,1,os.SEEK_SET)
print(os.read(a,2),os.read(b,2),os.read(c,2))
os.unlink("sub/file",dir_fd=d)
os.rmdir("sub")
print(os.fstat(a).st_nlink,os.read(c,9),os.path.exists("sub/file"))
for fd in (a,b,c,d):os.close(fd)
`,
      "0o40750 ['sub']\nb'bc' b'de' b'ab'\n0 b'cdef' False\n",
    );
  });
  it("synchronizes buffered reads, writes, appends and raw readinto", async () => {
    await check(
      String.raw`import os, io
with open("/tmp/n","w+b") as f:
    f.write(b"hello")
    f.seek(1)
    print(f.read(2),f.tell())
    f.write(b"xy")
    f.seek(0)
    print(f.read(),f.truncate(4))
with open("/tmp/n","ab") as f:
    f.seek(0)
    f.write(b"!")
with open("/tmp/n","rb",buffering=0) as f:
    buf=bytearray(9)
    print(f.readinto(buf),buf)
`,
      "b'el' 3\nb'helxy' 4\n5 bytearray(b'helx!\\x00\\x00\\x00\\x00')\n",
    );
  });
  it("translates newlines across UTF-8 streams and bytes paths", async () => {
    await check(
      String.raw`import os
os.chdir(b"/tmp")
with open("a","w",encoding="utf-8",newline="\r\n") as f:
    print(f.write("Ä🐠\nz"))
with open(b"a","rb") as f: print(f.read())
with open("a","r",encoding="utf-8") as f: print(repr(f.read()))
`,
      "4\nb'\\xc3\\x84\\xf0\\x9f\\x90\\xa0\\r\\nz'\n'Ä🐠\\nz'\n",
    );
  });
  it("reports WASI errors without changing cwd on failure", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
with open("one","xb") as f: f.write(b"ok")
for path,mode in [("one","xb"),("missing","rb"),(".","rb"),("missing/file","wb"),("one","rw")]:
    try: open(path,mode)
    except OSError as e: print(type(e).__name__,e.errno)
    except ValueError as e: print("value")
print(os.getcwd())
try: os.chdir("one")
except OSError as e: print(type(e).__name__, e.errno)
print(os.getcwd())
`,
      "FileExistsError 20\nFileNotFoundError 44\nIsADirectoryError 31\nFileNotFoundError 44\nvalue\n/tmp\nNotADirectoryError 54\n/tmp\n",
    );
  });
  it("reads supplied text and bytes with the same stream classes", async () => {
    await check(
      String.raw`import io
with open(__file__) as f:print(f.mode,f.read(9),f.writable())
with io.open(__file__,"rb") as f:
    print(f.mode,f.read(9),f.writable())
    try: f.write(b"a")
    except io.UnsupportedOperation: print("read-only")
`,
      "r import io False\nrb b'import io' False\nread-only\n",
    );
  });
  it("zero fills holes and extensions", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
with open("sparse","w+b") as f:
    f.seek(3)
    f.write(b"ab")
    f.truncate(7)
    f.seek(0)
    print(f.read())
os.remove("sparse")
print(os.path.exists("sparse"))
`,
      "b'\\x00\\x00\\x00ab\\x00\\x00'\nFalse\n",
    );
  });
  it("checks owner permissions on access and reopen", async () => {
    await check(
      String.raw`import os
os.chdir("/tmp")
fd=os.open("file",os.O_WRONLY|os.O_CREAT,0)
os.close(fd)
print(os.stat("file").st_mode)
for item in ("file",".","missing"):
    print([os.access(item,i) for i in range(8)])
for flag in (os.O_RDONLY,os.O_WRONLY):
    try: os.close(os.open("file",flag))
    except OSError as e: print(e.errno)
    else: print("ok")
`,
      "32768\n[True, False, False, False, False, False, False, False]\n[True, True, True, True, True, True, True, True]\n[False, False, False, False, False, False, False, False]\n2\n2\n",
    );
  });
  it("isolates compilations and protects normalized source paths", async () => {
    await check(
      `import os
os.chdir("/tmp")
with open("a", "wb") as f: f.write(b"data")
try: os.open("../main.py", os.O_WRONLY)
except OSError as e: print(e.errno)
`,
      "69\n",
    );
    await check('import os\nprint(os.getcwd(), os.listdir("/tmp"))\n', "/ []\n");
    expect(() => build('open("/tmp/../main.py", "wb")')).toThrow(/read-only/);
    expect(() => build('open(__file__, "wb")', "tmp/fixture.py")).toThrow(/read-only/);
    expect(() => build('open("/not-supplied")')).toThrow(/supplied source/);
  });
});
