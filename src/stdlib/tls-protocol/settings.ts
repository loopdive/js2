// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the program wants of a connection, and what it hears of it. */
import type { ClientHello } from "./messages.js";
import type { Session } from "./sessions.js";
import type { Suite } from "./suites.js";

/** A certificate, those above it, and what its key can do. */
export interface Credential {
  readonly chain: readonly Uint8Array[];
  /** The type of the key, as the suites of TLS 1.2 name it. */
  readonly signer: "rsa" | "ecdsa";
  /** The group of the key's curve, which a client of TLS 1.2 must know too. */
  readonly group?: number | undefined;
  /** How the key signs in a version. */
  schemesIn(version: number): readonly number[];
  sign(scheme: number, bytes: Uint8Array): Uint8Array;
}

export interface Settings {
  oldest: number;
  newest: number;
  /** The best first. */
  suites: readonly Suite[];
  groups: readonly number[];
  schemes: readonly number[];
  credentials: readonly Credential[];
  /** For a client: what it offers. For a server: what `chooseProtocol` does not decide. */
  protocols: readonly Uint8Array[];
  /** Whether the server's order counts, not the client's. */
  prefersOwn: boolean;
  /** For a server: whether it asks for a certificate, and whether it goes on without one. */
  asksForCertificate: boolean;
  needsCertificate: boolean;
  /** The names of those whose certificates the server takes, as DER. */
  authorities: readonly Uint8Array[];
  /** What the issuer says now of the certificate (RFC 6960): for a client whether it asks, for a server the answer. */
  asksForStatus: boolean;
  status: Uint8Array | undefined;
  /** For a client: whom it wants to reach, and what it kept from there. */
  serverName: string | undefined;
  session: Session | undefined;
  /** For a server. */
  usesTickets: boolean;
  ticketKeys: Uint8Array;
  sessionLifetime: number;
  sessionContext: Uint8Array;
}

/** Says whether the program is done with what it was asked. */
export type IsReady = () => boolean;

export interface Host {
  now(): number;
  started(): void;
  finished(): void;
  /** Data for the program, and that nothing follows. */
  data(bytes: Uint8Array): void;
  end(): void;
  /** What speaks against the other side's certificates: empty for nothing, undefined where one cannot be read. */
  chainCame(chain: readonly Uint8Array[]): string | undefined;
  /** Whether the signature is one of the key in `certificate`, which must also fit the scheme. */
  verify(certificate: Uint8Array, version: number, scheme: number, bytes: Uint8Array, signature: Uint8Array): boolean;
  /** A line for a file by which other programs can read the connection. */
  keylog(line: string): void;
  /** The program may keep it for a later connection. */
  sessionMade(session: Session): void;
  // For a client.
  /** What the server had of the certificate's status, where the client asked for that. */
  statusCame(status: Uint8Array | undefined): void;
  // For a server.
  /** What a client asks for; the settings may still change. */
  helloCame(hello: ClientHello, serverName: string | undefined): IsReady;
  /** The last moment for other certificates. */
  certificateNeeded(): IsReady;
  /** One of `offered`, null to go on without, or undefined to refuse. */
  chooseProtocol(offered: readonly Uint8Array[]): Uint8Array | null | undefined;
  sessionOf(id: Uint8Array): Session | undefined;
}
