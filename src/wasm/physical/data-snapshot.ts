// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Snapshot observation contract for filled physical data.
 *
 * A snapshot observes exactly what `Object.entries` returns: own, enumerable,
 * string-keyed properties. A match therefore does NOT detect:
 * - prototype-inherited properties (e.g. `Object.setPrototypeOf(instr, { else: [...] })`
 *   changes what the emitter reads through the prototype, yet still matches);
 * - non-enumerable own properties or symbol keys;
 * - Map, Set and non-`Uint8Array` typed-array contents, which are compared as
 *   plain objects (their entries are not own enumerable properties).
 * Well-formed physical data is plain arrays, records and `Uint8Array` bytes, so
 * these limits only matter for data outside that shape.
 */
export type PhysicalDataSnapshot =
  | string
  | bigint
  | boolean
  | number
  | undefined
  | null
  | { readonly kind: "nan"; readonly high: number; readonly low: number }
  | {
      readonly kind: "object";
      readonly tag: string;
      /** In Object.entries order, each key followed by its captured value. */
      readonly fields: readonly PhysicalDataSnapshot[];
    };

const isNumberNaN = Number.isNaN;

/** Immutable expected data only. Never retain live objects or a successful-validation cache. */
export function capturePhysicalDataSnapshot(data: unknown): PhysicalDataSnapshot {
  const active = new Set<object>();
  let nanBits: DataView | undefined;
  const capture = (value: unknown): PhysicalDataSnapshot => {
    if (value === null || value === undefined) return value;
    switch (typeof value) {
      case "string":
      case "boolean":
      case "bigint":
        return value;
      case "number": {
        if (!isNumberNaN(value)) return value;
        const bits = (nanBits ??= new DataView(new ArrayBuffer(8)));
        bits.setFloat64(0, value, true);
        return Object.freeze({ kind: "nan", high: bits.getUint32(4, true), low: bits.getUint32(0, true) });
      }
      case "object": {
        if (active.has(value)) throw new Error("cyclic physical descriptor");
        active.add(value);
        const tag = Array.isArray(value) ? `array:${value.length}` : value instanceof Uint8Array ? "bytes" : "object";
        // Object.entries captures ALL sibling values before descending into any child, as dataText does.
        const entries = Object.entries(value);
        const fields = new Array<PhysicalDataSnapshot>(entries.length * 2);
        for (let index = 0; index < entries.length; index++) {
          const [key, entry] = entries[index]!;
          fields[index * 2] = key;
          fields[index * 2 + 1] = capture(entry);
        }
        active.delete(value);
        return Object.freeze({ kind: "object", tag, fields: Object.freeze(fields) });
      }
      default:
        throw new Error("unsupported physical descriptor value");
    }
  };
  return capture(data);
}

/** Walk every live child, even after mismatch: later getters/errors/cycles retain their original precedence. */
export function matchesPhysicalDataSnapshot(data: unknown, expected: PhysicalDataSnapshot): boolean {
  const active = new Set<object>();
  let nanBits: DataView | undefined;
  const matches = (value: unknown, snapshot: PhysicalDataSnapshot): boolean => {
    if (value === null || value === undefined) return value === snapshot;
    switch (typeof value) {
      case "string":
      case "boolean":
      case "bigint":
        return value === snapshot;
      case "number": {
        // Signed zeros are numerically equal but have distinct snapshots.
        if (!isNumberNaN(value)) return value === snapshot && (value !== 0 || 1 / value === 1 / snapshot);
        if (typeof snapshot !== "object" || snapshot === null || snapshot.kind !== "nan") return false;
        const bits = (nanBits ??= new DataView(new ArrayBuffer(8)));
        bits.setFloat64(0, value, true);
        return snapshot.high === bits.getUint32(4, true) && snapshot.low === bits.getUint32(0, true);
      }
      case "object": {
        if (active.has(value)) throw new Error("cyclic physical descriptor");
        active.add(value);
        const tag = Array.isArray(value) ? `array:${value.length}` : value instanceof Uint8Array ? "bytes" : "object";
        const entries = Object.entries(value),
          prior =
            typeof snapshot === "object" && snapshot !== null && snapshot.kind === "object" ? snapshot : undefined;
        let equal = prior !== undefined && prior.tag === tag && prior.fields.length === entries.length * 2;
        for (let index = 0; index < entries.length; index++) {
          const [key, entry] = entries[index]!;
          if (prior?.fields[index * 2] !== key) equal = false;
          if (!matches(entry, prior?.fields[index * 2 + 1])) equal = false;
        }
        active.delete(value);
        return equal;
      }
      default:
        throw new Error("unsupported physical descriptor value");
    }
  };
  return matches(data, expected);
}

