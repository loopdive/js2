// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Both sides of a TLS connection: ours (`src/stdlib/tls-protocol/`) with the keys of Node's crypto, and Node's own. */
import type { KeyObject } from "node:crypto";
import { X509Certificate, constants, randomBytes, sign, verify } from "node:crypto";
import { Duplex } from "node:stream";
import { Connection } from "../../src/stdlib/tls-protocol/connection.js";
import { TlsFailure } from "../../src/stdlib/tls-protocol/failures.js";
import { GROUPS } from "../../src/stdlib/tls-protocol/groups.js";
import { SCHEME, TLS12, TLS13 } from "../../src/stdlib/tls-protocol/numbers.js";
import type { Session } from "../../src/stdlib/tls-protocol/sessions.js";
import type { Credential, Host, Settings } from "../../src/stdlib/tls-protocol/settings.js";
import { SUITES } from "../../src/stdlib/tls-protocol/suites.js";

/** The host of a js2 program gives this. */
Object.assign(globalThis, { __js2b_random_bits: () => randomBytes(4).readUInt32LE() });

const HASH: Record<number, string> = { 4: "sha256", 5: "sha384", 6: "sha512" };
/** How `scheme` signs with a key of Node's. */
function signing(scheme: number, key: KeyObject): [string | null, Parameters<typeof sign>[2]] {
  const [high, low] = [scheme >> 8, scheme & 255];
  if (high !== 8) return [HASH[high]!, key];
  if (scheme === SCHEME.ed25519 || scheme === SCHEME.ed448) return [null, key];
  const hash = ["sha256", "sha384", "sha512"][(low - 4) % 5]!;
  return [
    hash,
    { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST } as never,
  ];
}

const CURVE_SCHEMES: Record<string, number> = {
  prime256v1: SCHEME.ecdsaP256Sha256,
  secp384r1: SCHEME.ecdsaP384Sha384,
  secp521r1: SCHEME.ecdsaP521Sha512,
};
function schemesOf(key: KeyObject, version: number): number[] {
  const type = key.asymmetricKeyType!;
  if (type === "ed25519" || type === "ed448") return [SCHEME[type]];
  if (type === "ec") return [CURVE_SCHEMES[key.asymmetricKeyDetails!.namedCurve!]!];
  const padded = [SCHEME.rsaPssSha256, SCHEME.rsaPssSha384, SCHEME.rsaPssSha512];
  return version === TLS13 ? padded : [...padded, SCHEME.rsaPkcs1Sha256, SCHEME.rsaPkcs1Sha384, SCHEME.rsaPkcs1Sha512];
}
export const credentialOf = (key: KeyObject, ...chain: Uint8Array[]): Credential => ({
  chain,
  signer: key.asymmetricKeyType!.startsWith("rsa") ? "rsa" : "ecdsa",
  schemesIn: (version) => schemesOf(key, version),
  sign: (scheme, bytes) => sign(signing(scheme, key)[0], bytes, signing(scheme, key)[1] as KeyObject),
});

/** Every scheme that is still safe. */
const SCHEMES = Object.values(SCHEME).filter((scheme) => scheme >> 8 !== 2 && scheme < SCHEME.rsaPssPssSha256);

export const settingsWith = (changes: Partial<Settings> = {}): Settings => ({
  oldest: TLS12,
  newest: TLS13,
  suites: SUITES,
  groups: GROUPS.map(({ number }) => number),
  schemes: SCHEMES,
  credentials: [],
  protocols: [],
  prefersOwn: true,
  asksForCertificate: false,
  needsCertificate: false,
  authorities: [],
  asksForStatus: false,
  status: undefined,
  serverName: undefined,
  session: undefined,
  usesTickets: true,
  ticketKeys: new Uint8Array(48).fill(7),
  sessionLifetime: 300,
  sessionContext: new Uint8Array(0),
  ...changes,
});

/** Our side, as a stream of the bytes that go over the wire. */
export class OurSide extends Duplex {
  readonly received: Uint8Array[] = [];
  readonly sessions: Session[] = [];
  readonly lines: string[] = [];
  readonly connection: Connection;
  failure: Error | undefined;
  hasEnded = false;
  said = false;
  /** What waits until the connection is ready. */
  readonly ready: Promise<void>;
  #isReady!: () => void;

  constructor(isServer: boolean, settings: Settings, changes: Partial<Host> = {}) {
    super();
    this.ready = new Promise((resolve) => (this.#isReady = resolve));
    const done = () => true;
    this.connection = new Connection(isServer, settings, {
      now: () => Date.now(),
      started: () => {},
      finished: () => this.#isReady(),
      data: (bytes) => this.received.push(bytes.slice()),
      end: () => (this.hasEnded = true),
      chainCame: () => "",
      verify: (certificate, _, scheme, bytes, signature) => {
        try {
          const [hash, key] = signing(scheme, new X509Certificate(certificate).publicKey);
          return verify(hash, bytes, key as KeyObject, signature);
        } catch {
          return false;
        }
      },
      keylog: (line) => this.lines.push(line),
      sessionMade: (session) => this.sessions.push(session),
      statusCame: () => {},
      helloCame: () => done,
      certificateNeeded: () => done,
      chooseProtocol: () => null,
      sessionOf: (id) => this.sessions.find((session) => Buffer.from(session.id).equals(id)),
      ...changes,
    });
  }
  /** Does something with the connection, and sends what comes of it. */
  act(action: (connection: Connection) => void): void {
    try {
      action(this.connection);
    } catch (failure) {
      this.failure = failure as Error;
      if (!(failure instanceof TlsFailure)) throw failure;
    }
    for (const bytes of this.connection.takeOutput()) this.push(bytes);
  }
  get text(): string {
    return Buffer.concat(this.received).toString();
  }
  override _read(): void {}
  override _write(bytes: Buffer, _: string, done: () => void): void {
    this.act((connection) => {
      connection.receive(bytes);
      connection.advance();
    });
    done();
  }
}

type Piece = (bytes: Uint8Array, isClient: boolean) => Uint8Array | undefined;
/**
 * Lets a client and a server of ours meet, with nothing between them but `change`: it gets what each sends, and drops
 * what it answers nothing for. Once a side may, it says "data".
 */
export function converse(client: OurSide, server: OurSide, change: Piece = (bytes) => bytes): [OurSide, OurSide] {
  const sides: [OurSide, OurSide] = [client, server];
  const act = (side: OurSide, action: () => void) => {
    try {
      action();
    } catch (failure) {
      side.failure ??= failure as Error;
    }
  };
  for (const side of sides) if (!side.connection.hasStarted) act(side, () => side.connection.start());
  for (let isBusy = true; isBusy; ) {
    isBusy = false;
    for (const [index, side] of sides.entries())
      for (const bytes of side.connection.takeOutput()) {
        isBusy = true;
        const [other, changed] = [sides[1 - index]!, change(bytes, index === 0)];
        if (changed === undefined) continue;
        act(other, () => {
          other.connection.receive(changed);
          other.connection.advance();
        });
      }
    for (const side of sides)
      if (side.connection.state.isDone && !side.failure && !side.said) {
        side.said = true;
        side.connection.send(Buffer.from("data"));
        isBusy = true;
      }
  }
  return sides;
}
