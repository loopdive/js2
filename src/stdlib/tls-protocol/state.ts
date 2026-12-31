// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What both sides know of a connection, whichever they are and whatever version they speak. */
import { together } from "../cryptography/blocks.js";
import { hexOf } from "../cryptography/der.js";
import { equalBytes } from "../cryptography/equal-bytes.js";
import { hashOf } from "../cryptography/hmac.js";
import { Channel } from "./channel.js";
import type { Steps } from "./channel.js";
import { TlsFailure } from "./failures.js";
import { message } from "./messages.js";
import { ALERT, MESSAGE, TLS13 } from "./numbers.js";
import { labelled, pseudorandom } from "./secrets.js";
import type { Session } from "./sessions.js";
import type { Host, IsReady, Settings } from "./settings.js";
import type { Suite } from "./suites.js";
import { vector } from "./wire.js";

const NOTHING = new Uint8Array(0);

/** What each session has of its own, whatever connection it comes from. */
export type OwnPart = Pick<Session, "secret" | "lifetime"> &
  Partial<Pick<Session, "isExtended" | "id" | "ticket" | "ageOffset">>;

export class State {
  readonly channel: Channel;
  readonly clientRandom = new Uint8Array(32);
  readonly serverRandom = new Uint8Array(32);
  suite!: Suite;
  /** Where both sides found their secret; 0 where they took one from before. */
  group = 0;
  protocol = new Uint8Array(0) as Uint8Array;
  serverName: string | undefined;
  /** The other side's certificates, the own one first. */
  chain: readonly Uint8Array[] = [];
  /** What the program says of them; empty where nothing speaks against them. */
  verdict = "";
  /** That certificate of this side that it showed. */
  shown: readonly Uint8Array[] = [];
  /** The schemes that both sides can. */
  sharedSchemes: readonly number[] = [];
  isResumed = false;
  /** Whether the client asked for the status of the certificate, and in TLS 1.2 whether the server tells it. */
  isStatusWanted = false;
  isDone = false;
  /** What each side sent last in the handshake, by which others can bind to this connection. */
  ownFinished = new Uint8Array(0) as Uint8Array;
  peerFinished = new Uint8Array(0) as Uint8Array;
  session: Session | undefined;
  /** In TLS 1.3 the secret for `exportKeys`, before that the master secret. */
  exportSecret = new Uint8Array(0) as Uint8Array;
  readonly settings: Settings;
  readonly host: Host;
  readonly isServer: boolean;

  constructor(isServer: boolean, settings: Settings, host: Host) {
    this.isServer = isServer;
    this.settings = settings;
    this.host = host;
    this.channel = new Channel(host);
  }

  keylog(label: string, secret: Uint8Array): void {
    this.host.keylog(`${label} ${hexOf(this.clientRandom)} ${hexOf(secret)}`);
  }
  /** Says that this side is done, with `code` as the proof. */
  sayFinished(code: Uint8Array): void {
    this.ownFinished = code;
    this.channel.say(message(MESSAGE.finished, code));
  }
  /** Hears the same of the other side, whose proof must be `code`. */
  *hearFinished(code: Uint8Array): Steps {
    const { body } = yield* this.channel.expect(MESSAGE.finished);
    if (!equalBytes(body, code)) throw new TlsFailure(ALERT.decryptError, "digest check failed");
    this.peerFinished = code;
  }

  /** From now on data may come and go. */
  open(): void {
    this.isDone = true;
    this.channel.takesData = true;
    this.host.finished();
  }
  /** The other side showed certificates: the program must be able to read them all. */
  showed(chain: readonly Uint8Array[]): void {
    const verdict = this.host.chainCame(chain);
    if (verdict === undefined) throw new TlsFailure(ALERT.badCertificate, "ASN1 lib");
    this.chain = chain;
    this.verdict = verdict;
  }
  /** Goes on with what both sides know from an earlier connection, in which they looked at the certificates. */
  resume({ chain, verdict }: Session): void {
    this.isResumed = true;
    this.chain = chain;
    this.verdict = verdict;
  }
  /** What a program may keep of this connection; before it can start another one, that starts none. */
  kept(): Session {
    return this.session ?? this.sessionWith({ secret: NOTHING, lifetime: 0 });
  }
  /** What to keep of this connection. */
  sessionWith(own: OwnPart): Session {
    const { suite, protocol, chain, verdict, host, serverName, settings } = this;
    return {
      version: suite.version,
      suite: suite.number,
      madeAt: host.now(),
      serverName: (this.isServer ? serverName : settings.serverName) ?? "",
      protocol,
      context: settings.sessionContext,
      chain,
      verdict,
      isExtended: true,
      id: NOTHING,
      ticket: NOTHING,
      ageOffset: 0,
      ...own,
    };
  }

  /** Bytes that both sides know and nobody else (RFC 5705, RFC 8446). */
  exportKeys(length: number, label: string, context: Uint8Array | undefined): Uint8Array {
    const { hash, version } = this.suite;
    if (version === TLS13) {
      const secret = labelled(hash, this.exportSecret, label, hashOf(hash, new Uint8Array(0)));
      return labelled(hash, secret, "exporter", hashOf(hash, context ?? new Uint8Array(0)), length);
    }
    const seed = [this.clientRandom, this.serverRandom, ...(context === undefined ? [] : [vector(2, context)])];
    return pseudorandom(hash, this.exportSecret, label, together(seed), length);
  }
}

export function* waitFor(isReady: IsReady): Steps {
  while (!isReady()) yield isReady;
}
