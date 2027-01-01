// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The keys of a connection of TLS 1.3, which change while the handshake goes on, and later when a side wants it. */
import type { MakeHasher } from "../cryptography/block-hasher.js";
import { message } from "./messages.js";
import { MESSAGE } from "./numbers.js";
import { Protection13 } from "./protection.js";
import { Schedule, finishedCode, keysOf, labelled } from "./secrets.js";
import type { State } from "./state.js";

/** Proves with a kept secret that this hello, of which `hash` is the hash up to the proof, knows it. */
export const binderOf = (make: MakeHasher, kept: Uint8Array, hash: Uint8Array): Uint8Array =>
  finishedCode(make, new Schedule(make, kept).secret("res binder"), hash);

/** The secrets by which the client and the server send. */
type Pair = readonly [client: Uint8Array, server: Uint8Array];

export class Keys13 {
  readonly #state: State;
  readonly #schedule: Schedule;
  #own = new Uint8Array(0) as Uint8Array;
  #peer = new Uint8Array(0) as Uint8Array;
  /** Those for data, before they are in use. */
  #data: Pair | undefined;

  /** `kept` is a secret of an earlier connection. */
  constructor(state: State, kept: Uint8Array | undefined) {
    this.#state = state;
    this.#schedule = new Schedule(state.suite.hash, kept);
  }

  #pair(kind: string, label: string): Pair {
    const hash = this.#state.channel.transcript.hash();
    const pair = [this.#schedule.secret(`c ${kind} traffic`, hash), this.#schedule.secret(`s ${kind} traffic`, hash)];
    this.#state.keylog(`CLIENT_${label}`, pair[0]!);
    this.#state.keylog(`SERVER_${label}`, pair[1]!);
    return pair as unknown as Pair;
  }
  #sideOf(pair: Pair, isServer: boolean): Uint8Array {
    return pair[isServer ? 1 : 0];
  }

  /** Once the server's hello is said, and both sides found `shared`. */
  startHandshake(shared: Uint8Array): void {
    this.#schedule.mix(shared);
    const pair = this.#pair("hs", "HANDSHAKE_TRAFFIC_SECRET");
    this.#own = this.#sideOf(pair, this.#state.isServer);
    this.#peer = this.#sideOf(pair, !this.#state.isServer);
  }
  /** Once the server said that it is done. */
  prepareData(): void {
    this.#schedule.mix();
    this.#data = this.#pair("ap", "TRAFFIC_SECRET_0");
    this.#state.exportSecret = this.#schedule.secret("exp master", this.#state.channel.transcript.hash());
    this.#state.keylog("EXPORTER_SECRET", this.#state.exportSecret);
  }
  writeData(): void {
    this.#own = this.#sideOf(this.#data!, this.#state.isServer);
    this.write();
  }
  readData(): void {
    this.#peer = this.#sideOf(this.#data!, !this.#state.isServer);
    this.read();
  }

  write(): void {
    this.#state.channel.writeUnder(this.#protection(this.#own));
  }
  read(takesOpenAlert = false): void {
    this.#state.channel.readUnder(this.#protection(this.#peer, takesOpenAlert));
  }
  #protection(secret: Uint8Array, takesOpenAlert = false): Protection13 {
    return new Protection13(this.#state.suite, keysOf(this.#state.suite, secret), takesOpenAlert);
  }

  /** What proves at this point that a side is done. */
  ownFinished(): Uint8Array {
    return this.#finished(this.#own);
  }
  peerFinished(): Uint8Array {
    return this.#finished(this.#peer);
  }
  #finished(secret: Uint8Array): Uint8Array {
    return finishedCode(this.#state.suite.hash, secret, this.#state.channel.transcript.hash());
  }

  /** Once both sides are done: gives the secret for a later connection, by the number of its ticket. */
  secretsForLater(): (nonce: Uint8Array) => Uint8Array {
    const { hash } = this.#state.suite;
    const secret = this.#schedule.secret("res master", this.#state.channel.transcript.hash());
    return (nonce) => labelled(hash, secret, "resumption", nonce);
  }

  /** The other side changed its key, and may want the same of this one: one answer is enough for many such wishes. */
  updatePeer(wantsAnswer: boolean): void {
    this.#peer = this.#nextOf(this.#peer);
    this.read();
    if (wantsAnswer) this.#state.channel.beforeData = () => this.#updateOwn();
  }
  #updateOwn(): void {
    this.#state.channel.sayAside(message(MESSAGE.keyUpdate, Uint8Array.of(0)));
    this.#own = this.#nextOf(this.#own);
    this.write();
  }
  #nextOf(secret: Uint8Array): Uint8Array {
    return labelled(this.#state.suite.hash, secret, "traffic upd", new Uint8Array(0));
  }
}
