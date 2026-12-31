// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The other names of whom a certificate is for: hosts, addresses, mailboxes (RFC 5280), as Node writes them. */
import { DerReader, checkedIdentifier, hexOf } from "../cryptography/der.js";
import { textOfLatin1 } from "../cryptography/number-bytes.js";
import type { Name } from "./names.js";
import { lineOf, readName, textOfUtf8 } from "./names.js";
import { accessMethodName, dotted } from "./object-names.js";

/** The number of each kind. */
export const OTHER = 0;
export const EMAIL = 1;
export const HOST = 2;
const X400 = 3;
export const DIRECTORY = 4;
const EDI = 5;
export const URI = 6;
export const ADDRESS = 7;
const REGISTERED = 8;

export interface GeneralName {
  readonly kind: number;
  readonly bytes: Uint8Array;
}

/** Kinds that have parts of their own. */
const WITH_PARTS = new Set([OTHER, X400, DIRECTORY, EDI]);

/** Throws where the name cannot be read, whoever asks for it: then the others beside it do not count either. */
const CHECKS: Partial<Record<number, (bytes: Uint8Array) => unknown>> = {
  [OTHER]: readOther,
  [DIRECTORY]: readDirectory,
  [EDI]: (bytes) =>
    new DerReader(bytes).exactly((reader) => {
      for (const number of [0, 1]) if (reader.has(number)) reader.whole();
    }),
  [REGISTERED]: checkedIdentifier,
};

export function readGeneralName(reader: DerReader): GeneralName {
  const tag = reader.kind!;
  const kind = tag & 0x1f;
  const isKnown = tag >= 0x80 && tag < 0xc0 && kind <= REGISTERED && tag >= 0xa0 === WITH_PARTS.has(kind);
  if (!isKnown) throw new Error("wrong name");
  const bytes = reader.contents();
  CHECKS[kind]?.(bytes);
  return { kind, bytes };
}

export const readGeneralNames = (bytes: Uint8Array): GeneralName[] =>
  new DerReader(bytes).exactly((outer) => outer.sequence().all(readGeneralName));

export function readDirectory(bytes: Uint8Array): Name {
  return new DerReader(bytes).exactly((reader) => readName(reader.sequence()));
}

const isControl = (code: number): boolean => code < 0x20 || code === 0x7f;

/**
 * The text itself, or in quotation marks where it could be taken for more than one name: a certificate must not pass
 * for a host that its issuer did not mean. Letters beyond ASCII are fine only where the text `isUtf8`.
 */
function safely(text: string, isUtf8 = false, prefix = ""): string {
  const isFine = (letter: string) => {
    const code = letter.charCodeAt(0);
    return !isControl(code) && (isUtf8 || code < 0x7f);
  };
  if ([...text].every((letter) => isFine(letter) && !/["\\,']/.test(letter))) return prefix + text;
  const written = [...text].map((letter) => {
    if (letter === "\\" || letter === '"') return `\\${letter}`;
    if (isFine(letter) && letter !== ",") return letter;
    return `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`;
  });
  return `"${prefix}${written.join("")}"`;
}

function addressText(bytes: Uint8Array): string {
  if (bytes.length === 4) return bytes.join(".");
  if (bytes.length !== 16) return `<invalid length=${bytes.length}>`;
  const pairs = Array.from({ length: 8 }, (_, index) => (bytes[2 * index]! << 8) | bytes[2 * index + 1]!);
  return pairs.map((pair) => pair.toString(16).toUpperCase()).join(":");
}

/** By the identifier: what names of another kind are called, and the kind of text that they have. */
export const UTF8_TEXT = 0x0c;
const ASCII_TEXT = 0x16;
export const MAILBOX = "1.3.6.1.5.5.7.8.9";
const OTHERS: Record<string, readonly [string, number]> = {
  [MAILBOX]: ["SmtpUTF8Mailbox", UTF8_TEXT],
  "1.3.6.1.5.5.7.8.5": ["XmppAddr", UTF8_TEXT],
  "1.3.6.1.5.5.7.8.7": ["SRVName", ASCII_TEXT],
  "1.3.6.1.4.1.311.20.2.3": ["UPN", UTF8_TEXT],
  "1.3.6.1.5.5.7.8.8": ["NAIRealm", UTF8_TEXT],
};

/** The identifier of a name of another kind, and its value. */
export function readOther(bytes: Uint8Array): { kind: string; tag: number; bytes: Uint8Array } {
  return new DerReader(bytes).exactly((reader) => {
    const kind = dotted(reader.identifier());
    return reader.numbered(0).exactly((value) => ({ kind, tag: value.kind!, bytes: value.contents() }));
  });
}

function otherText(given: Uint8Array): string {
  const { kind, tag, bytes } = readOther(given);
  const known = Object.hasOwn(OTHERS, kind) ? OTHERS[kind] : undefined;
  if (known === undefined || known[1] !== tag) return "othername:<unsupported>";
  const isUtf8 = tag === UTF8_TEXT;
  return `othername:${safely(isUtf8 ? (textOfUtf8(bytes) ?? textOfLatin1(bytes)) : textOfLatin1(bytes), isUtf8, `${known[0]}:`)}`;
}

/** Undefined where the name cannot be read. */
function generalNameText({ kind, bytes }: GeneralName): string | undefined {
  switch (kind) {
    case OTHER:
      return otherText(bytes);
    case EMAIL:
      return `email:${safely(textOfLatin1(bytes))}`;
    case HOST:
      return `DNS:${safely(textOfLatin1(bytes))}`;
    case X400:
      return "X400Name:<unsupported>";
    case DIRECTORY: {
      const line = lineOf(readDirectory(bytes));
      return line === undefined ? undefined : `DirName:${safely(line, true)}`;
    }
    case EDI:
      return "EdiPartyName:<unsupported>";
    case URI:
      return `URI:${safely(textOfLatin1(bytes))}`;
    case ADDRESS:
      return `IP Address:${addressText(bytes)}`;
    default:
      return `Registered ID:${dotted(hexOf(bytes))}`;
  }
}

const textsOf = (names: readonly GeneralName[]): string[] | undefined => {
  const texts = names.map(generalNameText);
  return texts.includes(undefined) || texts.length === 0 ? undefined : (texts as string[]);
};

/** All names of the extension, or undefined where it cannot be read. */
export function alternativeNames(bytes: Uint8Array): string | undefined {
  try {
    return textsOf(readGeneralNames(bytes))?.join(", ");
  } catch {
    return undefined;
  }
}

/** Where more about the certificate is found, a line for each place. */
export function accessText(bytes: Uint8Array): string | undefined {
  try {
    const lines = DerReader.outer(bytes).all((places) =>
      places.sequence().exactly((place) => {
        const method = dotted(place.identifier());
        const text = generalNameText(readGeneralName(place));
        return text && `${accessMethodName(method) ?? method} - ${text}`;
      }),
    );
    if (lines.includes(undefined)) return undefined;
    return lines.length === 0 ? undefined : lines.join("\n");
  } catch {
    return undefined;
  }
}
