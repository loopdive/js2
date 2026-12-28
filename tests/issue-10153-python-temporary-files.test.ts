// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10153) A program in CPython's interpreter writes temporary files, which live in its memory. */
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

const START = `import os, pathlib, shutil, sys, tempfile, time
p = pathlib.Path(tempfile.mkdtemp())
def attempt(call, *args):
    try: print(call(*args))
    except OSError as error: print(type(error).__name__)
`;

// What each program prints is what it prints in regular Python.
describe("#10153 temporary files", { timeout: 60_000 }, () => {
  it("#10401 makes bytecode built from packaged sources readable without making the source writable", async () => {
    const program = `${START}
import errno, importlib.resources, importlib.util, py_compile, stat
source = pathlib.Path(importlib.resources.__file__)
alias = p / "alias"
alias.symlink_to(source)
for path in [source, source.parent, alias, pathlib.Path("/dev/null")]:
    fd = os.open(path, os.O_RDONLY)
    modes = [stat.S_IMODE(path.stat().st_mode), stat.S_IMODE(os.fstat(fd).st_mode)]
    os.close(fd)
    print(*(oct(mode) for mode in modes), os.access(path, os.R_OK), os.access(path, os.W_OK))
print(oct(stat.S_IMODE(alias.lstat().st_mode)))
for fn, args in [(os.chmod, (source, 0o600)), (os.open, (alias, os.O_WRONLY))]:
    try: fn(*args)
    except OSError as exc: print(exc.errno == errno.EROFS)
target = p / "module.pyc"
py_compile.compile(pathlib.Path(__file__), target, doraise=True)
print(oct(stat.S_IMODE(target.stat().st_mode)))
code = importlib.util.spec_from_file_location("check", target).loader.get_code("check")
print(code.co_filename == __file__)`;
    expect(await linesOf(program)).toEqual([
      "0o444 0o444 True False",
      "0o555 0o555 True False",
      "0o444 0o444 True False",
      "0o666 0o666 True True",
      "0o777",
      "True",
      "True",
      "0o644",
      "True",
    ]);
  });

  it("#10357 shares a file across links, renames and unlinked open handles", async () => {
    const program = `${START}
a, b, c = p / "a", p / "b", p / "c"
a.write_bytes(b"abc")
original = a.stat().st_ino
os.link(a, b)
os.link(b, c)
print(a.samefile(c), b.stat().st_nlink)
print(all(entry.inode() == original for entry in os.scandir(p)))
os.rename(a, b)
print(a.exists(), b.exists(), c.stat().st_nlink)
with b.open("ab") as out:
    out.write(b"-" * 32768)
print(a.stat().st_size, len(c.read_bytes()))
c.write_bytes(b"xyz")
os.utime(c, (1234567890, 1234567890))
print(a.read_bytes(), b.stat().st_mtime == 1234567890)
with a.open("r+b", buffering=0) as first, b.open("rb", buffering=0) as second:
    a.unlink()
    print(os.fstat(first.fileno()).st_nlink)
    b.rename(p / "moved")
    print((p / "moved").stat().st_ino == original)
    a.write_bytes(b"new")
    os.replace(a, c)
    print(c.read_bytes(), c.stat().st_ino != original, os.fstat(first.fileno()).st_nlink)
    (p / "moved").unlink()
    print(os.fstat(first.fileno()).st_nlink, os.fstat(second.fileno()).st_nlink)
    first.write(b"!")
    print(second.read(), c.read_bytes())
print(c.stat().st_nlink)
c.unlink()
p.rmdir()`;
    expect(await linesOf(program)).toEqual([
      "True 3",
      "True",
      "True True 3",
      "32771 32771",
      "b'xyz' True",
      "2",
      "True",
      "b'new' True 1",
      "0 0",
      "b'!yz' b'new'",
      "1",
    ]);
  });

  it("#10357 protects the source and destination and keeps the link count on failures", async () => {
    const program = `${START}
import errno
file = p / "data"
file.write_bytes(b"ok")
folder = p / "folder"
folder.mkdir()
target = p / "alias"
for old, new, code in [
    (file, file, errno.EEXIST),
    (file, folder, errno.EEXIST),
    (folder, target, errno.EPERM),
    (target, file, errno.ENOENT),
    (file, target / "file", errno.ENOENT),
    (file, file / "file", errno.ENOTDIR),
    (file, str(target) + "/", errno.ENOENT),
    (str(file) + "/", target, errno.ENOTDIR),
    (__file__, target, errno.EROFS),
    (file, "/program/alias", errno.EROFS),
    ("/program/missing", target, errno.ENOENT),
]:
    try:
        os.link(old, new)
        raise AssertionError((old, new))
    except OSError as error:
        assert error.errno == code, (old, new, error)
print(file.stat().st_nlink, file.read_bytes(), target.exists())`;
    expect(await linesOf(program)).toEqual(["1 b'ok' False"]);
  });

  it("#10357 shares timestamps across links and keeps flags on each open file description", async () => {
    const program = `${START}
import stat
a, b = p / "f", p / "g"
a.write_bytes(b"one")
os.link(a, b)
def check_times(path):
    s = path.stat()
    print(s.st_atime_ns, s.st_mtime_ns)
times = (1002003000, 4005006000)
os.utime(a, ns=times)
check_times(b)
os.utime(p, ns=times)
check_times(p)
with b.open("ab", buffering=0) as writer, a.open("rb") as reader:
    fd = writer.fileno()
    os.utime(fd, ns=times[::-1])
    check_times(a)
    os.set_blocking(fd, False)
    print(os.get_blocking(fd), os.get_blocking(reader.fileno()))
    writer.seek(0)
    writer.write(b"two")
    print(reader.read())
with open(os.devnull, "wb") as sink:
    print(stat.S_ISCHR(os.stat(os.devnull).st_mode), stat.S_ISCHR(os.fstat(sink.fileno()).st_mode))
    sink.write(b"data")
attempt(open, p, "xb")
attempt(shutil.copyfile, a, str(p / "absent") + "/")
print((p / "absent").exists())`;
    expect(await linesOf(program)).toEqual([
      "1002003000 4005006000",
      "1002003000 4005006000",
      "4005006000 1002003000",
      "False True",
      "b'onetwo'",
      "True True",
      "FileExistsError",
      "FileNotFoundError",
      "False",
    ]);
  });

  it("#10330 distinguishes absent bytecode from read-only packaged files", async () => {
    const program = `${START}
import errno, importlib.util
for directory in sys.path:
    source = os.path.join(directory, "not_loaded.py")
    for path in (source + "c", importlib.util.cache_from_source(source)):
        pathlib.Path(path).unlink(missing_ok=True)
print("clean")
missing = "/program/absent"
attempt(os.remove, missing)
attempt(os.rmdir, missing)
attempt(os.rename, missing, p / "moved")
attempt(os.utime, missing)
for call, args in [(os.remove, (__file__,)), (os.rmdir, ("/program",)),
                   (os.rename, (__file__, p / "main.py")), (os.utime, (__file__,))]:
    try: call(*args)
    except OSError as error: print(error.errno == errno.EROFS)
print(os.path.isfile(__file__))
f = p / "temp"
f.touch()
f.unlink()
attempt(os.remove, f)
`;
    expect(await linesOf(program)).toEqual([
      "clean",
      ...Array(4).fill("FileNotFoundError"),
      ...Array(5).fill("True"),
      "FileNotFoundError",
    ]);
  });

  it("#10330 timestamps bytecode written by the program so it can be archived", async () => {
    const program = `${START}
import py_compile, zipfile
script = p / "__main__.py"
script.write_text("answer = 42\\n")
compiled = pathlib.Path(py_compile.compile(str(script), doraise=True))
print(abs(compiled.stat().st_mtime - time.time()) < 60)
with zipfile.ZipFile(p / "app.zip", "w") as archive:
    archive.write(compiled, "__main__.pyc")
    archive.write("/program", "source")
    archive.write(__file__, "source/main.py")
with zipfile.ZipFile(p / "app.zip") as archive:
    print(archive.read("__main__.pyc") == compiled.read_bytes())
    print(archive.getinfo("source/").date_time == archive.getinfo("source/main.py").date_time)
print(compiled.parent == p / "__pycache__")
shutil.rmtree(p)
print(compiled.exists())
`;
    expect(await linesOf(program)).toEqual(["True", "True", "True", "True", "False"]);
  });

  it("#10330 refuses to create entries under a regular file during extraction", async () => {
    const program = `${START}
import zipfile
target = p / "entry"
target.write_text("original")
with zipfile.ZipFile(p / "app.zip", "w") as archive:
    archive.writestr("entry/child", "new")
with zipfile.ZipFile(p / "app.zip") as archive:
    attempt(archive.extractall, p)
attempt(os.mkdir, target / "child")
attempt(os.rename, p / "app.zip", target / "child")
print(target.read_text(), (p / "app.zip").is_file())
`;
    expect(await linesOf(program)).toEqual([...Array(3).fill("NotADirectoryError"), "original True"]);
  });

  it("writes, appends, overwrites and cuts", async () => {
    const program = `${START}
f = p / "a.txt"
f.write_text("ünö\\ntwo\\n")
with open(f, "a") as file: file.write("three\\n")
with open(f, "r+b") as file:
    file.seek(6); file.write(b"TWO"); file.seek(20); file.write(b"end"); file.seek(0); print(file.read())
    file.truncate(5); print(file.tell(), os.fstat(file.fileno()).st_size)
print(f.read_text(), abs(f.stat().st_mtime - time.time()) < 60)
with open(p / "gone", "w+") as file:
    file.write("still there"); os.remove(p / "gone"); file.seek(0); print(file.read(), (p / "gone").exists())
`;
    expect(await linesOf(program)).toEqual([
      "b'\\xc3\\xbcn\\xc3\\xb6\\nTWO\\nthree\\n\\x00\\x00\\x00\\x00end'",
      "23 5",
      "ünö True",
      "still there False",
    ]);
  });

  it("makes, lists, renames and removes folders", async () => {
    const program = `${START}
(p / "deep/er").mkdir(parents=True); (p / "deep-er").mkdir(); (p / "deep.txt").write_text("beside")
for i in range(300): (p / "deep/er" / f"{i:03}").write_text(str(i))
for entry in os.scandir(p / "deep/er"):
    if entry.name > "002": os.remove(entry)
os.rename(p / "deep", p / "moved")
print(sorted(f.relative_to(p).as_posix() for f in p.rglob("*")))
shutil.make_archive(str(p / "z"), "zip", p / "moved"); shutil.unpack_archive(p / "z.zip", p / "out")
print((p / "out/er/002").read_text())
shutil.rmtree(p); print(p.exists())
`;
    expect(await linesOf(program)).toEqual([
      "['deep-er', 'deep.txt', 'moved', 'moved/er', 'moved/er/000', 'moved/er/001', 'moved/er/002']",
      "2",
      "False",
    ]);
  });

  it("refuses what a file system refuses, and to write elsewhere", async () => {
    const program = `${START}
(p / "folder/in").mkdir(parents=True); (p / "file").write_text("")
attempt(open, p / "none"); attempt(open, p / "file", "x"); attempt(open, p / "no/file", "w"); attempt(open, p)
attempt(os.rmdir, p / "folder"); attempt(os.mkdir, p / "folder"); attempt(os.listdir, p / "file")
attempt(os.rename, p / "folder", p / "file"); attempt(os.rename, p / "folder", p / "folder/in/side")
for path in ("/elsewhere", "/program/main.py", "/program/new", "/tmpfile"): attempt(open, path, "w")
`;
    expect(await linesOf(program)).toEqual([
      ...["FileNotFoundError", "FileExistsError", "FileNotFoundError", "IsADirectoryError"],
      ...["OSError", "FileExistsError", "NotADirectoryError", "NotADirectoryError", "OSError"],
      ...["OSError", "OSError", "OSError", "OSError"],
    ]);
  });

  it("gives an open file a second number", async () => {
    const program = `${START}
with tempfile.TemporaryFile() as file:
    print("before", flush=True)
    saved = os.dup(1); os.dup2(file.fileno(), 1); os.write(1, b"captured"); os.dup2(saved, 1); os.close(saved)
    print(os.lseek(file.fileno(), 0, os.SEEK_CUR), os.lseek(file.fileno(), 0, 0), file.read())
attempt(os.dup, 200)
`;
    expect(await linesOf(program)).toEqual(["before", "8 0 b'captured'", "OSError"]);
  });
});
