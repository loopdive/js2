// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a client offers in its hello, and which answers fit that. */
import { equalBytes } from "../cryptography/equal-bytes.js";
import { fillRandomly } from "../cryptography/random.js";
import type { Extension, Extensions } from "./extensions.js";
import { numberList, protocolList, readExtension, readProtocols, serverName, writeShare } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import type { OwnShare } from "./groups.js";
import { shareIn } from "./groups.js";
import { binderOf } from "./keys13.js";
import type { Message } from "./messages.js";
import { STATUS_WISH, writeClientHello } from "./messages.js";
import { ALERT, EXTENSION, TLS12, TLS13 } from "./numbers.js";
import type { Session } from "./sessions.js";
import { isFresh } from "./sessions.js";
import type { State } from "./state.js";
import type { Suite } from "./suites.js";
import { SUITES } from "./suites.js";
import { number, vector } from "./wire.js";

/** Both sides find a new secret even where they have one from before. */
export const WITH_NEW_SECRET = 1;

const NOTHING = new Uint8Array(0);

export class Offer {
  readonly suites: readonly Suite[];
  readonly sessionId: Uint8Array;
  /** What the client kept, where that may still do. */
  session: Session | undefined;
  share: OwnShare | undefined;
  /** The kinds of extensions that the server may answer. */
  readonly kinds = new Set<number>();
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
    const kept = this.session?.version === TLS13 ? this.session : undefined;
    const suite = SUITES.find((one) => one.number === kept?.suite);
    // Must be the last, as it proves all in front of it.
    if (kept && suite) extensions.push(this.#keptSecret(kept, new Uint8Array(suite.hash().size)));
    for (const [kind] of extensions) this.kinds.add(kind);
    const hello = this.#write(extensions);
    if (!kept || !suite) return hello;
    const proven = hello.bytes.subarray(0, -(2 + 1 + suite.hash().size));
    const hash = this.#state.channel.transcript.hashWith(suite.hash, proven);
    extensions[extensions.length - 1] = this.#keptSecret(kept, binderOf(suite.hash, kept.secret, hash));
    return this.#write(extensions);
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
      extensions.push(
        [EXTENSION.extendedSecret, NOTHING],
        [EXTENSION.renegotiation, vector(1)],
        [EXTENSION.pointFormats, vector(1, number(0, 1))],
      );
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

/** Fails where the server answers what the client did not ask; else takes the protocol that it chose. */
export function heardProtocol(state: State, offer: Offer, extensions: Extensions): void {
  for (const kind of extensions.keys())
    if (!offer.kinds.has(kind)) throw new TlsFailure(ALERT.unsupportedExtension, "unsolicited extension");
  const [protocol] = readExtension(extensions, EXTENSION.protocols, readProtocols) ?? [];
  if (protocol === undefined) return;
  if (!state.settings.protocols.some((one) => equalBytes(one, protocol)))
    throw new TlsFailure(ALERT.illegalParameter, "bad extension");
  state.protocol = protocol;
}
