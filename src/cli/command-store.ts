// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) One source-lowering template per project graph. The graph can prove a match
// for different literal values. The ordinary build store still keys on the entire text.
import { createHash } from "node:crypto";
import { serialize, deserialize } from "node:v8";
import type { CommandPassStore, SavedPasses } from "../compiler/command-pass-store.js";
import type { StoredCode, LinearCodeStore } from "../backend/linear/previous-code.js";
import type { PreviousImports } from "../node/commonjs/cjs-loader-graph.js";
import type { OptimizationStore } from "../ir/prepared-program/optimization-store.js";
import type { CommandStore } from "../ir-option/watched-command.js";
import type { openCacheDirectory } from "../cli-cache-directory.js";

// (#9375) The serializer can encode the same list as dense or sparse, and an integer
// field as a small integer or a double. Index the compiler's data graph by
// its values and sharing, independently of those representation choices.
const LIMIT = 8 * 1024 * 1024;
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest();

// Positive words above the tags index a table of exact strings and bigints.
// Negative words refer to objects in first-visit order. End terminates a
// sequence of field name/value pairs. Array lengths also retain trailing holes.
const END = 0,
  NUMBER = 1,
  UNDEFINED = 2,
  NULL = 3,
  TRUE = 4,
  FALSE = 5,
  ARRAY = 6,
  RECORD = 7,
  MAP = 8,
  SET = 9,
  FIRST_NAME = 10;

function structure(root: object, bytes: number) {
  const objects = new Map<object, number>();
  const names = new Map<string | bigint, number>();
  const words = new Int32Array(Math.min(LIMIT / 4, 2 * bytes));
  const bits = new DataView(words.buffer);
  let length = 0;
  function name(value: string | bigint) {
    let index = names.get(value);
    if (index === undefined) {
      index = names.size + FIRST_NAME;
      names.set(value, index);
    }
    words[length++] = index;
  }
  function visit(value: unknown): void {
    if (typeof value === "number") {
      words[length++] = NUMBER;
      bits.setFloat64(length * 4, value);
      length += 2;
    } else if (typeof value === "string" || typeof value === "bigint") name(value);
    else if (typeof value === "boolean") words[length++] = value ? TRUE : FALSE;
    else if (value === undefined) words[length++] = UNDEFINED;
    else if (value === null) words[length++] = NULL;
    else if (typeof value === "object") record(value);
    else throw new TypeError("expected code data");
  }
  function record(value: object) {
    const known = objects.get(value);
    if (known !== undefined) {
      words[length++] = known;
      return;
    }
    objects.set(value, -objects.size - 1);
    if (Array.isArray(value)) {
      words[length++] = ARRAY;
      words[length++] = value.length;
    } else {
      const proto = Object.getPrototypeOf(value);
      if (proto === Map.prototype || proto === Set.prototype) {
        collection(value as Map<unknown, unknown> | Set<unknown>);
        return;
      }
      if (proto !== Object.prototype && proto !== null) throw new TypeError("expected a code record");
      words[length++] = RECORD;
    }
    for (const key of Object.keys(value)) {
      name(key);
      visit((value as Record<string, unknown>)[key]);
    }
    words[length++] = END;
  }
  // Pass inputs include import provenance and hidden runtime slots. Their
  // entries can refer to records elsewhere in the graph. Retain iteration order.
  function collection(value: Map<unknown, unknown> | Set<unknown>) {
    if (value instanceof Map) {
      words[length++] = MAP;
      for (const [key, item] of value) {
        visit(key);
        visit(item);
      }
    } else {
      words[length++] = SET;
      for (const item of value) visit(item);
    }
    words[length++] = END;
  }
  visit(root);
  if (length > words.length) return;
  return createHash("sha256")
    .update(serialize([...names.keys()]))
    .update(words.subarray(0, length))
    .digest();
}

// Remember the two most recent binary encodings of one input. The prefix is
// checksummed separately. The payload still has to match the structural
// digest and the project key before the caller can remember a new encoding.
const SIZE = 32;
const PREFIX = 4 * SIZE;

