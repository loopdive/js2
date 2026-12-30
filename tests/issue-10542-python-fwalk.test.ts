// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10542 Python guest directory descriptors", { timeout: 30000 }, () => {
  it("reopens a renamed directory and reads multiple buffers after closing a partial scan", async () => {
    const lines = await linesOf(`import os, shutil, sysconfig
assert sysconfig.get_config_var("HAVE_FDOPENDIR") == 1
assert {os.listdir, os.scandir} <= os.supports_fd
assert {os.open, os.stat} <= os.supports_dir_fd
assert shutil.rmtree.avoids_symlink_attacks
os.mkdir("/tmp/before")
directory = os.open("/tmp/before", os.O_RDONLY)
os.rename("/tmp/before", "/tmp/after")
os.mkdir("/tmp/before")
names = {"entry-%03d" % i for i in range(300)}
for name in names:
    os.close(os.open(name, os.O_CREAT | os.O_WRONLY, 0o600, dir_fd=directory))
with os.scandir(directory) as entries:
    item = next(entries)
    assert item.path == item.name and item.name in names
    assert item.stat().st_ino == os.stat(item.name, dir_fd=directory).st_ino
for _ in range(2):
    entries = os.listdir(directory)
    assert len(entries) == len(names) and set(entries) == names
os.unlink("entry-007", dir_fd=directory)
assert set(os.listdir(directory)) == names - {"entry-007"}
print(len(os.listdir("/tmp/after")), os.listdir("/tmp/before"))
os.close(directory)`);
    expect(lines).toEqual(["299 []"]);
  });

  it("closes walk descriptors early and removes a tree without following a directory link", async () => {
    const lines = await linesOf(`import errno, os, shutil
os.makedirs("/tmp/top/tree/child")
os.mkdir("/tmp/top/keep")
with open("/tmp/top/keep/untouched", "w") as f:
    f.write("hello")
os.symlink("../keep", "/tmp/top/tree/link")
top = os.open("/tmp/top", os.O_RDONLY)
walk = os.fwalk("tree", dir_fd=top)
name, dirs, files, parent = next(walk)
assert (name, sorted(dirs), files) == ("tree", ["child", "link"], [])
assert sorted(os.listdir(parent)) == sorted(dirs)
walk.close()
try:
    os.fstat(parent)
except OSError as e:
    assert e.errno == errno.EBADF
else:
    raise AssertionError("leaked walk descriptor")
print(sorted(path for path, *_ in os.fwalk("tree", dir_fd=top)))
shutil.rmtree("tree", dir_fd=top)
assert os.listdir(top) == ["keep"]
with open("/tmp/top/keep/untouched") as f:
    print(f.read())
os.close(top)`);
    expect(lines).toEqual(["['tree', 'tree/child']", "hello"]);
  });

  it("rejects files and closed descriptors without consuming handles", async () => {
    const lines = await linesOf(`import errno, os
def check(fd, expected):
    for op in os.listdir, os.scandir:
        try:
            op(fd)
        except OSError as e:
            assert e.errno == expected, (op, e)
        else:
            raise AssertionError(op)
with open("/tmp/data", "w+b") as f:
    fd = f.fileno()
    for _ in range(300):
        check(fd, errno.ENOTDIR)
    f.write(b"ok")
    f.seek(0)
    print(f.read())
check(fd, errno.EBADF)`);
    expect(lines).toEqual(["b'ok'"]);
  });
});
