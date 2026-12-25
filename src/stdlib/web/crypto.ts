// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9351) `crypto.subtle` (Web Cryptography API §14) for digests and HMAC. Random numbers and ciphers are not there: a
 * program that asks for one gets an error that names it.
 */
import { DIGESTS, type Digest, equalBytes, hmac } from "./digests.js";
import { DOMException } from "./dom-exception.js";
import { bytesOf, defineClass, defineGlobal, isObject, OWN } from "./values.js";

type Algorithm = string | { readonly name: string; readonly hash?: Algorithm };

const nameOf = (algorithm: Algorithm): string => `${isObject(algorithm) ? algorithm.name : algorithm}`.toUpperCase();

const notSupported = (name: string): DOMException =>
  new DOMException(`Unrecognized algorithm name: js2 has no ${name}`, "NotSupportedError");

function digestOf(algorithm: Algorithm): Digest {
  const wanted = nameOf(algorithm);
  const found = DIGESTS.find(({ name }) => name === wanted);
  if (found) return found;
  throw notSupported(wanted);
}

function requireHmac(algorithm: Algorithm): void {
  if (nameOf(algorithm) !== "HMAC") throw notSupported(nameOf(algorithm));
}

function dataOf(value: unknown): Uint8Array<ArrayBuffer> {
  const bytes = bytesOf(value);
  if (bytes) return bytes;
  throw new TypeError("The data must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.");
}

class CryptoKey {
  readonly #secret: Uint8Array<ArrayBuffer>;
  readonly #digest: Digest;
  readonly #isExtractable: boolean;
  readonly #usages: readonly string[];

  constructor(
    key: symbol,
    secret: Uint8Array<ArrayBuffer>,
    digest: Digest,
    isExtractable: boolean,
    usages: readonly string[],
  ) {
    if (key !== OWN) throw new TypeError("Illegal constructor");
    this.#secret = secret;
    this.#digest = digest;
    this.#isExtractable = isExtractable;
    this.#usages = usages;
  }

  get type(): string {
    return "secret";
  }

  get extractable(): boolean {
    return this.#isExtractable;
  }

  get algorithm(): object {
    return { name: "HMAC", length: this.#secret.length * 8, hash: { name: this.#digest.name } };
  }

  get usages(): string[] {
    return [...this.#usages];
  }

  static mac(key: CryptoKey, usage: string, data: unknown): Uint8Array<ArrayBuffer> {
    if (!key.#usages.includes(usage))
      throw new DOMException(`Unable to use this key to ${usage}`, "InvalidAccessError");
    return hmac(key.#digest, key.#secret, dataOf(data));
  }

  static secretOf(key: CryptoKey): Uint8Array<ArrayBuffer> {
    if (!key.#isExtractable) throw new DOMException("key is not extractable", "InvalidAccessError");
    return key.#secret.slice();
  }
}

const { mac, secretOf } = CryptoKey;
Reflect.deleteProperty(CryptoKey, "mac");
Reflect.deleteProperty(CryptoKey, "secretOf");

class SubtleCrypto {
  constructor(key?: symbol) {
    if (key !== OWN) throw new TypeError("Illegal constructor");
  }

  async digest(algorithm: Algorithm, data: unknown): Promise<ArrayBuffer> {
    return digestOf(algorithm).hash(dataOf(data)).buffer;
  }

  async importKey(
    format: string,
    keyData: unknown,
    algorithm: Algorithm,
    extractable: boolean,
    keyUsages: Iterable<string>,
  ): Promise<CryptoKey> {
    requireHmac(algorithm);
    if (format !== "raw")
      throw new DOMException(`Unable to import HMAC key with format ${format}`, "NotSupportedError");
    const usages = [...keyUsages];
    if (usages.some((usage) => usage !== "sign" && usage !== "verify"))
      throw new DOMException("Unsupported key usage for an HMAC key", "SyntaxError");
    if (usages.length === 0)
      throw new DOMException("Usages cannot be empty when importing a secret key.", "SyntaxError");
    const secret = dataOf(keyData).slice();
    if (secret.length === 0) throw new DOMException("Zero-length key is not supported", "DataError");
    return new CryptoKey(OWN, secret, digestOf((algorithm as { hash: Algorithm }).hash), Boolean(extractable), usages);
  }

  async exportKey(format: string, key: CryptoKey): Promise<ArrayBuffer> {
    if (format !== "raw")
      throw new DOMException(`Unable to export HMAC key with format ${format}`, "NotSupportedError");
    return secretOf(key).buffer;
  }

  async sign(algorithm: Algorithm, key: CryptoKey, data: unknown): Promise<ArrayBuffer> {
    requireHmac(algorithm);
    return mac(key, "sign", data).buffer;
  }

  async verify(algorithm: Algorithm, key: CryptoKey, signature: unknown, data: unknown): Promise<boolean> {
    requireHmac(algorithm);
    return equalBytes(mac(key, "verify", data), dataOf(signature));
  }
}

class Crypto {
  readonly #subtle = new SubtleCrypto(OWN);

  constructor(key?: symbol) {
    if (key !== OWN) throw new TypeError("Illegal constructor");
  }

  get subtle(): SubtleCrypto {
    return this.#subtle;
  }

  getRandomValues(): never {
    throw notSupported("source of random numbers yet (crypto.getRandomValues)");
  }

  randomUUID(): never {
    throw notSupported("source of random numbers yet (crypto.randomUUID)");
  }
}

defineClass(CryptoKey);
defineClass(SubtleCrypto);
defineClass(Crypto);
defineGlobal("crypto", new Crypto(OWN));
