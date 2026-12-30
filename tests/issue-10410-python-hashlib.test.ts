// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PYTHON_IMPORTS } from "../src/runtime/python-run.js";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10410 CPython's OpenSSL bindings", { timeout: 60_000 }, () => {
  it("uses the built-in extension through the packaged hashlib and hmac", async () => {
    const program = `import _hashlib, hashlib, hmac, sys
print(_hashlib.__spec__.origin, "_hashlib" in sys.builtin_module_names)
print(hashlib.sha256 is _hashlib.openssl_sha256, hmac.compare_digest is _hashlib.compare_digest)
print(hashlib.pbkdf2_hmac is _hashlib.pbkdf2_hmac, hashlib.scrypt is _hashlib.scrypt)
mac = hmac.new(b"key", b"prefix", hashlib.sha256)
other = mac.copy()
other.update(memoryview(b"suffix"))
print(isinstance(mac._hmac, _hashlib.HMAC))
print(mac.hexdigest())
print(other.hexdigest())
try: _hashlib.new("missing-digest")
except _hashlib.UnsupportedDigestmodError: print("unsupported")`;
    expect(await linesOf(program)).toEqual([
      "built-in True",
      "True True",
      "True True",
      "True",
      createHmac("sha256", "key").update("prefix").digest("hex"),
      createHmac("sha256", "key").update("prefixsuffix").digest("hex"),
      "unsupported",
    ]);
  });

  it("propagates unavailable entropy to guest C and copies only requested bytes", () => {
    const binary = readFileSync(new URL("../third_party/cpython/interpreter.wasm", import.meta.url));
    let word = NaN;
    const env = { ...PYTHON_IMPORTS.env, __random_bits: () => word };
    const guest = new WebAssembly.Instance(new WebAssembly.Module(binary), { env }).exports as {
      memory: WebAssembly.Memory;
      _initialize(): void;
      malloc(size: number): number;
      getentropy(addr: number, size: number): number;
    };
    guest._initialize();
    const addr = guest.malloc(6);
    const bytes = new Uint8Array(guest.memory.buffer, addr, 6);
    bytes.fill(0x55);
    for (word of [NaN, -1, 0.5, 2 ** 32]) {
      expect(guest.getentropy(addr, 5)).toBe(-1);
      expect([...bytes]).toEqual(Array(6).fill(0x55));
    }
    word = 0xff030201;
    expect(guest.getentropy(addr, 5)).toBe(0);
    expect([...bytes]).toEqual([1, 2, 3, 255, 1, 0x55]);
  });
});
