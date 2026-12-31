// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The records of a connection, and the messages of the handshake in them. */
import { ByteQueue } from "../bytes/byte-queue.js";
import { together } from "../cryptography/blocks.js";
import type { Message } from "./messages.js";
import { TlsFailure, heardAlert } from "./failures.js";
import { ALERT, CONTENT, MESSAGE, TLS13 } from "./numbers.js";
import type { Protection } from "./protection.js";
import { OPEN, recordHeader } from "./protection.js";
import { Transcript } from "./transcript.js";
import { WireReader } from "./wire.js";

/** What a handshake waits for: a message, or what the program still has to do. */
export type Wait = "message" | (() => boolean);
export type Steps<Result = void> = Generator<Wait, Result, void>;

const HEADER = 5;
const LONGEST = 2 ** 14;
/** So much longer may a record be that is under a key. */
const [MORE, MORE_IN_13] = [2048, 256];
const LONGEST_MESSAGE = 2 ** 18;
const LONGEST_CERTIFICATES = 100 * 1024;
/** So many messages may come after the handshake with no data between them. */
const MOST_ASIDE = 32;
/** Stands among the messages where the other side says that from now on it uses its key (TLS 1.2). */
export const CIPHER_CHANGE = -1;
const WARNING = 1;
const FATAL = 2;

interface Header {
  readonly kind: number;
  readonly length: number;
}

/** What came from the other side. */
export interface Arrivals {
  data(bytes: Uint8Array): void;
  /** Nothing follows. */
  end(): void;
}

const unexpected = (): TlsFailure => new TlsFailure(ALERT.unexpectedMessage, "unexpected message");

/** Puts together the messages of the handshake, which may stand in many records, or many in one. */
class Messages {
  readonly #bytes = new ByteQueue();
  #start: Uint8Array | undefined;

