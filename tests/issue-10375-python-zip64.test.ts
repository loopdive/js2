// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10375 sparse temporary files in CPython", { timeout: 60_000 }, () => {
  it("appends more than 4 GiB without aliasing repeated buffers or overwriting adjacent headers", async () => {
    const program = `from tempfile import TemporaryFile
with TemporaryFile("w+b", buffering=0) as f:
    data = bytearray(range(256)) * 4096 + b"tail"
    step = len(data) + 3
    for i in range(4097):
        f.write(b"hdr")
        f.write(data)
    print(f.tell() == step * 4097 > 2**32)
    data[-1] = 33
    f.write(b"hdr")
    f.write(data)
    data[0] = 99
    f.seek(3 + 4096 * step)
    print(f.read(4).hex())
    f.seek(-step-4, 2)
    print(f.read(7))
    f.seek(-4, 2)
    print(f.read())
    f.seek(step - 2)
    f.write(b"edit!!")
    f.seek(step - 4)
    print(f.read(10).hex())
    f.seek(2*step - 4)
    print(f.read(10).hex())`;
    expect(await linesOf(program)).toEqual([
      "True",
      "00010203",
      "b'tailhdr'",
      "b'tai!'",
      "74616564697421210102",
      "7461696c686472000102",
    ]);
  });

  it("copies backing bytes into dirty pages and never exposes a truncated suffix", async () => {
    const program = `import mmap, os
path = "/tmp/blocks"
with open(path, "w+b", buffering=0) as f:
    os.link(path, path+"2")
    data = b"x" * (2**20 + 77)
    f.write(data)
    f.write(data)
    with mmap.mmap(f.fileno(), 8192) as m:
        m[4094:4098] = b"ABCD"
    with open(path+"2", "r+b", buffering=0) as peer:
        peer.seek(4092)
        print(peer.read(8))
        peer.seek(len(data) + 4092)
        print(peer.read(8))
        peer.seek(len(data) - 2)
        print(os.writev(peer.fileno(), [b"123", b"45"]))
    f.seek(len(data) - 4)
    print(f.read(9))
    f.truncate(len(data)+10000)
    f.truncate(3*len(data))
    f.seek(len(data)+9998)
    print(f.read(6).hex())
    f.truncate(0)
    f.seek(0)
    print(f.read())`;
    expect(await linesOf(program)).toEqual(["b'xxABCDxx'", "b'xxxxxxxx'", "5", "b'xx12345xx'", "787800000000", "b''"]);
  });

  it("reads across holes and page boundaries at offsets beyond 4 and 8 GiB", async () => {
    const program = `import os
from tempfile import TemporaryFile
with TemporaryFile("w+b", buffering=0) as f:
    f.write(b"head")
    edge = 2 ** 32 + 3
    f.seek(2 ** 33)
    f.write(b"end")
    f.seek(edge)
    f.write(b"mid" * 2048)
    f.seek(0)
    print(f.read(7), os.fstat(f.fileno()).st_size)
    f.seek(edge - 3)
    print(f.read(6150) == bytes(3) + b"mid" * 2048 + bytes(3))
    print(f.seek(-6, os.SEEK_END), f.read())
    f.seek(2 ** 34)
    print(f.write(b""), f.read(), os.fstat(f.fileno()).st_size)`;
    expect(await linesOf(program)).toEqual([
      "b'head\\x00\\x00\\x00' 8589934595",
      "True",
      "8589934589 b'\\x00\\x00\\x00end'",
      "0 b'' 8589934595",
    ]);
  });

  it("fills a pre-sized file sequentially and keeps the unwritten prefix and tail zero", async () => {
    const program = `from tempfile import TemporaryFile
with TemporaryFile("w+b", buffering=0) as f:
    block = bytes(range(256)) * 16
    f.truncate(8 * 1024 * 1024 + 17)
    f.seek(9)
    for i in range(2048):
        f.write(block)
    f.seek(0)
    print(f.read(9) == bytes(9), all(f.read(4096) == block for _ in range(2048)), f.read() == bytes(8))
    f.truncate(4104)
    f.truncate(2 ** 34)
    f.seek(4103)
    print(f.read(8193) == block[-2:-1] + bytes(8192))`;
    expect(await linesOf(program)).toEqual(["True True True", "True"]);
  });

  it("merges interleaved sparse pages and discards truncated slots before regrowing", async () => {
    const program = `from tempfile import TemporaryFile
with TemporaryFile("w+b", buffering=0) as f:
    base, block = 2 ** 33, 4096
    f.truncate(base + 512 * block)
    for i in reversed(range(1, 512, 2)):
        f.seek(base + i * block)
        f.write(bytes([i % 251]) * block)
    f.seek(base + 2 * block)
    f.write(b"x" * (507 * block))
    f.seek(base)
    print(f.read(2 * block) == bytes(block) + bytes([1]) * block)
    print(f.read(507 * block) == b"x" * (507 * block))
    print(f.read() == bytes([509 % 251]) * block + bytes(block) + bytes([511 % 251]) * block)
    f.truncate(base + 33 * block + 123)
    f.truncate(base + 512 * block)
    f.seek(base + 33 * block)
    print(f.read() == b"x" * 123 + bytes(479 * block - 123))`;
    expect(await linesOf(program)).toEqual(["True", "True", "True", "True"]);
  });

  it("clears truncated tails and preserves sparse contents across hard links, append and unlink", async () => {
    const program = `import os
from pathlib import Path
one, two = Path("/tmp/one"), Path("/tmp/two")
pos = 2 ** 32
with one.open("w+b", buffering=0) as f:
    f.write(b"start")
    f.seek(pos)
    f.write(b"first" + b"x" * 9000)
    os.link(one, two)
    with two.open("ab", buffering=0) as append:
        append.seek(0)
        append.write(b"last")
    f.seek(-4, 2)
    print(f.read(), two.stat().st_size)
    f.truncate(pos + 2)
    f.truncate(pos + 9005)
    one.unlink()
    with two.open("rb") as reader:
        reader.seek(pos)
        print(reader.read() == b"fi" + bytes(9003))
    two.unlink()
    f.truncate(2)
    f.truncate(7)
    f.seek(0)
    print(f.read() == b"st" + bytes(5), os.fstat(f.fileno()).st_nlink)
    f.write(b"after")
    f.seek(7)
    print(f.read())`;
    expect(await linesOf(program)).toEqual(["b'last' 4294976305", "True", "True 0", "b'after'"]);
  });

  it("keeps the previous file position on seek overflow and rejects writes beyond signed offsets", async () => {
    const program = `import errno, os
fd = os.open("/tmp/maximum", os.O_CREAT | os.O_RDWR, 0o600)
try:
    top = 2 ** 63 - 1
    os.lseek(fd, top, os.SEEK_SET)
    for fn, args, expected in [(os.lseek, (1, os.SEEK_CUR), errno.EOVERFLOW),
                               (os.lseek, (-2 ** 63, os.SEEK_CUR), errno.EINVAL),
                               (os.write, (b"!",), errno.EFBIG)]:
        try:
            fn(fd, *args)
        except OSError as error:
            print(error.errno == expected, os.lseek(fd, 0, os.SEEK_CUR) == top)
    print(os.fstat(fd).st_size)
finally:
    os.close(fd)`;
    expect(await linesOf(program)).toEqual(["True True", "True True", "True True", "0"]);
  });

  it("leaves the offset alone on empty appends and discarded writes", async () => {
    const program = `import os
with open("/tmp/append", "a+b", buffering=0) as f:
    f.truncate(2 ** 32 + 7)
    f.seek(0)
    print(os.write(f.fileno(), b""), f.tell())
    print(os.write(f.fileno(), b"!"), f.tell())
with open(os.devnull, "wb", buffering=0) as sink:
    before = os.lseek(sink.fileno(), 2 ** 63 - 1, os.SEEK_SET)
    print(os.write(sink.fileno(), b"!"), os.lseek(sink.fileno(), 0, os.SEEK_CUR) == before)`;
    expect(await linesOf(program)).toEqual(["0 0", "1 4294967304", "1 True"]);
  });
});
