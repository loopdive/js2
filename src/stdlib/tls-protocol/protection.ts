// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Records under a key: each has the number of its place in the nonce, so that none can be left out or come twice. */
import { together, xorInto } from "../cryptography/blocks.js";
import { equalBytes } from "../cryptography/equal-bytes.js";
import { TlsFailure } from "./failures.js";
import { ALERT, CONTENT, TLS12 } from "./numbers.js";
import type { Suite } from "./suites.js";
import { number } from "./wire.js";

/** Every cipher here has them of this size. */
export const [NONCE, TAG] = [12, 16];

/** The secret parts of one direction. */
export interface Keys {
  readonly key: Uint8Array;
  readonly start: Uint8Array;
}

export interface Protection {
  /** The kind that the record shows, and its contents under the key. */
  seal(kind: number, bytes: Uint8Array): [kind: number, bytes: Uint8Array];
  open(kind: number, bytes: Uint8Array): [kind: number, bytes: Uint8Array];
}

/** Before there is a key. */
export const OPEN: Protection = { seal: (kind, bytes) => [kind, bytes], open: (kind, bytes) => [kind, bytes] };

const badRecord = (): TlsFailure => new TlsFailure(ALERT.badRecord, "decryption failed or bad record mac");

abstract class Sealed {
  readonly #turner: ReturnType<Suite["cipher"]["under"]>;
  readonly #start: Uint8Array;
  #count = 0;
  constructor(suite: Suite, { key, start }: Keys) {
    this.#turner = suite.cipher.under(key);
    this.#start = start;
  }
  /** The place of the next record. */
  protected place(): Uint8Array {
    return number(this.#count++, 8);
  }
  /** The nonce of the record at `place`. */
  protected nonceAt(place: Uint8Array): Uint8Array {
    const nonce = new Uint8Array(NONCE);
    nonce.set(this.#start);
    xorInto(nonce, NONCE - place.length, place);
    return nonce;
  }
  protected sealed(nonce: Uint8Array, data: Uint8Array, bytes: Uint8Array): Uint8Array {
    const stream = this.#turner(true, nonce);
    const sealed = new Uint8Array(bytes.length + TAG);
    sealed.set(bytes);
    stream.addData(data);
    stream.turn(sealed.subarray(0, bytes.length));
    sealed.set(stream.tag(), bytes.length);
    return sealed;
  }
  protected opened(nonce: Uint8Array, data: Uint8Array, bytes: Uint8Array): Uint8Array {
    if (bytes.length < TAG) throw badRecord();
    const stream = this.#turner(false, nonce);
    const opened = bytes.slice(0, -TAG);
    stream.addData(data);
    stream.turn(opened);
    if (!equalBytes(stream.tag(), bytes.subarray(-TAG))) throw badRecord();
    return opened;
  }
}

/** TLS 1.3 hides what kind of record it is behind the contents. */
export class Protection13 extends Sealed implements Protection {
  /** Whether an alert may still come without a key: a client that dislikes the certificate has none yet. */
  #takesOpenAlert: boolean;
  constructor(suite: Suite, keys: Keys, takesOpenAlert: boolean) {
    super(suite, keys);
    this.#takesOpenAlert = takesOpenAlert;
  }
  seal(kind: number, bytes: Uint8Array): [number, Uint8Array] {
    const inner = together([bytes, Uint8Array.of(kind)]);
    const data = recordHeader(CONTENT.data, inner.length + TAG);
    return [CONTENT.data, this.sealed(this.nonceAt(this.place()), data, inner)];
  }
  open(kind: number, bytes: Uint8Array): [number, Uint8Array] {
    // One that says nothing, for old machines between both sides.
    if (kind === CONTENT.cipherChange || (kind === CONTENT.alert && this.#takesOpenAlert)) return [kind, bytes];
    this.#takesOpenAlert = false;
    if (kind !== CONTENT.data) throw new TlsFailure(ALERT.unexpectedMessage, "unexpected message");
    const inner = this.opened(this.nonceAt(this.place()), recordHeader(kind, bytes.length), bytes);
    let end = inner.length - 1;
    // Zeros may hide how long the contents are.
    while (end >= 0 && inner[end] === 0) end--;
    if (end < 0) throw new TlsFailure(ALERT.unexpectedMessage, "bad record type");
    return [inner[end]!, inner.subarray(0, end)];
  }
}

export class Protection12 extends Sealed implements Protection {
  readonly #openNonce: number;
  constructor(suite: Suite, keys: Keys) {
    super(suite, keys);
    this.#openNonce = suite.cipher.openNonce;
  }
  seal(kind: number, bytes: Uint8Array): [number, Uint8Array] {
    const place = this.place();
    const sealed = this.sealed(this.nonceAt(place), dataOf(place, kind, bytes.length), bytes);
    return [kind, together([place.subarray(0, this.#openNonce), sealed])];
  }
  open(kind: number, bytes: Uint8Array): [number, Uint8Array] {
    const [size, place] = [this.#openNonce, this.place()];
    if (bytes.length < size + TAG) throw badRecord();
    const nonce = this.nonceAt(size > 0 ? bytes.subarray(0, size) : place);
    const data = dataOf(place, kind, bytes.length - size - TAG);
    return [kind, this.opened(nonce, data, bytes.subarray(size))];
  }
}

/** Every record says that it is one of TLS 1.2. */
export const recordHeader = (kind: number, length: number): Uint8Array =>
  together([Uint8Array.of(kind), number(TLS12, 2), number(length, 2)]);
const dataOf = (place: Uint8Array, kind: number, length: number): Uint8Array =>
  together([place, recordHeader(kind, length)]);
