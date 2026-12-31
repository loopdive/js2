// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The sets of ciphers and hash functions that both sides choose one of. */
import { Aes } from "../cryptography/aes.js";
import type { MakeHasher } from "../cryptography/block-hasher.js";
import { chaCha20Poly1305 } from "../cryptography/chacha.js";
import { gcmUnder } from "../cryptography/gcm.js";
import type { SealedStream } from "../cryptography/sealed-stream.js";
import { sha256 } from "../cryptography/sha256.js";
import { sha384 } from "../cryptography/sha512.js";
import { TLS12, TLS13 } from "./numbers.js";

interface Cipher {
  readonly keySize: number;
  /** How many bytes of the nonce stand in front of each record in TLS 1.2; the key gives the others. */
  readonly openNonce: number;
  /** Makes what turns a record under `key`, given its nonce. */
  readonly under: (key: Uint8Array) => (encrypts: boolean, nonce: Uint8Array) => SealedStream;
}

export interface Suite {
  readonly number: number;
  /** By the IANA. */
  readonly standardName: string;
  /** By OpenSSL. */
  readonly name: string;
  readonly version: number;
  readonly cipher: Cipher;
  readonly hash: MakeHasher;
  /** The type of the key in the server's certificate, where the suite says it. */
  readonly signer?: "rsa" | "ecdsa";
}

const aes = (keySize: number): Cipher => ({
  keySize,
  openNonce: 8,
  under: (key) => gcmUnder(new Aes(key)),
});
const [AES128, AES256] = [aes(16), aes(32)];
const CHACHA: Cipher = {
  keySize: 32,
  openNonce: 0,
  under: (key) => (encrypts, nonce) => chaCha20Poly1305(key, encrypts, nonce),
};

const both = (number: number, name: string, cipher: Cipher, hash: MakeHasher): Suite => ({
  number,
  standardName: name,
  name,
  version: TLS13,
  cipher,
  hash,
});
const older = (
  number: number,
  signer: "rsa" | "ecdsa",
  [standard, name]: [string, string],
  cipher: Cipher,
  hash: MakeHasher,
): Suite => ({
  number,
  standardName: `TLS_ECDHE_${signer.toUpperCase()}_WITH_${standard}`,
  name: `ECDHE-${signer.toUpperCase()}-${name}`,
  version: TLS12,
  cipher,
  hash,
  signer,
});
const GCM128: [string, string] = ["AES_128_GCM_SHA256", "AES128-GCM-SHA256"];
const GCM256: [string, string] = ["AES_256_GCM_SHA384", "AES256-GCM-SHA384"];
const POLY1305: [string, string] = ["CHACHA20_POLY1305_SHA256", "CHACHA20-POLY1305"];

/** In the order of OpenSSL. */
export const SUITES: readonly Suite[] = [
  both(0x1302, "TLS_AES_256_GCM_SHA384", AES256, sha384),
  both(0x1303, "TLS_CHACHA20_POLY1305_SHA256", CHACHA, sha256),
  both(0x1301, "TLS_AES_128_GCM_SHA256", AES128, sha256),
  older(0xc02c, "ecdsa", GCM256, AES256, sha384),
  older(0xc030, "rsa", GCM256, AES256, sha384),
  older(0xcca9, "ecdsa", POLY1305, CHACHA, sha256),
  older(0xcca8, "rsa", POLY1305, CHACHA, sha256),
  older(0xc02b, "ecdsa", GCM128, AES128, sha256),
  older(0xc02f, "rsa", GCM128, AES128, sha256),
];
