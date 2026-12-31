// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9689 — Node's own `crypto` in a WASI command, on js2's hash functions.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { MakeHasher } from "../src/stdlib/cryptography/block-hasher.js";
import { hashOf, Hmac } from "../src/stdlib/cryptography/hmac.js";
import { sha3, shake } from "../src/stdlib/cryptography/keccak.js";
import { md5 } from "../src/stdlib/cryptography/md5.js";
import { ripemd160 } from "../src/stdlib/cryptography/ripemd160.js";
import { sha1 } from "../src/stdlib/cryptography/sha1.js";
import { sha224, sha256 } from "../src/stdlib/cryptography/sha256.js";
import { sha384, sha512, sha512Cut224, sha512Cut256 } from "../src/stdlib/cryptography/sha512.js";
import { shippedFiles } from "../src/node-library/library-text.js";
import { outlineOf } from "../src/node-library/outline.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

describe("#9689 a hash function", () => {
  // Around the lengths where the padding of a block of 64, 128, 136, 144 or 168 bytes takes another block.
  const lengths = [...Array(290).keys(), 1000, 5000];
  const messages = lengths.map((length) => randomBytes(length));
  const functions: [string, MakeHasher][] = [
    ["md5", md5],
    ["ripemd160", ripemd160],
    ["sha1", sha1],
    ["sha224", sha224],
    ["sha256", sha256],
    ["sha384", sha384],
    ["sha512", sha512],
    ["sha512-224", sha512Cut224],
    ["sha512-256", sha512Cut256],
    ["sha3-224", sha3(28)],
    ["sha3-256", sha3(32)],
    ["sha3-384", sha3(48)],
    ["sha3-512", sha3(64)],
  ];

  it.each(functions)("answers as OpenSSL's: %s", (name, make) => {
    for (const message of messages) {
      expect(hex(hashOf(make, message))).toBe(createHash(name).update(message).digest("hex"));
      const secret = message.subarray(0, 200);
      const code = Hmac.of(make, secret);
      code.update(message);
      expect(hex(code.finish())).toBe(createHmac(name, secret).update(message).digest("hex"));
    }
  });

  it.each(functions)("takes a message in parts, and goes on after a copy: %s", (name, make) => {
    const message = randomBytes(1000);
    const hasher = make();
    for (let at = 0, size = 0; at < message.length; at += size++) {
      hasher.update(message.subarray(at, at + size));
      hasher.copy().finish();
    }
    expect(hex(hasher.finish())).toBe(createHash(name).update(message).digest("hex"));
  });

  it.each([
    ["shake128", shake(16, 16)],
    ["shake256", shake(32, 32)],
  ] as const)("answers as many bytes as asked for: %s", (name, make) => {
    for (const outputLength of [1, 16, 135, 136, 137, 168, 169, 500]) {
      const hasher = make();
      hasher.update(messages[200]!);
      const expected = createHash(name, { outputLength }).update(messages[200]!).digest("hex");
      expect(hex(hasher.finish(outputLength))).toBe(expected);
    }
  });
});

it("#9689 a cut file keeps the class that gives a variable its value", () => {
  const text = `let isKey; const { 0: Key } = make((Native) => [class extends Native { static { isKey = () => true; } }]);`;
  expect(outlineOf("keys", text).byName.get("isKey")).toHaveLength(2);
});

