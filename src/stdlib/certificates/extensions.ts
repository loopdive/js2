// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a certificate says beyond names and a key (RFC 5280, section 4.2): how each extension is read. */
import { DerReader, checkedInteger } from "../cryptography/der.js";
import type { Certificate } from "./certificate.js";
import { serialOf } from "./certificate.js";
import type { GeneralName } from "./general-names.js";
import { readGeneralName, readGeneralNames } from "./general-names.js";
import { dotted } from "./object-names.js";

export const ALTERNATIVE_NAMES = "2.5.29.17";
export const ACCESS = "1.3.6.1.5.5.7.1.1";

/** What a certificate says of the key of its issuer. */
interface Authority {
  readonly key: Uint8Array | undefined;
  readonly names: readonly GeneralName[];
  readonly serial: string | undefined;
}

/** Whether others may be issued with the key; and how many may stand between, which js2 does not use yet. */
function readConstraints(reader: DerReader): boolean {
  const isIssuer = reader.flag();
  if (reader.kind !== undefined) reader.integer();
  return isIssuer;
}
function readAuthority(reader: DerReader): Authority {
  const key = reader.kind === 0x80 ? reader.contents() : undefined;
  const names = reader.has(1) ? reader.numbered(1).all(readGeneralName) : [];
  const serial = reader.kind === 0x82 ? serialOf(checkedInteger(reader.contents())) : undefined;
  return { key, names, serial };
}
/** Only whether they can be read: names that those below may have, or not. */
function checkNameConstraints(reader: DerReader): void {
  for (const number of [0, 1])
    if (reader.has(number))
      reader.numbered(number).all((trees) =>
        trees.sequence().exactly((tree) => {
          readGeneralName(tree);
          for (const kind of [0x80, 0x81]) if (tree.kind === kind) checkedInteger(tree.contents());
        }),
      );
}
/** All names of a place, or what its name has more than that of the issuer. */
function checkPlace(reader: DerReader): void {
  if (reader.has(0)) reader.numbered(0).all(readGeneralName);
  else reader.numbered(1).all((one) => one.sequence());
}
/** Only whether they can be read: where lists of revoked certificates are. */
function checkPlaces(reader: DerReader): void {
  reader.all((places) =>
    places.sequence().exactly((place) => {
      if (place.has(0)) place.numbered(0).exactly(checkPlace);
      if (place.kind === 0x81) place.whole();
      if (place.has(2)) place.numbered(2).all(readGeneralName);
    }),
  );
}

const inSequence =
  <Contents>(read: (reader: DerReader) => Contents) =>
  (bytes: Uint8Array): Contents =>
    new DerReader(bytes).exactly((outer) => outer.sequence().exactly(read));
const alone =
  <Contents>(read: (reader: DerReader) => Contents) =>
  (bytes: Uint8Array): Contents =>
    new DerReader(bytes).exactly(read);

/** Those that decide what a certificate is good for. */
const READERS = {
  "2.5.29.14": alone((reader) => reader.octets()),
  "2.5.29.15": alone((reader) => reader.anyBits()),
  [ALTERNATIVE_NAMES]: readGeneralNames,
  "2.5.29.19": inSequence(readConstraints),
  "2.5.29.30": inSequence(checkNameConstraints),
  "2.5.29.31": inSequence(checkPlaces),
  "2.5.29.35": inSequence(readAuthority),
  "2.5.29.37": inSequence((reader) => reader.all((one) => dotted(one.identifier()))),
} as const;
type Readers = typeof READERS;

const readerOf =
  <Kind extends keyof Readers>(kind: Kind) =>
  ({ extensions }: Certificate): ReturnType<Readers[Kind]> | undefined => {
    const bytes = extensions.get(kind);
    return bytes && (READERS[kind](bytes) as ReturnType<Readers[Kind]>);
  };
// Each throws where the extension cannot be read, and answers undefined where it is not there.
export const subjectKeyOf = readerOf("2.5.29.14");
export const keyUsageOf = readerOf("2.5.29.15");
export const constraintsOf = readerOf("2.5.29.19");
export const authorityOf = readerOf("2.5.29.35");
export const furtherUses = readerOf("2.5.29.37");

/** Throws where one of the extensions cannot be read: such a certificate is good for nothing. */
export function checkExtensions({ extensions }: Certificate): void {
  for (const [kind, read] of Object.entries(READERS)) {
    const bytes = extensions.get(kind);
    if (bytes !== undefined) read(bytes);
  }
}
