// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10377 CPython's compression modules", { timeout: 60_000 }, () => {
  it("reads XZ and Zstandard frames produced by host CPython and rejects invalid input", async () => {
    const program = `import lzma, sys
from compression import zstd
print("_lzma" in sys.builtin_module_names, "_zstd" in sys.builtin_module_names)
data = b"one two three!\\n" * 48
xz = bytes.fromhex("fd377a585a000004e6d6b4460200210116000000742fe5a3e002cf00195d00379b88ce76e2f4e365defd2150"
                   "1a91dfcdab3bfad6c5b0000000000000db9e5913aad24d84000135d005000000a8cdc929b1c467fb020000000004595a")
zs = bytes.fromhex("28b52ffd60d001b50000786f6e652074776f207468726565210a0100bea49a75")
print(lzma.decompress(xz) == data, zstd.decompress(zs) == data)
for codec, error in [(lzma, lzma.LZMAError), (zstd, zstd.ZstdError)]:
    try:
        codec.decompress(b"invalid compressed data")
    except error as exc:
        print(type(exc).__name__)`;
    expect(await linesOf(program)).toEqual(["True True", "True True", "LZMAError", "ZstdError"]);
  });

  it("streams both formats and trains a Zstandard dictionary", async () => {
    const program = `import lzma
from compression import zstd
data = bytes(range(256)) * 129
for writer, reader in [(lzma.LZMACompressor(), lzma.LZMADecompressor()),
                       (zstd.ZstdCompressor(), zstd.ZstdDecompressor())]:
    block = writer.compress(data[:42]) + writer.compress(data[42:]) + writer.flush()
    output = reader.decompress(block[:5]) + reader.decompress(block[5:] + b"tail")
    print(output == data, reader.eof, reader.unused_data)
samples = [b"archive entry number " + str(i).encode() + b"/file.txt" for i in range(512)]
dictionary = zstd.train_dict(samples, 1024)
frame = zstd.compress(samples[21], zstd_dict=dictionary)
print(zstd.get_frame_info(frame).dictionary_id == dictionary.dict_id,
      zstd.decompress(frame, zstd_dict=dictionary) == samples[21])`;
    expect(await linesOf(program)).toEqual(["True True b'tail'", "True True b'tail'", "True True"]);
  });

  it("writes and reopens compressed ZIP and tar entries in the guest", async () => {
    const program = `import io, tarfile, zipfile
payload = b"archive contents" * 100
with zipfile.ZipFile("/tmp/test.zip", "w") as archive:
    for name, mode in [("a", zipfile.ZIP_LZMA), ("b", zipfile.ZIP_ZSTANDARD)]:
        archive.writestr(name, payload, compress_type=mode)
with zipfile.ZipFile("/tmp/test.zip") as archive:
    print(archive.read("a") == archive.read("b") == payload)
for mode in ("xz", "zst"):
    with tarfile.open("/tmp/test.tar", "w:" + mode) as archive:
        entry = tarfile.TarInfo("file")
        entry.size = len(payload)
        archive.addfile(entry, io.BytesIO(payload))
    with tarfile.open("/tmp/test.tar", "r:*") as archive:
        print(mode, archive.extractfile("file").read() == payload)`;
    expect(await linesOf(program)).toEqual(["True", "xz True", "zst True"]);
  });
});
