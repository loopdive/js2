// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10709: the ciphers of Node's `crypto`, against the OpenSSL of the Node that runs the tests.
import { type CipherGCMTypes, createCipheriv, createDecipheriv, randomBytes, randomInt, webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";

import { shippedFiles } from "../src/node/library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node/library/shipped-library.js";
import { nodeBindings } from "./helpers/node-bindings.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const crypto = nodeBindings().internalBinding("crypto");
const { CipherBase, getCipherInfo, getCiphers } = crypto;
const BITS = [128, 192, 256];
const ofAes = (...modes: string[]) => modes.flatMap((mode) => BITS.map((bits) => `aes-${bits}-${mode}`));

/** The bytes in parts of up to 40 bytes, as `turn` answers them, and `last`. */
function inParts(bytes: Buffer, turn: (part: Buffer) => Buffer, last: () => Buffer): string {
  const turned: Buffer[] = [];
  for (let at = 0; at < bytes.length; ) {
    const end = at + randomInt(1, 40);
    turned.push(turn(bytes.subarray(at, end)));
    at = end;
  }
  return Buffer.concat([...turned, last()]).toString("hex");
}

interface Case {
  readonly key: Buffer;
  readonly start: Buffer | null;
}
const caseFor = (name: string, ivLength?: number): Case => {
  const info = getCipherInfo({}, name);
  const length = ivLength ?? info.ivLength;
  return { key: randomBytes(info.keyLength), start: length ? randomBytes(length) : null };
};
/** Around the ends of blocks. */
const messages = [0, 1, 7, 8, 15, 16, 17, 31, 32, 33, 64, 65, 200].map((length) => randomBytes(length));

describe("#10709 a cipher", () => {
  it.each([...ofAes("ecb", "cbc", "ctr", "ofb", "cfb", "cfb8"), "des-ede3-cbc", "des-ede3-ecb", "chacha20"])(
    "answers as OpenSSL's: %s",
    (name) => {
      for (const message of messages) {
        const { key, start } = caseFor(name);
        const native = createCipheriv(name, key, start);
        const expected = Buffer.concat([native.update(message), native.final()]);
        const cipher = new CipherBase(true, name, key, start, -1);
        expect(
          inParts(
            message,
            (part) => cipher.update(part),
            () => cipher.final(),
          ),
        ).toBe(expected.toString("hex"));
        const back = new CipherBase(false, name, key, start, -1);
        expect(
          inParts(
            expected,
            (part) => back.update(part),
            () => back.final(),
          ),
        ).toBe(message.toString("hex"));
      }
    },
  );

  it.each([...ofAes("gcm", "ocb", "ccm"), "chacha20-poly1305"])("proves a message as OpenSSL's: %s", (name) => {
    const isWhole = name.endsWith("ccm");
    for (const message of messages) {
      const { key, start } = caseFor(name, name.startsWith("chacha") ? 12 : randomInt(7, 14));
      const data = randomBytes(randomInt(0, 50));
      const native = createCipheriv(name as CipherGCMTypes, key, start!, { authTagLength: 16 });
      native.setAAD(data, { plaintextLength: message.length });
      const expected = Buffer.concat([native.update(message), native.final()]);
      const cipher = new CipherBase(true, name, key, start, 16);
      expect(cipher.setAAD(data, message.length)).toBe(true);
      const turned = isWhole
        ? cipher.update(message).toString("hex") + cipher.final().toString("hex")
        : inParts(
            message,
            (part) => cipher.update(part),
            () => cipher.final(),
          );
      expect([turned, cipher.getAuthTag().toString("hex")]).toEqual([
        expected.toString("hex"),
        native.getAuthTag().toString("hex"),
      ]);
      for (const isForged of [false, true]) {
        const back = new CipherBase(false, name, key, start, 16);
        const tag = cipher.getAuthTag();
        if (isForged) tag[3] ^= 1;
        back.setAuthTag(tag);
        back.setAAD(data, message.length);
        const opened = back.update(expected);
        if (isForged) expect(() => back.final()).toThrow("unable to authenticate data");
        else expect(Buffer.concat([opened, back.final()])).toEqual(message);
      }
    }
  });

  it.each(BITS)("wraps a key as OpenSSL's, with %i bits", (bits) => {
    const key = randomBytes(bits / 8);
    for (const [name, lengths] of [
      [`aes-${bits}-wrap`, [16, 24, 32, 64]],
      [`aes-${bits}-wrap-pad`, [1, 7, 8, 9, 16, 20, 33]],
    ] as const)
      for (const length of lengths) {
        const secret = randomBytes(length);
        const start = randomBytes(getCipherInfo({}, name).ivLength);
        const wrapped = new CipherBase(true, name, key, start, -1).update(secret);
        expect(wrapped).toEqual(createCipheriv(name, key, start).update(secret));
        expect(new CipherBase(false, name, key, start, -1).update(wrapped)).toEqual(secret);
        wrapped[2] ^= 1;
        expect(() => new CipherBase(false, name, key, start, -1).update(wrapped)).toThrow("unsupported state");
      }
  });
});

/** What the calls answer, one after the other. */
const answers = (cipher: any, calls: readonly (readonly [string, ...unknown[]])[]) =>
  calls.map(([name, ...given]) => {
    try {
      const answer = cipher[name](...given);
      return Buffer.isBuffer(answer) ? answer.toString("hex") : "done";
    } catch (error) {
      return (error as Error).message;
    }
  });

describe("#10709 a cipher that is called in an unusual order", () => {
  const [key, start, block, tag] = [randomBytes(16), randomBytes(12), randomBytes(16), Buffer.alloc(16)];
  const nothing = Buffer.alloc(0);
  const sealing = { authTagLength: 16 } as const;
  const sealed = (name: string) => {
    const cipher = createCipheriv(name as CipherGCMTypes, key, start, sealing);
    return { text: Buffer.concat([cipher.update(block), cipher.final()]), tag: cipher.getAuthTag() };
  };
  const ccm = sealed("aes-128-ccm");
  const chain = createCipheriv("aes-128-cbc", key, block).setAutoPadding(false).update(block);

  it.each([
    ["ccm: the tag after the text", "aes-128-ccm", false, [["update", ccm.text], ["setAuthTag", ccm.tag], ["final"]]],
    ["ccm: a second text", "aes-128-ccm", true, [["update", block], ["update", block], ["final"]]],
    ["gcm: no tag", "aes-128-gcm", false, [["update", block], ["final"]]],
    [
      "gcm: data after nothing",
      "aes-128-gcm",
      true,
      [["setAAD", tag], ["update", nothing], ["setAAD", start], ["final"], ["getAuthTag"]],
    ],
    ["wrap: nothing", "aes-128-wrap", true, [["update", nothing], ["final"]]],
    ["cbc: no filling, said late", "aes-128-cbc", false, [["update", chain], ["setAutoPadding", false], ["final"]]],
  ] as const)("answers as OpenSSL's: %s", (_, name, encrypts, calls) => {
    const isSealed = /ccm|gcm/.test(name);
    const first = name.endsWith("cbc") ? block : isSealed ? start : start.subarray(0, 8);
    const make = encrypts ? createCipheriv : createDecipheriv;
    const native = make(name as CipherGCMTypes, key, first, isSealed ? sealing : undefined);
    const ours = new CipherBase(encrypts, name, key, first, isSealed ? 16 : -1);
    expect(answers(ours, calls)).toEqual(answers(native, calls));
  });

  // OpenSSL 3.5.5, in Node 25.9, still wraps a second text.
  it("wraps one text only, as OpenSSL 3.5.9 does", () => {
    const cipher = new CipherBase(true, "aes-128-wrap", key, start.subarray(0, 8), -1);
    const [, second] = answers(cipher, [
      ["update", block],
      ["update", block],
    ]);
    expect(second).toBe("Trying to add data in unsupported state");
  });

  it.each(["aes-128-ccm", "aes-128-wrap", "aes-128-cbc"])("keeps its key when the caller clears it: %s", (name) => {
    const own = Buffer.from(key);
    const first = name.endsWith("cbc") ? block : name.endsWith("ccm") ? start : start.subarray(0, 8);
    const make = () => new CipherBase(true, name, own, first, name.endsWith("ccm") ? 16 : -1);
    const [cleared, expected] = [make(), make().update(block)];
    own.fill(0);
    expect(cleared.update(block)).toEqual(expected);
  });

  it("takes no tag without bytes and no nonce longer than OpenSSL's", () => {
    expect(() => new CipherBase(false, "aes-128-ocb", key, start, 0)).toThrow("Invalid authentication tag length: 0");
    expect(() => new CipherBase(true, "aes-128-gcm", key, randomBytes(129), 16)).toThrow(
      "Invalid initialization vector",
    );
  });
});

describe("#10709 the work of crypto.subtle", () => {
  const { subtle } = webcrypto;
  const [start, counter, data] = [randomBytes(12), randomBytes(16), randomBytes(9)];
  /** The parameters, and what the binding takes for them. */
  const kinds = [
    ["CTR", { counter, length: 64 }, [counter, 64]],
    ["CBC", { iv: counter }, [counter]],
    ["GCM", { iv: start, additionalData: data, tagLength: 96 }, [start, 12, data]],
  ] as const;

  it.each(kinds)("encrypts as Node's: AES-%s", async (kind, parameters, given) => {
    const message = randomBytes(50);
    for (const bits of BITS) {
      const key = randomBytes(bits / 8);
      const algorithm = { name: `AES-${kind}`, ...parameters };
      const native = await subtle.importKey("raw", key, algorithm.name, false, ["encrypt"]);
      const expected = Buffer.from(await subtle.encrypt(algorithm, native, message));
      const work = (use: number, bytes: Buffer) => {
        const variant = crypto[`kKeyVariantAES_${kind}_${bits}`];
        return new crypto.AESCipherJob(crypto.kCryptoJobSync, use, key, bytes, variant, ...given).run();
      };
      expect(Buffer.from(work(crypto.kWebCryptoCipherEncrypt, message)[1])).toEqual(expected);
      expect(Buffer.from(work(crypto.kWebCryptoCipherDecrypt, expected)[1])).toEqual(message);
      if (kind !== "GCM") continue;
      expected[3]! ^= 1;
      expect(work(crypto.kWebCryptoCipherDecrypt, expected)[0]).toBeInstanceOf(Error);
    }
  });

  it("refuses a counter that would come twice", () => {
    const work = (length: number) => {
      const { AESCipherJob, kCryptoJobSync, kWebCryptoCipherEncrypt, kKeyVariantAES_CTR_128 } = crypto;
      const bytes = Buffer.alloc(33);
      const job = new AESCipherJob(
        kCryptoJobSync,
        kWebCryptoCipherEncrypt,
        counter,
        bytes,
        kKeyVariantAES_CTR_128,
        counter,
        length,
      );
      return job.run()[0];
    };
    expect([work(2), work(1)]).toEqual([undefined, new Error("Cipher job failed")]);
  });
});

it("#10709 tells of each cipher what OpenSSL tells", async () => {
  const { getCipherInfo: known } = await import("node:crypto");
  for (const name of getCiphers()) expect({ name, ...getCipherInfo({}, name) }).toEqual({ name, ...known(name) });
  expect(getCipherInfo({}, 895)).toEqual(known(895));
  expect(getCipherInfo({}, "aes-128-gcm", undefined, 200)).toEqual(known("aes-128-gcm", { ivLength: 200 }));
});

// Web Crypto comes first: Node 25.9 ends itself there where a call before it failed.
const PROGRAM = `
import { createCipheriv, createDecipheriv, getCipherInfo, webcrypto } from "node:crypto";
const say = (...values) => process.stdout.write(values.join(" ") + "\\n");
const failure = (action) => { try { return action(); } catch ({ name, code, message }) { return [name, code, message]; } };
const [key, start, block] = [Buffer.alloc(32, 7), Buffer.alloc(12, 9), Buffer.alloc(16)];
const { subtle } = webcrypto;
const web = await subtle.importKey("jwk", { kty: "oct", k: key.toString("base64url") }, "AES-GCM", true, ["encrypt", "decrypt"]);
const text = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: start }, web, Buffer.from("hello")));
say("web", Buffer.from(text).toString("hex"));
text[0] ^= 1;
await subtle.decrypt({ name: "AES-GCM", iv: start }, web, text).catch(({ name, message }) => say(name, message));
for (const name of ["aes-256-gcm", "aes-256-ccm", "aes-256-ocb", "chacha20-poly1305"]) {
  const options = { authTagLength: 16 };
  const seal = createCipheriv(name, key, start, options).setAAD(Buffer.from("head"), { plaintextLength: 12 });
  const text = seal.update("hello, world", "utf8", "hex") + seal.final("hex");
  const open = () => createDecipheriv(name, key, start, options).setAAD(Buffer.from("head"), { plaintextLength: 12 });
  const right = open().setAuthTag(seal.getAuthTag());
  say(name, text, seal.getAuthTag().toString("hex"), right.update(text, "hex", "utf8") + right.final("utf8"));
  say(failure(() => { const forged = open().setAuthTag(block); forged.update(text, "hex"); forged.final(); }));
}
say(failure(() => { const open = createDecipheriv("aes-256-cbc", key, block); open.update(block); open.final(); }));
say(failure(() => { const open = createDecipheriv("aes-256-cbc", key, block); open.update("a"); open.final(); }));
say(failure(() => { const twice = createCipheriv("aes-256-cbc", key, block); twice.final(); twice.final(); }));
say(failure(() => createCipheriv("aes-256-cbc", key, start)), failure(() => createCipheriv("aes-256-cbc", block, block)));
say(failure(() => createCipheriv("nope", key, start)), failure(() => createCipheriv("aes-256-ccm", key, start)));
say(failure(() => createCipheriv("aes-256-gcm", key, start, { authTagLength: 3 })));
const known = getCipherInfo("AES-256-GCM", { ivLength: 5 });
say(JSON.stringify(known, ["mode", "name", "nid", "ivLength", "keyLength"]), getCipherInfo("aes-256-cbc", { keyLength: 5 }));
const stream = createCipheriv("des3", key.subarray(0, 24), Buffer.alloc(8));
stream.on("readable", () => { const bytes = stream.read(); if (bytes) say("stream", bytes.toString("hex")); });
stream.end("some text");
`;

it("#10709 a WASI command encrypts as Node does", { timeout: 900_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(wasi.lines).toEqual(node.lines);
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});

it("#10709 a program that only hashes holds no cipher", () => {
  const bindingsOf = (member: string) => {
    const uses = new Map([["crypto", new Set([member])]]);
    return shippedFiles(SHIPPED_LIBRARY, uses, () => false).bindings.map(({ name }) => name);
  };
  expect(bindingsOf("createCipheriv")).toEqual(expect.arrayContaining(["crypto/ciphers", "cryptography/aes"]));
  const held = bindingsOf("createHash");
  expect(held).toContain("crypto/hashes");
  expect(held.filter((name) => /^crypto\/cipher|cryptography\/(aes|gcm|ccm|ocb)/.test(name))).toEqual([]);
});
