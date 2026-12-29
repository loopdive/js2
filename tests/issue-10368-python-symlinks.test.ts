// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

const START = `import errno, os, stat
from pathlib import Path
os.chdir("/tmp")
def check(code, fn, *args):
    try:
        fn(*args)
    except OSError as error:
        if error.errno == code:
            return
        raise
    raise AssertionError((fn, args))
`;

describe("#10368 symbolic links in CPython's private filesystem", { timeout: 60_000 }, () => {
  it("uses the link's directory, expands before dot-dot and retains the original target bytes", async () => {
    const program = `${START}
Path("d/child").mkdir(parents=True)
Path("d/name").write_text("inside")
Path("name").write_text("outside")
os.symlink("d/child", "relative")
os.symlink("/tmp/relative", "absolute")
print(Path("absolute/../name").read_text())
print(os.readlink(b"relative"), os.readlink("absolute"))
print(stat.S_ISDIR(os.stat("absolute").st_mode), stat.S_ISLNK(os.lstat("absolute").st_mode))
print(sorted(e.name for e in os.scandir(".") if e.is_symlink()))
check(errno.ENOTDIR, os.rmdir, "relative/")
check(errno.EINVAL, os.rmdir, "relative/.")
check(errno.EBUSY, os.rename, "relative/.", "new")
print(Path("d/child").is_dir())
Path("relative").unlink()
print(Path("absolute").is_symlink(), Path("absolute").exists(), Path("d/child").is_dir())`;
    expect(await linesOf(program)).toEqual([
      "inside",
      "b'd/child' /tmp/relative",
      "True True",
      "['absolute', 'relative']",
      "True",
      "True False True",
    ]);
  });

  it("creates through dangling links and keeps link metadata separate from target metadata", async () => {
    const program = `${START}
Path("work").mkdir()
fd = os.open("work", os.O_RDONLY)
os.symlink("café", "pointer", dir_fd=fd)
print(os.readlink("pointer", dir_fd=fd), os.path.lexists("work/pointer"), os.path.exists("work/pointer"))
check(errno.EEXIST, os.open, "work/pointer", os.O_CREAT | os.O_EXCL | os.O_WRONLY)
os.close(os.open("pointer", os.O_WRONLY | os.O_CREAT, 0o600, dir_fd=fd))
os.close(fd)
link = Path("work/pointer")
target = Path("work/café")
link.write_text("data")
os.utime(link, ns=(123000, 456000), follow_symlinks=False)
print(target.read_text(), oct(stat.S_IMODE(target.stat().st_mode)), link.lstat().st_mtime_ns)
os.link(link, "work/alias")
link.rename("work/renamed")
print(os.readlink("work/alias"), os.lstat("work/renamed").st_nlink)
target.unlink()
print(os.path.lexists("work/alias"), os.path.exists("work/alias"))`;
    expect(await linesOf(program)).toEqual(["café True False", "data 0o600 456000", "café 2", "True False"]);
  });

  it("bounds link expansion and rejects malformed WASI paths before lookup", async () => {
    const program = `${START}
os.symlink("b", "a")
os.symlink("a", "b")
check(errno.ELOOP, os.stat, "a")
check(errno.ELOOP, os.open, "a", os.O_NOFOLLOW | os.O_RDONLY)
with open(b"/tmp/\\xff", "wb") as file:
    file.write(b"raw")
os.symlink("/tmp", "private")
with open(b"private/\\xff", "rb") as file:
    print(file.read())
check(errno.EILSEQ, os.lstat, b"/missing/\\xff")
check(errno.EILSEQ, os.lstat, b"private/../program/\\xff")
check(errno.EILSEQ, os.symlink, b"\\xc0\\x80", b"bad")
check(errno.ENAMETOOLONG, os.symlink, "a" * 4096, "long")
check(errno.ENOENT, os.symlink, "", "empty")
print(os.readlink("a"), os.readlink("b"))`;
    expect(await linesOf(program)).toEqual(["b'raw'", "b a"]);
  });

  it("checks permissions and package boundaries after expanding a link", async () => {
    const program = `${START}
os.symlink("../../program", "pkg")
os.symlink("pkg/main.py", "source")
before = Path(__file__).read_bytes()
check(errno.EROFS, Path("source").write_text, "bad")
check(errno.EROFS, os.chmod, "source", 0o777)
check(errno.EROFS, os.remove, "pkg/main.py")
check(errno.EROFS, os.symlink, "/tmp", "pkg/new")
check(errno.EROFS, os.rename, "source", "pkg/main.py")
print(Path("source").read_bytes() == before, os.access("source", os.W_OK))
Path("sealed").mkdir()
Path("sealed/file").touch()
os.symlink("sealed/file", "hidden")
os.chmod("sealed", 0o400)
check(errno.EACCES, os.stat, "hidden")
os.unlink("source")
print(Path(__file__).read_bytes() == before)`;
    expect(await linesOf(program)).toEqual(["True False", "True"]);
  });
});
