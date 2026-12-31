// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What each side adds to its hello: lists behind a number. */
import { together } from "../cryptography/blocks.js";
import { bytesOfText } from "../cryptography/number-bytes.js";
import { TlsFailure } from "./failures.js";
import { ALERT, EXTENSION } from "./numbers.js";
import { WireReader, number, numbers, vector } from "./wire.js";

export type Extensions = ReadonlyMap<number, Uint8Array>;
export type Extension = readonly [kind: number, contents: Uint8Array];

export const writeExtensions = (extensions: readonly Extension[]): Uint8Array =>
  vector(2, ...extensions.flatMap(([kind, contents]) => [number(kind, 2), vector(2, contents)]));

export function readExtensions(reader: WireReader): Extensions {
  const list = reader.inside(2).all((one): Extension => [one.number(2), one.vector(2)]);
  const extensions = new Map(list);
  if (extensions.size < list.length) throw new TlsFailure(ALERT.illegalParameter, "bad extension");
  return extensions;
}

/** What `read` makes of the extension `kind`, or undefined where it is not there. */
export function readExtension<Contents>(
  extensions: Extensions,
  kind: number,
  read: (reader: WireReader) => Contents,
): Contents | undefined {
  const bytes = extensions.get(kind);
  if (bytes === undefined) return undefined;
  const reader = new WireReader(bytes);
  const contents = read(reader);
  reader.end();
  return contents;
}

/** Numbers of two bytes behind the length of all. */
export const numberList = (kind: number, values: readonly number[]): Extension => [
  kind,
  vector(2, ...numbers(values, 2)),
];
export const readNumbers = (reader: WireReader): number[] => reader.inside(2).all((one) => one.number(2));

/** What either side says of a handshake before this one: that there was none. */
export const FIRST_HANDSHAKE: Extension = [EXTENSION.renegotiation, vector(1)];
export function checkRenegotiation(extensions: Extensions): void {
  const before = readExtension(extensions, EXTENSION.renegotiation, (reader) => reader.vector(1));
  if (before !== undefined && before.length > 0) throw new TlsFailure(ALERT.handshakeFailure, "renegotiation mismatch");
}

const HOST_NAME = 0;
export const serverName = (name: string): Extension => [
  EXTENSION.serverName,
  vector(2, number(HOST_NAME, 1), vector(2, bytesOfText(name))),
];
export function readServerName(reader: WireReader): string | undefined {
  const names = reader.inside(2).all((one) => ({ kind: one.number(1), bytes: one.vector(2) }));
  const name = names.find(({ kind }) => kind === HOST_NAME)?.bytes;
  if (name === undefined) return undefined;
  if (name.length === 0 || name.length > 255 || name.includes(0))
    throw new TlsFailure(ALERT.unrecognizedName, "bad extension");
  return String.fromCharCode(...name);
}

export const protocolList = (protocols: readonly Uint8Array[]): Extension => [
  EXTENSION.protocols,
  vector(2, ...protocols.map((protocol) => vector(1, protocol))),
];
export function readProtocols(reader: WireReader): Uint8Array[] {
  const protocols = reader.inside(2).all((one) => one.vector(1));
  if (protocols.length === 0 || protocols.some(({ length }) => length === 0))
    throw new TlsFailure(ALERT.decodeError, "bad extension");
  return protocols;
}

/** Half of a secret in the making, of the group that `group` names. */
export interface KeyShare {
  readonly group: number;
  readonly key: Uint8Array;
}
export const writeShare = ({ group, key }: KeyShare): Uint8Array => together([number(group, 2), vector(2, key)]);
export const readShare = (reader: WireReader): KeyShare => ({ group: reader.number(2), key: reader.vector(2) });
