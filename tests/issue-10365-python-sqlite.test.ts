// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10365 CPython's SQLite extension", { timeout: 60_000 }, () => {
  it("binds Python values, calls Python from SQL and restores a serialized database", async () => {
    const program = `import sqlite3
from contextlib import closing
with closing(sqlite3.connect(":memory:")) as db:
    db.execute("create table t(name, data, n)")
    db.execute("insert into t values(?, ?, ?)", ("Käse", bytes([0, 255]), None))
    db.create_function("twice", 1, lambda x: x * 2)
    print(db.execute("select twice(name), hex(data), n from t").fetchone())
    with closing(sqlite3.connect(":memory:")) as copy:
        copy.deserialize(db.serialize())
        print(copy.execute("select length(data), n is null from t").fetchone())`;
    expect(await linesOf(program)).toEqual(["('KäseKäse', '00FF', None)", "(2, 1)"]);
  });

  it("allows concurrent readers, excludes a second writer and releases the lock on rollback", async () => {
    const program = `import sqlite3
from contextlib import closing
def connection():
    return closing(sqlite3.connect("/tmp/db", timeout=0, isolation_level=None))
with connection() as a, connection() as b:
    a.execute("create table t(n)")
    a.execute("insert into t values (1)")
    a.execute("begin immediate")
    a.execute("insert into t values (2)")
    print(b.execute("select * from t").fetchall())
    try:
        b.execute("insert into t values (3)")
    except sqlite3.OperationalError as error:
        print(error.sqlite_errorname)
    a.rollback()
    b.execute("insert into t values (3)")
    print(a.execute("select * from t order by n").fetchall())
with connection() as db:
    print(db.execute("pragma integrity_check").fetchone()[0])`;
    expect(await linesOf(program)).toEqual(["[(1,)]", "SQLITE_BUSY", "[(1,), (3,)]", "ok"]);
  });

  it("keeps dbm data intact if the file or the directory for its journal is read-only", async () => {
    const program = `import dbm.sqlite3 as dbm
import os
from pathlib import Path
folder = Path("/tmp/data")
folder.mkdir()
path = folder / "test.db"
with dbm.open(path, "c") as db:
    db[b"key"] = b"original"
for target, mode in [(path, 0o400), (folder, 0o500)]:
    old = target.stat().st_mode
    target.chmod(mode)
    try:
        with dbm.open(path, "w") as db:
            db[b"key"] = b"bad"
    except dbm.error:
        print("read-only")
    with dbm.open(path, "r") as db:
        print(db[b"key"])
    target.chmod(old)
os.chdir("/tmp")
try:
    dbm.open("", "c")
except dbm.error:
    print("directory")`;
    expect(await linesOf(program)).toEqual(["read-only", "b'original'", "read-only", "b'original'", "directory"]);
  });

  it("shares modes across names and descriptors without granting access to packaged files", async () => {
    const program = `import errno, os, stat
from pathlib import Path
os.chdir("/tmp")
os.umask(0o027)
folder = Path("store")
folder.mkdir(mode=0o777)
path, link = folder / "one", folder / "two"
fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o666)
os.link(path, link)
print(oct(stat.S_IMODE(folder.stat().st_mode)), oct(stat.S_IMODE(path.stat().st_mode)))
os.fchmod(fd, 0o400)
print(oct(stat.S_IMODE(link.lstat().st_mode)), os.access(path, os.W_OK))
try:
    link.write_bytes(b"bad")
except PermissionError:
    print("denied")
os.write(fd, b"ok")
os.chmod(link, 0o600)
os.close(os.open(path, os.O_CREAT | os.O_RDWR, 0o777))
print(oct(stat.S_IMODE(os.fstat(fd).st_mode)), path.read_bytes())
os.close(fd)
for fn, args in [(os.chmod, (__file__, 0o777)), (os.rmdir, ("/tmp",))]:
    try:
        fn(*args)
    except OSError as error:
        print(error.errno == errno.EROFS)
os.utime("/tmp", ns=(123456000, 789123000))
print(os.stat("/tmp").st_mtime_ns)`;
    expect(await linesOf(program)).toEqual([
      "0o750 0o640",
      "0o400 False",
      "denied",
      "0o600 b'ok'",
      "True",
      "True",
      "789123000",
    ]);
  });

  it("keeps directory descriptors on the same inode when a path is reused", async () => {
    const program = `import os, stat
from pathlib import Path
old, moved = Path("/tmp/old"), Path("/tmp/moved")
old.mkdir()
fd = os.open(old, os.O_RDONLY)
original = os.fstat(fd).st_ino
old.rename(moved)
old.mkdir()
os.fchmod(fd, 0o400)
print(os.fstat(fd).st_ino == original == moved.stat().st_ino, old.stat().st_ino != original)
print(oct(stat.S_IMODE(moved.stat().st_mode)), os.access(old, os.W_OK))
print(os.access(__file__, os.W_OK), os.access("/dev/null", os.W_OK))
try:
    os.open(old, os.O_WRONLY)
except IsADirectoryError:
    print("directory")
os.fchmod(fd, 0o700)
os.close(os.open("new", os.O_CREAT | os.O_WRONLY, 0o600, dir_fd=fd))
os.close(fd)
print((moved / "new").exists(), (old / "new").exists())`;
    expect(await linesOf(program)).toEqual(["True True", "0o400 True", "False True", "directory", "True False"]);
  });
});