  /** Whether a message has begun and not ended. */
  get isInside(): boolean {
    return this.#start !== undefined || this.#bytes.size > 0;
  }
  add(bytes: Uint8Array): void {
    this.#bytes.add(bytes);
  }
  /** The next one that is whole. */
  take(): Message | undefined {
    if (this.#start === undefined) {
      if (this.#bytes.size < 4) return undefined;
      this.#start = this.#bytes.take(4);
    }
    const reader = new WireReader(this.#start);
    const [kind, length] = [reader.number(1), reader.number(3)];
    if (length > (kind === MESSAGE.certificate ? LONGEST_CERTIFICATES : LONGEST_MESSAGE))
      throw new TlsFailure(ALERT.illegalParameter, "excessive message size");
    if (this.#bytes.size < length) return undefined;
    const bytes = together([this.#start, this.#bytes.take(length)]);
    this.#start = undefined;
    return { kind, body: bytes.subarray(4), bytes };
  }
}

export class Channel {
  readonly transcript = new Transcript();
  /** 0 before both sides chose one. */
  version = 0;
  takesData = false;
  /** So many bytes stand in a record at most. */
  longest = LONGEST;
  readonly #arrivals: Arrivals;
  readonly #input = new ByteQueue();
  #header: Header | undefined;
  #messages: Message[] = [];
  readonly #parts = new Messages();
  /** How many messages came since the last data. */
  #aside = 0;
  /** What this side must say before its next data. */
  beforeData: (() => void) | undefined;
  #output: Uint8Array[] = [];
  #incoming: Protection = OPEN;
  #outgoing: Protection = OPEN;
  #hasEnded = false;
  #saidCipherChange = false;

  constructor(arrivals: Arrivals) {
    this.#arrivals = arrivals;
  }

  // What goes out.

  get outputSize(): number {
    return this.#output.reduce((sum, { length }) => sum + length, 0);
  }
  /** What must be sent, since the last call. */
  takeOutput(): Uint8Array[] {
    const output = this.#output;
    this.#output = [];
    return output;
  }
  #record(kind: number, bytes: Uint8Array): void {
    const [shown, contents] = this.#outgoing.seal(kind, bytes);
    this.#output.push(together([recordHeader(shown, contents.length), contents]));
  }
  #records(kind: number, bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at += this.longest) this.#record(kind, bytes.subarray(at, at + this.longest));
  }
  /** Messages that belong together, in as few records as they need. */
  say(...messages: readonly Message[]): void {
    for (const { bytes } of messages) this.transcript.add(bytes);
    this.sayAside(...messages);
  }
  /** Messages after the handshake, which are no part of what both sides compare. */
  sayAside(...messages: readonly Message[]): void {
    this.#records(CONTENT.handshake, together(messages.map(({ bytes }) => bytes)));
  }
  /** Each side says that once; in TLS 1.3 only so that it looks like the version before. */
  sayCipherChange(): void {
    if (this.#saidCipherChange) return;
    this.#saidCipherChange = true;
    this.#record(CONTENT.cipherChange, Uint8Array.of(1));
  }
  sayData(bytes: Uint8Array): void {
    const { beforeData } = this;
    this.beforeData = undefined;
    beforeData?.();
    this.#records(CONTENT.data, bytes);
  }
  sayAlert(alert: number): void {
    const isWarning = alert === ALERT.close || alert === ALERT.noRenegotiation || alert === ALERT.userCanceled;
    this.#record(CONTENT.alert, Uint8Array.of(isWarning ? WARNING : FATAL, alert));
  }
  writeUnder(protection: Protection): void {
    this.#outgoing = protection;
  }

  // What comes in.

  receive(bytes: Uint8Array): void {
    this.#input.add(bytes);
  }
  /** From the next record on; what came before must have ended with one. */
  readUnder(protection: Protection): void {
    if (this.#parts.isInside || this.#messages.length > 0) throw unexpected();
    this.#incoming = protection;
  }
  /** Takes in the next record, or answers false where none is whole. */
  takeRecord(): boolean {
    if (this.#hasEnded) return false;
    if (this.#header === undefined) {
      if (this.#input.size < HEADER) return false;
      this.#header = this.#readHeader(this.#input.take(HEADER));
    }
    const { kind, length } = this.#header;
    if (this.#input.size < length) return false;
    this.#header = undefined;
    const [actual, contents] = this.#incoming.open(kind, this.#input.take(length));
    if (contents.length > LONGEST) throw new TlsFailure(ALERT.recordOverflow, "data length too long");
    this.#take(actual, contents);
    return true;
  }

  #readHeader(bytes: Uint8Array): Header {
    const [kind, major, minor, length] = [bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]! * 256 + bytes[4]!];
    // Under a key the version is always the same; before that, old servers and clients say what they like.
    const isRight = major === 3 && (this.#incoming === OPEN || minor === 3);
    if (kind < CONTENT.cipherChange || kind > CONTENT.data || !isRight)
      throw new TlsFailure(ALERT.protocolVersion, "wrong version number");
    const more = this.#incoming === OPEN ? 0 : this.version === TLS13 ? MORE_IN_13 : MORE;
    if (length > LONGEST + more) throw new TlsFailure(ALERT.recordOverflow, "packet length too long");
    return { kind, length };
  }
  #take(kind: number, contents: Uint8Array): void {
    if (kind === CONTENT.handshake) {
      if (contents.length === 0) throw unexpected();
      this.#parts.add(contents);
      for (let message = this.#parts.take(); message; message = this.#parts.take()) this.#came(message);
      return;
    }
    // Nothing may stand between the parts of a message.
    if (this.#parts.isInside) throw unexpected();
    if (kind === CONTENT.alert) this.#hear(contents);
    else if (kind === CONTENT.cipherChange) this.#changeCipher(contents);
    else if (kind === CONTENT.data && this.takesData) {
      if (contents.length > 0) this.#aside = 0;
      this.#arrivals.data(contents);
    } else throw unexpected();
  }
  #came(message: Message): void {
    // Each costs more work than it cost the other side.
    if (this.takesData && ++this.#aside > MOST_ASIDE)
      throw new TlsFailure(ALERT.unexpectedMessage, "too many key updates");
    this.#messages.push(message);
  }
  #changeCipher(contents: Uint8Array): void {
    if (contents.length !== 1 || contents[0] !== 1) throw unexpected();
    // In TLS 1.3 it says nothing, and has its place in the handshake only.
    if (this.version === TLS13 && this.takesData) throw unexpected();
    if (this.version !== TLS13) this.#messages.push({ kind: CIPHER_CHANGE, body: contents, bytes: contents });
  }
  #hear(contents: Uint8Array): void {
    if (contents.length !== 2) throw new TlsFailure(ALERT.decodeError, "length mismatch");
    const [level, alert] = contents as unknown as [number, number];
    if (alert === ALERT.close) {
      this.#hasEnded = true;
      this.#arrivals.end();
    } else if (alert !== ALERT.userCanceled && (level === FATAL || this.version === TLS13)) throw heardAlert(alert);
  }

  // What a handshake asks for.

  get hasMessage(): boolean {
    return this.#messages.length > 0;
  }
  /** The next message, without a place in the transcript. */
  *next(): Steps<Message> {
    while (!this.hasMessage) yield "message";
    return this.#messages.shift()!;
  }
  /** The next message, which must be one of `kinds`. */
  *expect(...kinds: readonly number[]): Steps<Message> {
    const message = yield* this.next();
    if (!kinds.includes(message.kind)) throw unexpected();
    if (message.kind !== CIPHER_CHANGE) this.transcript.add(message.bytes);
    return message;
  }
}
