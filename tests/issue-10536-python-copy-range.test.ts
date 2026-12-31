// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

const start = `import errno, mmap, os, shutil, sysconfig
assert os.copy_file_range.__module__ == "posix"
assert sysconfig.get_config_var("HAVE_COPY_FILE_RANGE") == 1
def create(name):
    return os.open("/tmp/" + name, os.O_CREAT | os.O_RDWR, 0o600)
def position(fd):
    return os.lseek(fd, 0, os.SEEK_CUR)
src, dst = create("in"), create("out")
`;

describe("#10536 copying ranges in the guest filesystem", { timeout: 30000 }, () => {
  it("uses shared descriptor positions only for implicit offsets", async () => {
    const lines = await linesOf(
      start +
        `os.write(src, b'0123456789')
alias = os.dup(src)
os.lseek(src, 2, os.SEEK_SET)
assert os.copy_file_range(alias, dst, 3) == 3
assert (position(src), position(dst)) == (5, 3)
assert os.copy_file_range(alias, dst, 7, offset_src=8) == 2
assert (position(src), position(dst)) == (5, 5)
assert os.copy_file_range(src, dst, 2, offset_dst=1) == 2
assert (position(src), position(dst)) == (7, 5)
assert os.copy_file_range(src, dst, 1, 50, 50) == 0
assert os.copy_file_range(src, dst, 0, 0, 50) == 0
print(os.pread(dst, 50, 0), position(alias), position(dst))`,
    );
    expect(lines).toEqual(["b'25689' 7 5"]);
  });

  it("keeps live mappings coherent and copies holes above 4 GiB", async () => {
    const lines = await linesOf(
      start +
        `os.ftruncate(src, mmap.PAGESIZE)
os.ftruncate(dst, mmap.PAGESIZE)
with mmap.mmap(src, 0) as a, mmap.mmap(dst, 0) as b:
    a[1:5] = b'data'
    assert os.copy_file_range(src, dst, 4, 1, 3) == 4
    assert b[3:7] == b'data'
far = 1 << 35
os.pwrite(src, b'Z', far + 2)
assert os.copy_file_range(src, dst, 20, far, far + 8) == 3
assert os.pread(dst, 8, far + 8) == bytes(2) + b'Z'
print(os.fstat(dst).st_size - far, position(src), position(dst))`,
    );
    expect(lines).toEqual(["11 0 0"]);
  });

  it("rejects overlapping aliases and invalid requests before writing", async () => {
    const lines = await linesOf(
      start +
        `def reject(error, *request):
    try:
        os.copy_file_range(*request)
    except OSError as exc:
        assert exc.errno == error, exc
    else:
        raise AssertionError(request)
os.write(src, b"abcd")
os.ftruncate(src, 400000)
os.link("/tmp/in", "/tmp/other")
other = os.open("/tmp/other", os.O_RDWR)
append = os.open("/tmp/out", os.O_WRONLY | os.O_APPEND)
reject(errno.EINVAL, src, other, 200000, 0, 150000)
reject(errno.EINVAL, src, dst, 1, -1, 0)
reject(errno.EINVAL, src, dst, 1, 0, -1)
reject(errno.EBADF, src, append, 1)
reject(errno.EBADF, append, dst, 1)
reject(errno.EBADF, -1, dst, 1)
reject(errno.EFBIG, src, dst, 2, 0, (1 << 63) - 1)
assert os.fstat(dst).st_size == 0
assert position(src) == 4 and position(other) == 0
assert os.copy_file_range(src, other, 4, 0, 4) == 4
print(os.pread(other, 8, 0))`,
    );
    expect(lines).toEqual(["b'abcdabcd'"]);
  });

  it("lets shutil finish a large copy across short transfers", async () => {
    const lines = await linesOf(
      start +
        `payload = bytes(range(251)) * 3000
os.write(src, payload)
os.close(src)
os.close(dst)
assert shutil.copyfile("/tmp/in", "/tmp/out") == "/tmp/out"
with open("/tmp/out", "rb") as f:
    print(f.read() == payload)`,
    );
    expect(lines).toEqual(["True"]);
  });
});
