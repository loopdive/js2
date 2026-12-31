// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether an issuer may issue a certificate for the names that it has (RFC 5280, section 4.2.1.10). */
import { textOfLatin1 } from "../cryptography/number-bytes.js";
import type { ChainFailure } from "./chain-failures.js";
import type { Certificate } from "./certificate.js";
import { ALTERNATIVE_NAMES, nameConstraintsOf } from "./extensions.js";
import type { Subtree } from "./extensions.js";
import { ADDRESS, DIRECTORY, EMAIL, HOST, MAILBOX, OTHER, URI } from "./general-names.js";
import { readDirectory, readGeneralNames, readOther } from "./general-names.js";
import type { GeneralName } from "./general-names.js";
import { COMMON_NAME, EMAIL_ADDRESS, groupKeys, lower, textOf } from "./names.js";
import type { Name } from "./names.js";

/** Names times constraints, in a whole chain: more exist only to keep a reader busy. */
const MOST_CHECKS = 1 << 20;
const ASCII_TEXT = 0x16;

/** A name, with what its kind compares. */
interface Given {
  readonly kind: number;
  /** The kinds of other names must be the same too. */
  readonly otherKind?: string;
  readonly text: string;
  readonly groups?: readonly string[];
  readonly bytes: Uint8Array;
}
class Unreadable extends Error {}

const endsLike = (text: string, end: string): boolean => lower(text).endsWith(lower(end));

/** A host below another one, or the same. */
const isHostIn = (host: string, base: string): boolean =>
  base === "" || (endsLike(host, base) && (host.length === base.length || base[0] === "." || host.at(-base.length - 1) === ".")); // prettier-ignore
/** With a dot at its start `base` stands for all hosts below it, but then not for itself. */
const isExactly = (host: string, base: string): boolean =>
  base[0] === "." ? host.length > base.length && endsLike(host, base) : lower(host) === lower(base);

function isMailboxIn(mailbox: string, base: string): boolean {
  const at = mailbox.lastIndexOf("@");
  if (at < 0) throw new Unreadable();
  const baseAt = base.lastIndexOf("@");
  if (baseAt > 0 && mailbox.slice(0, at) !== base.slice(0, baseAt)) return false;
  return isExactly(mailbox.slice(at + 1), base.slice(baseAt + 1));
}
function isPlaceIn(place: string, base: string): boolean {
  const [, host] = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)/i.exec(place) ?? [];
  if (!host) throw new Unreadable();
  return isExactly(host, base);
}
function isAddressIn(address: Uint8Array, base: Uint8Array): boolean {
  const { length } = address;
  if (![4, 16].includes(length) || ![8, 32].includes(base.length)) throw new Unreadable();
  return base.length === 2 * length && address.every((byte, at) => ((byte ^ base[at]!) & base[length + at]!) === 0);
}

const isIn: Partial<Record<number, (name: Given, base: Given) => boolean>> = {
  [EMAIL]: ({ text }, base) => isMailboxIn(text, base.text),
  [HOST]: ({ text }, base) => isHostIn(text, base.text),
  [URI]: ({ text }, base) => isPlaceIn(text, base.text),
  [DIRECTORY]: ({ groups = [] }, base) => base.groups!.every((group, at) => group === groups[at]),
  [ADDRESS]: ({ bytes }, base) => isAddressIn(bytes, base.bytes),
};

function given({ kind, bytes }: GeneralName): Given {
  if (kind === DIRECTORY) return directoryOf(readDirectory(bytes));
  const text = textOfLatin1(bytes);
  if (kind !== OTHER) return { kind, bytes, text };
  const other = readOther(bytes);
  // A mailbox with letters beyond ASCII is still one (RFC 8398).
  if (other.kind === MAILBOX) return { kind: EMAIL, bytes: other.bytes, text: textOfLatin1(other.bytes) };
  return { kind, otherKind: other.kind, bytes, text };
}
const directoryOf = (name: Name): Given => ({
  kind: DIRECTORY,
  groups: groupKeys(name),
  text: "",
  bytes: new Uint8Array(0),
});