// Snapshots describe plain compiler-produced data, not transport authentication.
// JSON alone erases NaN/infinities/-0 and present-undefined fields. Encode all
// scalar kinds and own field presence explicitly, including array holes/length.
// No Node dependency: the same snapshots work in the browser compiler.
// `omit` names a property that does not count.
export function dataText(data: unknown, omit?: string): string {
  const active = new Set<object>();
  const numberBits = new DataView(new ArrayBuffer(8));
  const encode = (value: unknown): string => {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    switch (typeof value) {
      case "string":
        return `string:${JSON.stringify(value)}`;
      case "boolean":
        return `boolean:${value}`;
      case "bigint":
        return `bigint:${value}`;
      case "number":
        // Same Float64 store as WasmEncoder.f64: even distinct NaN payloads
        // can change emitted bytes. Do not normalize or stringify the value.
        numberBits.setFloat64(0, value, true);
        return `number:${numberBits.getUint32(4, true).toString(16).padStart(8, "0")}${numberBits.getUint32(0, true).toString(16).padStart(8, "0")}`;
      case "object": {
        if (active.has(value)) throw new Error("cyclic physical descriptor");
        active.add(value);
        const tag = Array.isArray(value) ? `array:${value.length}` : value instanceof Uint8Array ? "bytes" : "object";
        const entries = Object.entries(value).filter(([key]) => key !== omit);
        const fields = entries.map(([key, entry]) => `${JSON.stringify(key)}:${encode(entry)}`);
        active.delete(value);
        return `${tag}{${fields.join(",")}}`;
      }
      default:
        throw new Error("unsupported physical descriptor value");
    }
  };
  return encode(data);
}

/** The 32-bit rounds of MurmurHash3, in two lanes, because hashing the {@link dataText} of a value takes ten times longer. */
class DataDigest {
  #first = 0x84222325 | 0;
  #second = 0xcbf29ce4 | 0;
  readonly #bits = new DataView(new ArrayBuffer(8));

  word(value: number): void {
    let mixed = Math.imul(value, 0xcc9e2d51);
    mixed = Math.imul((mixed << 15) | (mixed >>> 17), 0x1b873593);
    this.#first ^= mixed;
    this.#first = (Math.imul((this.#first << 13) | (this.#first >>> 19), 5) + 0xe6546b64) | 0;
    mixed = Math.imul(value, 0x85ebca6b);
    mixed = Math.imul((mixed << 16) | (mixed >>> 16), 0xc2b2ae35);
    this.#second ^= mixed;
    this.#second = (Math.imul((this.#second << 19) | (this.#second >>> 13), 5) + 0x52dce729) | 0;
  }

  text(value: string): void {
    this.word(value.length);
    for (let index = 0; index < value.length; index++) this.word(value.charCodeAt(index));
  }

  float(value: number): void {
    this.#bits.setFloat64(0, value);
    this.word(this.#bits.getInt32(0));
    this.word(this.#bits.getInt32(4));
  }

  finish(): string {
    return [this.#first, this.#second]
      .map((lane) => {
        let half = Math.imul(lane ^ (lane >>> 16), 0x85ebca6b);
        half = Math.imul(half ^ (half >>> 13), 0xc2b2ae35);
        return ((half ^ (half >>> 16)) >>> 0).toString(16).padStart(8, "0");
      })
      .join("");
  }
}

/** Begins each value in a digest, so that no two kinds read alike. */
const DIGEST_KINDS = {
  null: 1,
  undefined: 2,
  string: 3,
  true: 4,
  false: 5,
  bigint: 6,
  number: 7,
  array: 8,
  bytes: 9,
  object: 10,
};

/** Deeper than any body, so what gets here contains itself. */
const DIGEST_DEPTH = 2_000;

/** 64 bits of what {@link dataText} writes: equal for equal texts. */
export function dataDigest(data: unknown): string {
  const digest = new DataDigest();
  const addObject = (value: object, depth: number): void => {
    if (depth > DIGEST_DEPTH) throw new Error("cyclic physical descriptor");
    const keys = Object.keys(value);
    if (Array.isArray(value)) {
      digest.word(DIGEST_KINDS.array);
      digest.word(value.length);
    } else digest.word(value instanceof Uint8Array ? DIGEST_KINDS.bytes : DIGEST_KINDS.object);
    digest.word(keys.length);
    for (const key of keys) {
      digest.text(key);
      add((value as Record<string, unknown>)[key], depth + 1);
    }
  };
  const add = (value: unknown, depth: number): void => {
    switch (typeof value) {
      case "undefined":
        digest.word(DIGEST_KINDS.undefined);
        break;
      case "string":
        digest.word(DIGEST_KINDS.string);
        digest.text(value);
        break;
      case "boolean":
        digest.word(value ? DIGEST_KINDS.true : DIGEST_KINDS.false);
        break;
      case "bigint":
        digest.word(DIGEST_KINDS.bigint);
        digest.text(String(value));
        break;
      case "number":
        digest.word(DIGEST_KINDS.number);
        digest.float(value);
        break;
      case "object":
        if (value === null) digest.word(DIGEST_KINDS.null);
        else addObject(value, depth);
        break;
      default:
        throw new Error("unsupported physical descriptor value");
    }
  };
  add(data, 0);
  return digest.finish();
}
