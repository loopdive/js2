// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

const start = `import errno, mmap, os, sys
page = mmap.PAGESIZE
def create(name, size):
    fd = os.open(name, os.O_CREAT | os.O_RDWR, 0o600)
    os.ftruncate(fd, size)
    return fd
`;

describe("#10404 CPython memory maps", { timeout: 60_000 }, () => {
  it("uses the built-in C module and protects exported buffers while resizing", async () => {
    const program =
      start +
      `
print(mmap.__spec__.origin, "mmap" in sys.builtin_module_names)
m = mmap.mmap(-1, 4)
m[:] = b'abcd'
v = memoryview(m)
for operation in [m.close, lambda: m.resize(16)]:
    try: operation()
    except BufferError: print("exported")
v[1] = ord('B')
v.release()
m.resize(8)
print(len(m), m[:4], m[4:] == bytes(4))
m.resize(2)
print(m[:])
m.close()
m.close()`;
    expect(await linesOf(program)).toEqual(["built-in True", "exported", "exported", "8 b'aBcd' True", "b'aB'"]);
  });

  it("shares writes through hard links, normal descriptors and memoryviews before flush", async () => {
    const program =
      start +
      `
fd = create('/tmp/map', 2 * page)
os.link('/tmp/map', '/tmp/alias')
other = os.open('/tmp/alias', os.O_RDWR)
a = mmap.mmap(fd, 0, trackfd=False)
b = mmap.mmap(other, page, offset=page)
os.close(fd)
os.unlink('/tmp/map')
os.unlink('/tmp/alias')
memoryview(a)[page:page+4] = b'abcd'
print(b[:4], os.pread(other, 4, page))
os.pwrite(other, b'XY', page+1)
print(a[page:page+4], b[:4])
os.pwrite(other, b'END', 4 * page)
a.close()
b[3] = ord('!')
print(os.pread(other, 4, page))
b.close()
print(os.pread(other, 4, page), os.pread(other, 3, 4 * page))
os.close(other)`;
    expect(await linesOf(program)).toEqual(["b'abcd' b'abcd'", "b'aXYd' b'aXYd'", "b'aXY!'", "b'aXY!' b'END'"]);
  });

  it("keeps private copies isolated and refuses shared writes to a read-only descriptor", async () => {
    const program =
      start +
      `
fd = os.open(__file__, os.O_RDONLY)
with mmap.mmap(fd, 0, access=mmap.ACCESS_COPY) as private:
    original = os.pread(fd, 6, 0)
    private[:6] = b'COPIED'
    private.flush()
    print(private[:6], os.pread(fd, 6, 0) == original)
with mmap.mmap(fd, 0, access=mmap.ACCESS_READ) as ro:
    print(memoryview(ro).readonly, ro[:6] == original)
try: mmap.mmap(fd, 0)
except OSError as exc: print(exc.errno == errno.EACCES)
os.close(fd)`;
    expect(await linesOf(program)).toEqual(["b'COPIED' True", "True True", "True"]);
  });

  it("maps a sparse offset above 4 GiB and copies back only the visible file range", async () => {
    const program =
      start +
      `
offset = 2 ** 32 + page
fd = create('/tmp/far', offset + page)
os.pwrite(fd, b'before', offset-6)
os.pwrite(fd, b'file', offset)
with mmap.mmap(fd, page, offset=offset) as m:
    m[:4] = b'data'
    print(os.pread(fd, 10, offset-6))
    os.pwrite(fd, b'abcd', offset-2)
    print(m[:4])
    m.flush()
    os.ftruncate(fd, offset+3)
    print(m[:4].hex())
print(os.fstat(fd).st_size == offset+3, os.pread(fd, 8, offset))
os.close(fd)`;
    expect(await linesOf(program)).toEqual(["b'beforedata'", "b'cdta'", "63647400", "True b'cdt'"]);
  });

  it("preserves existing bytes on growth and keeps a rejected resize atomic", async () => {
    const program =
      start +
      `
fd = create('/tmp/resize', 8)
os.write(fd, b'abcdefgh')
a = mmap.mmap(fd, 4)
a[1] = ord('B')
a.resize(8)
print(a[:])
b = mmap.mmap(fd, 8)
try: a.resize(4)
except OSError as e: print(e.errno == errno.EBUSY)
print(os.fstat(fd).st_size, b[:])
b.close()
a.resize(10)
print(a[:8], a[8:] == bytes(2), os.fstat(fd).st_size)
a.close()
os.close(fd)`;
    expect(await linesOf(program)).toEqual(["b'aBcdefgh'", "True", "8 b'aBcdefgh'", "b'aBcdefgh' True 10"]);
  });

  it("does not clobber an overlapping source, even across a mapping boundary", async () => {
    const program =
      start +
      `
fd = create('/tmp/overlap', page + 5)
m = mmap.mmap(fd, 4, offset=page)
m[:] = b'abcd'
os.pwrite(fd, m, page + 1)
print(os.pread(fd, 5, page))
os.pwrite(fd, b'12345', page - 1)
os.lseek(fd, page - 1, 0)
print(os.readinto(fd, m), m[:])
m.flush()
os.utime(fd, ns=(1000000000, 1000000000))
m.close()
print(os.fstat(fd).st_mtime_ns)
os.close(fd)`;
    expect(await linesOf(program)).toEqual(["b'aabcd'", "4 b'1234'", "1000000000"]);
  });
});