type Tree = Omit<Subtree, "base"> & { readonly base: Given };
interface Trees {
  readonly permitted: readonly Tree[];
  readonly excluded: readonly Tree[];
}
const treesOf = (trees: readonly Subtree[]): Tree[] => trees.map((tree) => ({ ...tree, base: given(tree.base) }));

function failureOf(name: Given, { permitted, excluded }: Trees): ChainFailure | undefined {
  const ofKind = (trees: readonly Tree[]) =>
    trees.filter(({ base }) => base.kind === name.kind && base.otherKind === name.otherKind);
  const [allowed, forbidden] = [ofKind(permitted), ofKind(excluded)];
  if ([...allowed, ...forbidden].some(({ hasBounds }) => hasBounds)) return "SUBTREE_MINMAX";
  if (allowed.length + forbidden.length === 0) return undefined;
  const fits = isIn[name.kind];
  if (fits === undefined) return "UNSUPPORTED_CONSTRAINT_TYPE";
  if (allowed.length > 0 && !allowed.some(({ base }) => fits(name, base))) return "PERMITTED_VIOLATION";
  return forbidden.some(({ base }) => fits(name, base)) ? "EXCLUDED_VIOLATION" : undefined;
}

/** Two labels or more, as a host has them. */
const HOST_TEXT = /^(?!-)[a-z0-9_-]*[a-z0-9_](\.(?!-)[a-z0-9_-]*[a-z0-9_])+$/i;

/** All that the certificate is for. */
function namesOf(certificate: Certificate, isLast: boolean): Given[] {
  const { subject, extensions } = certificate;
  const bytes = extensions.get(ALTERNATIVE_NAMES);
  const others = bytes === undefined ? [] : readGeneralNames(bytes).map(given);
  const attributes = subject.flat();
  const mailboxes = attributes
    .filter(({ kind }) => kind === EMAIL_ADDRESS)
    .map(({ tag, bytes }) => {
      if (tag !== ASCII_TEXT) throw new Unreadable();
      return { kind: EMAIL, bytes, text: textOfLatin1(bytes) };
    });
  // A certificate for no host by its other names is for one by its subject.
  const hosts = (isLast && !others.some(({ kind }) => kind === HOST) ? attributes : [])
    .filter(({ kind }) => kind === COMMON_NAME)
    .map((attribute) => ({ kind: HOST, bytes: attribute.bytes, text: textOf(attribute)?.replace(/\0+$/, "") ?? "" }))
    .filter(({ text }) => {
      if (text.includes("\0")) throw new Unreadable();
      return HOST_TEXT.test(text);
    });
  return [...(subject.length > 0 ? [directoryOf(subject)] : []), ...mailboxes, ...others, ...hosts];
}

/** For all certificates of one chain. */
export class NameChecks {
  #left = MOST_CHECKS;
  readonly #trees = new Map<Certificate, Trees>();

  /** Why `certificate` may not stand below `issuer`, which has constraints, or undefined. */
  failureOf(certificate: Certificate, isLast: boolean, issuer: Certificate): ChainFailure | undefined {
    try {
      const names = namesOf(certificate, isLast);
      if (names.length === 0) return undefined;
      const trees = this.#treesOf(issuer);
      this.#left -= names.length * (trees.permitted.length + trees.excluded.length);
      if (this.#left < 0) return "UNSPECIFIED";
      for (const name of names) {
        const failure = failureOf(name, trees);
        if (failure !== undefined) return failure;
      }
      return undefined;
    } catch (error) {
      return error instanceof Unreadable ? "UNSUPPORTED_NAME_SYNTAX" : "UNSPECIFIED";
    }
  }
  #treesOf(issuer: Certificate): Trees {
    const known = this.#trees.get(issuer);
    if (known !== undefined) return known;
    const { permitted, excluded } = nameConstraintsOf(issuer)!;
    const trees = { permitted: treesOf(permitted), excluded: treesOf(excluded) };
    this.#trees.set(issuer, trees);
    return trees;
  }
}
