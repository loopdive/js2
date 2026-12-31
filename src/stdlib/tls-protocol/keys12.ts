// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The keys of a connection of TLS 1.2, all from one master secret, and the end of its handshake. */
import { together } from "../cryptography/blocks.js";
import { CIPHER_CHANGE } from "./channel.js";
import type { Steps } from "./channel.js";
import { TlsFailure } from "./failures.js";
import { ALERT } from "./numbers.js";
import { Protection12 } from "./protection.js";
import type { Keys } from "./protection.js";
import { keyBlock, pseudorandom } from "./secrets.js";
import type { State } from "./state.js";

const [MASTER, PROOF] = [48, 12];

export class Keys12 {
  readonly #state: State;
  readonly #master: Uint8Array;
  readonly #own: Keys;
  readonly #peer: Keys;

  constructor(state: State, master: Uint8Array) {
    this.#state = state;
    this.#master = master;
    state.exportSecret = master;
    state.keylog("CLIENT_RANDOM", master);
    const [client, server] = keyBlock(state.suite, master, state.clientRandom, state.serverRandom);
    [this.#own, this.#peer] = state.isServer ? [server, client] : [client, server];
  }

  sayDone(): void {
    const { channel, suite, isServer } = this.#state;
    channel.sayCipherChange();
    channel.writeUnder(new Protection12(suite, this.#own));
    this.#state.sayFinished(this.#proof(isServer));
  }
  *hearDone(): Steps {
    const { channel, suite, isServer } = this.#state;
    yield* channel.expect(CIPHER_CHANGE);
    channel.readUnder(new Protection12(suite, this.#peer));
    yield* this.#state.hearFinished(this.#proof(!isServer));
  }
  #proof(isServer: boolean): Uint8Array {
    const { suite, channel } = this.#state;
    const label = `${isServer ? "server" : "client"} finished`;
    return pseudorandom(suite.hash, this.#master, label, channel.transcript.hash(), PROOF);
  }
}

/** The master secret from what both sides found, bound to all that was said where both can that. */
export function masterOf(state: State, shared: Uint8Array, isExtended: boolean): Uint8Array {
  const { suite, channel, clientRandom, serverRandom } = state;
  return isExtended
    ? pseudorandom(suite.hash, shared, "extended master secret", channel.transcript.hash(), MASTER)
    : pseudorandom(suite.hash, shared, "master secret", together([clientRandom, serverRandom]), MASTER);
}

/** The server's half of the secret, of a named group; its key signs this with what both sides drew. */
export const CURVE_BY_NAME = 3;
export const signedShare = ({ clientRandom, serverRandom }: State, share: Uint8Array): Uint8Array =>
  together([clientRandom, serverRandom, share]);

/** In the place of random bytes where a server that can TLS 1.3 takes less; so nobody between can bring that about. */
export const FALLBACK = Uint8Array.of(0x44, 0x4f, 0x57, 0x4e, 0x47, 0x52, 0x44, 1);

export const badRenegotiation = (): TlsFailure => new TlsFailure(ALERT.handshakeFailure, "renegotiation mismatch");
