// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a client offers in its hello, and which answers fit that. */
import { equalBytes } from "../cryptography/equal-bytes.js";
import { fillRandomly } from "../cryptography/random.js";
import type { Extension, Extensions } from "./extensions.js";
import {
  FIRST_HANDSHAKE,
  numberList,
  protocolList,
  readExtension,
  readProtocols,
  serverName,
  writeShare,
} from "./extensions.js";
import { TlsFailure } from "./failures.js";
import type { OwnShare } from "./groups.js";
import { shareIn } from "./groups.js";
import { binderOf } from "./keys13.js";
import type { Message, ServerHello } from "./messages.js";
import { STATUS_WISH, writeClientHello } from "./messages.js";
import { ALERT, EXTENSION, TLS12, TLS13 } from "./numbers.js";
import type { Session } from "./sessions.js";
import { isFresh } from "./sessions.js";
import type { State } from "./state.js";
import type { Suite } from "./suites.js";
import { number, vector } from "./wire.js";

/** Both sides find a new secret even where they have one from before. */
export const WITH_NEW_SECRET = 1;

const NOTHING = new Uint8Array(0);

/** The extensions that each message of a server may hold. */
export const HOLDS = {
  retry: [EXTENSION.versions, EXTENSION.keyShare, EXTENSION.cookie],
  hello13: [EXTENSION.versions, EXTENSION.keyShare, EXTENSION.sharedKey],
  encrypted: [EXTENSION.serverName, EXTENSION.groups, EXTENSION.protocols],
  hello12: [
    ...[EXTENSION.serverName, EXTENSION.status, EXTENSION.groups, EXTENSION.pointFormats, EXTENSION.protocols],
    ...[EXTENSION.extendedSecret, EXTENSION.ticket, EXTENSION.renegotiation],
  ],
} as const;

export class Offer {
  readonly suites: readonly Suite[];
  readonly sessionId: Uint8Array;
  /** What the client kept, where that may still do. */
  session: Session | undefined;
  share: OwnShare | undefined;
  /** The kinds of extensions that the server may answer; a cookie comes unasked. */
  readonly kinds = new Set<number>([EXTENSION.cookie]);
  readonly #state: State;
  readonly #startedAt: number;

  constructor(state: State) {
    this.#state = state;
    const { settings, host } = state;
    this.#startedAt = host.now();
    fillRandomly(state.clientRandom);
    this.suites = settings.suites.filter(({ version }) => version >= settings.oldest && version <= settings.newest);
    const { session } = settings;
    const isUsable = session !== undefined && isFresh(session, this.#startedAt);
    if (isUsable && this.suites.some((suite) => suite.number === session.suite)) this.session = session;
    if (settings.newest === TLS13) this.share = shareIn(settings.groups[0]!);
    // Old machines between both sides want to see one.
    this.sessionId =
      this.session?.version === TLS12
        ? this.session.id
        : settings.newest === TLS13
          ? fillRandomly(new Uint8Array(32))
          : NOTHING;
  }

  /** `added` are the extensions that a server asked for. */
  hello(added: readonly Extension[] = []): Message {
    const extensions = [...this.#extensions(), ...added];
    for (const [kind] of extensions) this.kinds.add(kind);
    const { session } = this;
    if (session?.version !== TLS13) return this.#write(extensions);
    this.kinds.add(EXTENSION.sharedKey);
    const { hash } = this.keptSuite!;
    // Must be the last, as it proves all in front of it.
    const helloWith = (binder: Uint8Array) => this.#write([...extensions, this.#keptSecret(session, binder)]);
    const { bytes } = helloWith(new Uint8Array(hash().size));
    const proven = bytes.subarray(0, -(2 + 1 + hash().size));
    return helloWith(binderOf(hash, session.secret, this.#state.channel.transcript.hashWith(hash, proven)));
  }
  /** That of the session. */
  get keptSuite(): Suite | undefined {
    return this.suites.find(({ number }) => number === this.session?.suite);
  }
  /** TLS 1.3 sends the client's back. */
  checkSessionId({ sessionId }: ServerHello): void {
    if (!equalBytes(sessionId, this.sessionId)) throw new TlsFailure(ALERT.illegalParameter, "invalid session id");
  }
  #write(extensions: readonly Extension[]): Message {
    const suites = this.suites.map((suite) => suite.number);
    return writeClientHello({ random: this.#state.clientRandom, sessionId: this.sessionId, suites }, extensions);
  }
  #keptSecret({ ticket, madeAt, ageOffset }: Session, binder: Uint8Array): Extension {
    const age = (this.#startedAt - madeAt + ageOffset) % 2 ** 32;
    return [
      EXTENSION.sharedKey,
      new Uint8Array([...vector(2, vector(2, ticket), number(age, 4)), ...vector(2, vector(1, binder))]),
    ];
  }
  #extensions(): Extension[] {
    const { settings } = this.#state;
    const extensions: Extension[] = [];
    if (settings.serverName !== undefined) extensions.push(serverName(settings.serverName));
    if (settings.oldest <= TLS12)
      extensions.push([EXTENSION.extendedSecret, NOTHING], FIRST_HANDSHAKE, [
        EXTENSION.pointFormats,
        vector(1, number(0, 1)),
      ]);
    extensions.push(numberList(EXTENSION.groups, settings.groups), numberList(EXTENSION.schemes, settings.schemes));
    if (settings.usesTickets && settings.oldest <= TLS12)
      extensions.push([EXTENSION.ticket, this.session?.version === TLS12 ? this.session.ticket : NOTHING]);
    if (settings.asksForStatus) extensions.push(STATUS_WISH);
    if (settings.protocols.length > 0) extensions.push(protocolList(settings.protocols));
    if (this.share === undefined) return extensions;
    const versions = settings.oldest === TLS13 ? [TLS13] : [TLS13, TLS12];
    extensions.push(
      [EXTENSION.versions, vector(1, ...versions.map((version) => number(version, 2)))],
      [EXTENSION.sharedKeyModes, vector(1, number(WITH_NEW_SECRET, 1))],
      [EXTENSION.keyShare, vector(2, writeShare(this.share))],
    );
    return extensions;
  }
}

/** Fails where the server answers what the client did not ask, or what has no place in this message. */
export function checkAnswer(offer: Offer, extensions: Extensions, held: readonly number[]): void {
  for (const kind of extensions.keys()) {
    if (!offer.kinds.has(kind)) throw new TlsFailure(ALERT.unsupportedExtension, "unsolicited extension");
    if (!held.includes(kind)) throw new TlsFailure(ALERT.illegalParameter, "bad extension");
  }
}

/** Takes the protocol that the server chose. */
export function heardProtocol(state: State, extensions: Extensions): void {
  const [protocol, ...others] = readExtension(extensions, EXTENSION.protocols, readProtocols) ?? [];
  if (protocol === undefined) return;
  if (others.length > 0 || !state.settings.protocols.some((one) => equalBytes(one, protocol)))
    throw new TlsFailure(ALERT.illegalParameter, "bad extension");
  state.protocol = protocol;
}
