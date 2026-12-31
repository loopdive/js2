// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Lists of certificates that their issuer took back (RFC 5280, section 5). */
import { DerReader, SEQUENCE } from "../cryptography/der.js";
import type { Signed } from "./certificate.js";
import { isTime, readExtensions, readSigned, readTime, serialOf } from "./certificate.js";
import { keyOf, readName } from "./names.js";

export interface RevocationList extends Signed {
  readonly issuerKey: string;
  /** Seconds since 1970, or undefined where it is no time. */
  readonly from: number | undefined;
  /** When the next one comes; null where the list does not say. */
  readonly to: number | undefined | null;
  readonly serials: ReadonlySet<string>;
  /** Whether it says something that nobody may skip, and js2 does not know. */
  readonly hasUnknown: boolean;
}

/** An entry that is still there only so that others hear that it no longer counts. */
const REASON = "2.5.29.21";
const NO_LONGER = 8;

/** Throws where `bytes` do not start with a list. */
export function readRevocationList(bytes: Uint8Array): RevocationList {
  return readSigned(new DerReader(bytes).whole(), (reader, checkAlgorithm) => {
    if (reader.kind !== undefined && !isSequence(reader)) reader.integerBytes();
    checkAlgorithm();
    const issuerKey = keyOf(readName(reader.sequence()));
    const from = readTime(reader);
    const to = isTime(reader) ? readTime(reader) : null;
    const serials = new Set<string>();
    let hasUnknown = false;
    if (isSequence(reader))
      reader.sequence().all((entries) =>
        entries.sequence().exactly((entry) => {
          const serial = serialOf(entry.integerBytes());
          readTime(entry);
          const further = isSequence(entry) ? readExtensions(entry.sequence()) : undefined;
          if (further?.critical.some((one) => one !== REASON)) hasUnknown = true;
          const reason = further?.extensions.get(REASON);
          if (reason?.at(-1) !== NO_LONGER) serials.add(serial);
        }),
      );
    if (reader.has(0)) {
      const { critical } = reader.numbered(0).exactly((one) => readExtensions(one.sequence()));
      if (critical.length > 0) hasUnknown = true;
    }
    return { issuerKey, from, to, serials, hasUnknown };
  });
}
const isSequence = ({ kind }: DerReader): boolean => kind === SEQUENCE;
