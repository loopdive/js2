// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The global `crypto` (Web Cryptography API): (#9387) random values and UUIDs of the host's secure generator, and (#9351)
 * `crypto.subtle` for digests and HMAC, where another algorithm is an error that names it.
 */
import { DIGESTS, type Digest, equalBytes, hmac } from "./digests.js";
import { DOMException } from "./dom-exception.js";
import { bytesOf, defineClass, defineGlobal, isObject, OWN } from "./values.js";

/** The most bytes that one call of `getRandomValues` fills. */
const RANDOM_BYTES = 65536;

/** `RANDOM_CALL` of `shared/contracts/host-random.ts`: 32 random bits. */
function __js2b_random_bits(): number {
  return 0;
}

const isIntegerArray = (value: unknown): value is Uint8Array =>
  ArrayBuffer.isView(value) && /^(Uint|Int|BigInt|BigUint)\d+(Clamped)?Array$/.test(kindOf(value));

/** The name of a view's class, whatever the program made of its prototype; undefined for a DataView. */
const kindOf = (view: ArrayBufferView): string =>
  `${Reflect.get(Object.getPrototypeOf(Uint8Array.prototype) as object, Symbol.toStringTag, view)}`;

function fillWithRandom(bytes: Uint8Array): void {
  let bits = 0;
  for (let index = 0; index < bytes.length; index++) {
    bits = index % 4 === 0 ? __js2b_random_bits() : bits >>> 8;
    bytes[index] = bits;
  }
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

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
    const usages = [...new Set(keyUsages)];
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

  getRandomValues<View extends ArrayBufferView>(array: View): View {
    if (!isIntegerArray(array))
      throw new DOMException("The data argument must be an integer-type TypedArray", "TypeMismatchError");
    if (array.byteLength > RANDOM_BYTES)
      throw new DOMException(`The requested length exceeds ${RANDOM_BYTES} bytes`, "QuotaExceededError");
    fillWithRandom(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    return array;
  }

  /** A UUID of version 4 (RFC 9562 §5.4). */
  randomUUID(): string {
    const bytes = new Uint8Array(16);
    fillWithRandom(bytes);
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    return hex(bytes).replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
  }
}

defineClass(CryptoKey);
defineClass(SubtleCrypto);
defineClass(Crypto);
defineGlobal("crypto", new Crypto(OWN));