function codeKey(input: object, row: Buffer | undefined) {
  const data = serialize(input);
  if (data.length > LIMIT) return;
  const raw = hash(data);
  const valid = row && row.length > PREFIX && hash(row.subarray(SIZE, PREFIX)).equals(row.subarray(0, SIZE));
  const first = valid ? row.subarray(SIZE, 2 * SIZE) : undefined;
  const known = valid && (first?.equals(raw) || row.subarray(2 * SIZE, 3 * SIZE).equals(raw));
  const identity = known ? row.subarray(3 * SIZE, PREFIX) : structure(input, data.length);
  if (!identity) return;
  const payload = valid ? row.subarray(PREFIX) : undefined;
  const encode = (bytes: Uint8Array, other: Uint8Array = raw) => {
    const header = Buffer.concat([raw, other, identity]);
    return Buffer.concat([hash(header), header, bytes]);
  };
  return {
    identity,
    payload,
    encode,
    remember: !known && payload && first ? () => encode(payload, first) : undefined,
  };
}

// Serialization drops symbol keys and null prototypes and can canonicalize NaNs.
// Keep the exceptional fields of compiler-owned IR by reference in the same graph.
interface ExtraFields {
  dictionaries: object[];
  cells: object[];
  frozen: object[];
  numbers: [object, string, bigint][];
}
type Extras = ExtraFields & { brand: symbol | undefined; bits: DataView };

function portable(value: unknown, seen: Set<object>, extra?: Extras): boolean {
  if (typeof value === "number") return !Number.isNaN(value);
  if (!value || typeof value !== "object") return typeof value !== "function" && typeof value !== "symbol";
  if (seen.has(value)) return true;
  seen.add(value);
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return false;
  if (proto === null) extra?.dictionaries.push(value);
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === "length") continue;
    const field = Object.getOwnPropertyDescriptor(value, key)!;
    if (!field.enumerable || !("value" in field)) return false;
    if (typeof key !== "string") {
      if (!extra || key !== extra.brand || field.value !== true || array) return false;
      extra.cells.push(value);
    } else if (extra && Number.isNaN(field.value)) {
      extra.bits.setFloat64(0, field.value);
      extra.numbers.push([value, key, extra.bits.getBigUint64(0)]);
    } else if (!portable(field.value, seen, extra)) return false;
  }
  // The prepared-data owner distinguishes frozen records from records it must
  // copy. Record children first and restore this only after fixing up the graph.
  if (extra && Object.isFrozen(value)) extra.frozen.push(value);
  return true;
}

type Files = Pick<ReturnType<typeof openCacheDirectory>, "read" | "write">;
/** The command line can encode the two snapshots while the native driver runs.
 * Their files become visible only after a successful build. */
export class CommandWrites {
  private readonly writes: (() => void)[] = [];
  private readonly finishes: ((success: boolean) => void)[] = [];

  stage(files: Files): Files {
    return { read: files.read, write: (key, bytes) => this.writes.push(() => files.write(key, bytes)) };
  }
  register(finish: (success: boolean) => void) {
    this.finishes.push(finish);
  }
  prepare(success: boolean) {
    for (const finish of this.finishes.splice(0)) finish(success);
  }
  close(success: boolean) {
    this.prepare(false);
    const writes = this.writes.splice(0);
    if (success) for (const write of writes) write();
  }
}

// Serialization drops the freezes on startup plans and global bindings. This is a private
// deserialization of portable data (ordinary records and arrays with enumerable
// data fields only). Seal it once so typed preparation can retain the plans.
// The frozen check also stops at a shared record on subsequent visits.
function sealCommandData(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) sealCommandData(item);
  } else {
    for (const item of Object.values(value)) sealCommandData(item);
  }
}

export function commandStore(files: Files, key: Uint8Array): CommandStore {
  const rows = snapshotStore<Parameters<CommandStore["write"]>[0]>(files, key, (value) => portable(value, new Set()));
  return {
    read() {
      const row = rows.read();
      if (row) {
        const { startup, globals } = row.source.rest;
        sealCommandData(startup);
        for (const { binding } of globals) sealCommandData(binding);
      }
      return row;
    },
    write: rows.write,
  };
}

type Revision = Parameters<OptimizationStore["write"]>[1];

export function optimizationStore(files: Files, key: Uint8Array): OptimizationStore {
  return graphStore<Revision>(files, key);
}

