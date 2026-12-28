// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10375 sparse temporary files in CPython", { timeout: 60_000 }, () => {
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