const PROGRAM = `
import {
  checkPrimeSync, createHash, createHmac, createSecretKey, generateKeySync, generatePrimeSync, getHashes, hash, hkdfSync, pbkdf2,
  pbkdf2Sync, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual, webcrypto,
} from "node:crypto";
const say = (...values) => process.stdout.write(values.join(" ") + "\\n");
const failure = (action) => { try { return action(); } catch ({ name, code, message }) { return [name, code, message]; } };

for (const name of ["md5", "sha1", "SHA256", "RSA-SHA512", "sha3-256", "ripemd160"]) {
  const half = createHash(name).update("häl").update(Buffer.alloc(300, 7));
  say(name, half.copy().digest("hex"), half.update("6162", "hex").digest("base64url"), hash(name, "abc"));
}
say(createHash("shake256", { outputLength: 70 }).update("a").digest("hex"), getHashes().includes("sha256"));
say(createHmac("sha512", createSecretKey("key", "utf8")).update("text").digest("base64"));
say(pbkdf2Sync("pw", "salt", 50, 77, "sha512").toString("hex"));
say(Buffer.from(hkdfSync("sha384", "key", "salt", "info", 130)).toString("hex"));
say(scryptSync("pw", "salt", 70, { N: 16, r: 3, p: 2 }).toString("hex"));
say(randomUUID().replace(/[0-9a-f]/g, "x"), randomBytes(20).length, randomInt(3, 4), checkPrimeSync(2n ** 61n - 1n));
say(generateKeySync("hmac", { length: 65 }).symmetricKeySize, timingSafeEqual(Buffer.from("ab"), Buffer.from("ac")));
say(failure(() => createHash("nope")));
say(failure(() => createHash("sha1").update(5)));
say(failure(() => { const twice = createHash("sha1"); twice.digest(); twice.digest(); }));
say(failure(() => timingSafeEqual(Buffer.from("a"), Buffer.from("ab"))));
say(failure(() => scryptSync("a", "b", 10, { N: 3 })));
say(failure(() => scryptSync("a", "b", 10, { N: 2 ** 20 })), createHmac("dss1", "key").update("a").digest("hex"));
say(failure(() => pbkdf2Sync("a", "b", 1, 10, "nope")));
// No number that a caller's few rounds would let pass, and no search for a prime that does not exist.
say([1891n, 2701n, 12403n, 49141n].some((n) => Array.from({ length: 20 }).some(() => checkPrimeSync(n, { checks: 1 }))));
say(failure(() => generatePrimeSync(5, { safe: true })), generatePrimeSync(3, { safe: true, bigint: true }));

const { subtle } = webcrypto;
const algorithm = { name: "HMAC", hash: "SHA-256" };
const key = await subtle.importKey("raw", Buffer.from("k"), algorithm, true, ["sign", "verify"]);
const signature = await subtle.sign("HMAC", key, Buffer.from("data"));
say(Buffer.from(signature).toString("hex"), await subtle.verify("HMAC", key, signature, Buffer.from("data")));
// The key alone, and nothing of the memory that small buffers share.
say(new Uint8Array(await subtle.exportKey("raw", key)), createSecretKey(Buffer.from("k")).export().buffer.byteLength);
const made = await subtle.generateKey({ ...algorithm, length: 16 }, false, ["sign"]);
say(made.constructor.name, made.type, made.extractable, (await subtle.sign("HMAC", made, signature)).byteLength);
say(Buffer.from(await subtle.digest("SHA-512", Buffer.from("abc"))).toString("hex"));
pbkdf2("a", "b", 2, 8, "sha1", (error, bytes) => say("later", error, bytes.toString("hex")));
const stream = createHash("sha256");
stream.on("readable", () => { const bytes = stream.read(); if (bytes) say("stream", bytes.toString("hex")); });
stream.write("ab");
stream.end("c");
say("last of the script");
`;

it("#9689 a WASI command has the `crypto` of Node", { timeout: 900_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(node.lines).toContain("last of the script");
  // Node 26 adds a code to this OpenSSL error. The shipped Node 24 API leaves it undefined.
  const expected = node.lines.map((line) => line.replace(/^Error,ERR_OSSL_BN_BITS_TOO_SMALL,/, "Error,,"));
  expect(wasi.lines.sort()).toEqual(expected.sort());
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});

describe("#9689 a program that takes one function of `crypto`", () => {
  const holds = (member: string, ...words: string[]) => {
    const uses = new Map([["crypto", new Set([member])]]);
    const { files } = shippedFiles(SHIPPED_LIBRARY, uses, (name) => words.includes(name));
    return files.filter(({ standIn }) => !standIn).map(({ id }) => id);
  };

  it("holds the files behind that function", () => {
    const others = ["stream", "internal/crypto/webcrypto", "internal/crypto/cipher", "internal/crypto/keys"];
    const held = holds("createHash", "getRandomValues");
    expect(held).toContain("internal/crypto/hash");
    expect(held.filter((id) => others.includes(id))).toEqual([]);
    expect(holds("createHmac")).toContain("internal/crypto/keys");
    expect(holds("webcrypto")).toContain("internal/crypto/webcrypto");
  });

  it("holds the streams where it uses a hash as one", () => {
    expect(holds("createHash", "update", "digest")).not.toContain("stream");
    expect(holds("createHash", "pipe")).toContain("stream");
  });
});
