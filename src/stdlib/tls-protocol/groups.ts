// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The groups in which both sides find a secret together. */
import { times } from "../cryptography/group.js";
import type { Exchange } from "../cryptography/key-exchange.js";
import { x25519, x448 } from "../cryptography/key-exchange.js";
import { curveNamed } from "../cryptography/named-curves.js";
import { bytesOfNumber } from "../cryptography/number-bytes.js";
import { drawBelow } from "../cryptography/random-number.js";
import { fillRandomly } from "../cryptography/random.js";
import type { KeyShare } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import { ALERT } from "./numbers.js";

/** One side's half: what it tells, and the secret with the other's half. */
export interface OwnShare extends KeyShare {
  secretWith(key: Uint8Array): Uint8Array;
}

const badShare = (): TlsFailure => new TlsFailure(ALERT.illegalParameter, "bad key share");

function ofCurve(group: number, name: string): OwnShare {
  const curve = curveNamed(name)!;
  const secret = drawBelow(curve.order);
  return {
    group,
    key: curve.bytesOf(curve.publicOf(secret), false),
    secretWith(key) {
      // Only the form with both coordinates is allowed.
      const point = key[0] === 4 ? curve.pointOf(key) : undefined;
      if (point === undefined) throw badShare();
      return bytesOfNumber(curve.coordinates(times(curve, point, secret))![0], curve.size);
    },
  };
}
function ofExchange(group: number, make: () => Exchange): OwnShare {
  const exchange = make();
  const secret = fillRandomly(new Uint8Array(exchange.size));
  return {
    group,
    key: exchange.publicOf(secret),
    secretWith(key) {
      const shared = key.length === exchange.size ? exchange.shared(secret, key) : undefined;
      if (shared === undefined || shared.every((byte) => byte === 0)) throw badShare();
      return shared;
    },
  };
}

interface Group {
  readonly number: number;
  /** By OpenSSL. */
  readonly names: readonly string[];
  readonly bits: number;
  readonly share: (number: number) => OwnShare;
}
/** In the order in which js2 offers them. */
export const GROUPS: readonly Group[] = [
  { number: 29, names: ["X25519", "x25519"], bits: 253, share: (number) => ofExchange(number, x25519) },
  { number: 23, names: ["prime256v1", "P-256", "secp256r1"], bits: 256, share: (number) => ofCurve(number, "prime256v1") }, // prettier-ignore
  { number: 30, names: ["X448", "x448"], bits: 448, share: (number) => ofExchange(number, x448) },
  { number: 24, names: ["secp384r1", "P-384"], bits: 384, share: (number) => ofCurve(number, "secp384r1") },
  { number: 25, names: ["secp521r1", "P-521"], bits: 521, share: (number) => ofCurve(number, "secp521r1") },
];
export const groupOf = (number: number): Group | undefined => GROUPS.find((group) => group.number === number);
/** A new half in the group `number`, one of `GROUPS`. */
export const shareIn = (number: number): OwnShare => groupOf(number)!.share(number);
