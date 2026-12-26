// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The global `crypto` (Web Cryptography API): (#9387) random values and UUIDs of the host's secure generator, and
 * (#9351) `crypto.subtle` for digests and HMAC, where another algorithm is an error that names it.
 */
import type { MakeHasher } from "../digests/block-hasher.js";
import { hashOf, Hmac } from "../digests/hmac.js";
import { sha1 } from "../digests/sha1.js";
import { sha256 } from "../digests/sha256.js";
import { DOMException } from "./dom-exception.js";
import { argumentCount, bytesOf, defineClass, defineGlobal, isObject, OWN } from "./values.js";

/** The most bytes that one call of `getRandomValues` fills. */
const RANDOM_BYTES = 65536;

/** `RANDOM_CALL` of `shared/contracts/host-random.ts`: 32 random bits. */
function __js2b_random_bits(): number {
  return 0;
}

/** The bits, or an error where no host answers any: anything else would turn into guessable bytes. */
function randomBits(): number {
  const bits = __js2b_random_bits();
  if (Number.isInteger(bits) && bits >= 0 && bits < 2 ** 32) return bits;
  throw new Error("The host has no secure random numbers");
}

/** The name of a typed array's class, whatever the program made of its prototype; undefined for any other value. */
const kindOf = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype) as object,
  Symbol.toStringTag,
)!.get!;

const isIntegerArray = (value: unknown): value is Uint8Array =>
  /^(Uint|Int|BigInt|BigUint)\d+(Clamped)?Array$/.test(`${kindOf.call(value)}`);

/** Whether both hold the same bytes, in a time that does not tell where they differ. */
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}

const hexText = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

type Algorithm = string | { readonly name: string; readonly hash?: Algorithm };

const nameOf = (algorithm: Algorithm): string => `${isObject(algorithm) ? algorithm.name : algorithm}`.toUpperCase();

const notSupported = (name: string): DOMException =>
  new DOMException(`Unrecognized algorithm name: js2 has no ${name}`, "NotSupportedError");

interface Digest {
  readonly name: string;
  readonly make: MakeHasher;
}

const DIGESTS: readonly Digest[] = [
  { name: "SHA-1", make: sha1 },
  { name: "SHA-256", make: sha256 },
];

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
    const code = Hmac.of(key.#digest.make, key.#secret);
    code.update(dataOf(data));
    return code.finish();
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
    return hashOf(digestOf(algorithm).make, dataOf(data)).buffer;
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

  /** Private, so that a call without its `Crypto` is a TypeError. */
  #fill(bytes: Uint8Array): void {
    let bits = 0;
    for (let index = 0; index < bytes.length; index++) {
      bits = index % 4 === 0 ? randomBits() : bits >>> 8;
      bytes[index] = bits;
    }
  }

  getRandomValues<View extends ArrayBufferView>(array: View): View {
    argumentCount(arguments, 1, 'The "typedArray" argument must be specified');
    if (!isIntegerArray(array))
      throw new DOMException("The data argument must be an integer-type TypedArray", "TypeMismatchError");
    if (array.byteLength > RANDOM_BYTES)
      throw new DOMException(`The requested length exceeds ${RANDOM_BYTES} bytes`, "QuotaExceededError");
    this.#fill(bytesOf(array)!);
    return array;
  }

  /** A UUID of version 4 (RFC 9562 §5.4). */
  randomUUID(): string {
    const bytes = new Uint8Array(16);
    this.#fill(bytes);
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    return hexText(bytes).replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
  }
}

defineClass(CryptoKey);
defineClass(SubtleCrypto);
defineClass(Crypto);
defineGlobal("crypto", new Crypto(OWN));