// A single-file command can have two revisions. Prefer the one for
// this source length. A different direction at a recorded comparison
// can reuse source IR, but would evict the other operator's optimization.
// Probe the second revision only on that mismatch. The ordinary source,
// optimizer and code checks remain responsible for accepting any result.
export function commandStages(files: (name: string) => Files, graph: Uint8Array, text?: string) {
  const preferred = text === undefined ? 0 : text.length % 2;
  const keyFor = (slot: number) => serialize([graph, slot]);
  let key = keyFor(preferred);
  const middle = files("middle");
  const optimization: OptimizationStore = {
    read(brand) {
      const current = optimizationStore(middle, key).read(brand);
      const source = current?.source;
      if (
        text === undefined ||
        !source ||
        source.text.length !== text.length ||
        source.bounds.every(({ operator }) => source.text[operator] === text[operator])
      )
        return current;
      const second = keyFor(1 - preferred);
      const other = optimizationStore(middle, second).read(brand);
      if (other?.source && other.source.text.length !== text.length) return current;
      key = second;
      // Prime a free slot from the current source, even on the first change.
      return other ?? current;
    },
    write: (brand, revision) => optimizationStore(middle, key).write(brand, revision),
  };
  return {
    optimization,
    linear: (input) => linearCodeStore(files("linear"), key)(input),
    passes: (input) => commandPassStore(files("passes"), key)(input),
  } satisfies { optimization: OptimizationStore; linear: LinearCodeStore; passes: CommandPassStore };
}

/** One file per command. The digest also binds the code to its exact neutral input.
 * The key contains data fields only. Position-bearing and pre-encoded bodies never enter this store. */
export function linearCodeStore(files: Files, key: Uint8Array): LinearCodeStore {
  return codeStore<StoredCode>(files, key);
}

export function commandPassStore(files: Files, key: Uint8Array): CommandPassStore {
  return codeStore<SavedPasses>(files, key);
}

function codeStore<T>(files: Files, key: Uint8Array) {
  return (input: object) => {
    try {
      const match = codeKey(input, files.read(key));
      if (!match) return;
      const snapshots: Files = {
        read: () => match.payload,
        write: (name, bytes) => files.write(name, match.encode(typeof bytes === "string" ? Buffer.from(bytes) : bytes)),
      };
      const rows = graphStore<T>(snapshots, key, match.identity);
      return {
        read() {
          const value = rows.read(undefined);
          if (value && match.remember) files.write(key, match.remember());
          return value;
        },
        write: (code: T) => rows.write(undefined, code),
      };
    } catch {
      // Unrepresentable or exceptionally deep input takes the normal compiler path.
      return;
    }
  };
}

function graphStore<T>(files: Files, key: Uint8Array, input?: Uint8Array) {
  type Packet = ExtraFields & { revision: T };
  const bits = new DataView(new ArrayBuffer(8));
  const rows = snapshotStore<Packet>(files, key, () => true, input);
  return {
    read(brand: symbol | undefined) {
      const row = rows.read();
      if (!row) return;
      for (const record of row.dictionaries) Object.setPrototypeOf(record, null);
      if (brand)
        for (const record of row.cells) Object.defineProperty(record, brand, { value: true, enumerable: true });
      for (const [object, field, number] of row.numbers) {
        bits.setBigUint64(0, number);
        Reflect.set(object, field, bits.getFloat64(0));
      }
      for (const value of row.frozen) Object.freeze(value);
      return row.revision;
    },
    write(brand: symbol | undefined, revision: T) {
      const packet: Packet = { revision, dictionaries: [], cells: [], numbers: [], frozen: [] };
      try {
        if (portable(revision, new Set(), { ...packet, brand, bits })) rows.write(packet);
      } catch {
        // An exceptionally deep graph cannot be saved.
      }
    },
  };
}

/** The loader stores only strings, booleans and sets of specifier strings in this map. */
export function importStore(files: Files, key: Uint8Array) {
  return snapshotStore<PreviousImports>(files, key, (rows) => rows.size > 1);
}

function snapshotStore<T>(files: Files, key: Uint8Array, accepts: (snapshot: T) => boolean, input?: Uint8Array) {
  const digest = (data: Uint8Array) => {
    const hash = createHash("sha256").update(key);
    if (input) hash.update(input);
    return hash.update(data).digest();
  };
  return {
    read(): T | undefined {
      const row = files.read(key);
      if (!row || row.length <= 32) return;
      const data = row.subarray(32);
      if (!digest(data).equals(row.subarray(0, 32))) return;
      try {
        return deserialize(data);
      } catch {
        return;
      }
    },
    write(snapshot: T) {
      try {
        if (!accepts(snapshot)) return;
        const data = serialize(snapshot);
        files.write(key, Buffer.concat([digest(data), data]));
      } catch {
        // An oversized or unsupported snapshot is just a miss on the next invocation.
      }
    },
  };
}
