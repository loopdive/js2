// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9375) A literal used solely as a fixed-width field can be written
// again without changing the address of any object in the static heap.
import type { PhysicalModuleStorage } from "./module-reservations.js";

type Segments = PhysicalModuleStorage["dataSegments"];
type Segment = Segments[number];
interface Image {
  start: number;
  bytes: number[];
  /** Triples of image-relative byte offset, width and input number. */
  writes: number[];
}
export type SavedSegments = (Omit<Segment, "bytes"> & { bytes: number[] })[] | Image;
const LIMIT = 256 * 1024;

/** Keep every other use observable, including a sequence length or a boxed primitive. */
export class ImageWord {
  readonly type = { kind: "i32" } as const;
  constructor(
    readonly instruction: { value: number },
    readonly index: number,
  ) {}
  get value() {
    return this.instruction.value;
  }
}

export class ImageInputs {
  readonly indices = new Map<object, number>();
  readonly #writes: number[] = [];
  #owner?: object;
  #segments?: Segments;
  #image?: Uint8Array;
  #start = 0;
  #invalid = false;

  constructor(
    words: readonly { op: string }[],
    readonly values: readonly number[],
  ) {
    for (const [i, word] of words.entries()) if (word.op === "i32.const") this.indices.set(word, i);
  }

  write(owner: object, at: number, width: number, word: ImageWord) {
    if ((this.#owner && this.#owner !== owner) || this.#segments || this.#writes.length >= LIMIT) this.#invalid = true;
    if (this.#invalid) return word.value;
    this.#owner = owner;
    this.#writes.push(at, width, word.index);
    return this.values[word.index]!;
  }

  finish(owner: object, image: Uint8Array, start: number, segments: Segments) {
    if (owner !== this.#owner) return;
    if (this.#segments) this.#invalid = true;
    this.#segments = segments;
    this.#start = start;
    this.#image = image.subarray(start);
  }

  save(segments: Segments): SavedSegments | undefined {
    if (this.#invalid) return;
    if (!this.#owner) {
      if (segments.reduce((n, s) => n + s.bytes.length, 0) > LIMIT) return;
      return segments.map((s) => ({ ...s, bytes: Array.from(s.bytes) }));
    }
    const image = this.#image,
      start = this.#start,
      writes = this.#writes;
    // A caller may have run startup, changed the image or discarded it.
    // Accept only the actual segment list produced by this single layout.
    if (!image || this.#segments !== segments || image.length > LIMIT) return;
    for (let i = 0; i < writes.length; i += 3) {
      const offset = writes[i]! - start;
      if (offset < 0 || offset + writes[i + 1]! > image.length) return;
      writes[i] = offset;
    }
    return { start, bytes: Array.from(image), writes };
  }
}

export let imageInputs: ImageInputs | undefined;
export function observingImage<T>(inputs: ImageInputs, run: () => T) {
  const prior = imageInputs;
  imageInputs = inputs;
  try {
    return run();
  } finally {
    imageInputs = prior;
  }
}

export function restoreSegments(saved: SavedSegments, values: readonly number[]): Segments {
  if (Array.isArray(saved)) return saved.map((s) => ({ ...s, bytes: Uint8Array.from(s.bytes) }));
  const { start, writes } = saved;
  const bytes = Uint8Array.from(saved.bytes);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < writes.length; i += 3) {
    const at = writes[i]!,
      width = writes[i + 1]!,
      value = values[writes[i + 2]!]!;
    if (width === 1) view.setInt8(at, value);
    else if (width === 2) view.setInt16(at, value, true);
    else view.setInt32(at, value, true);
  }
  // Zero runs can appear or disappear. Use the same splitting rule as
  // a fresh link, including omitted trailing bytes and the reserved base.
  return nonZeroSegments(bytes, 0, start);
}

/** More zeros than another segment's header has bytes. */
const SPLITTING_ZEROS = 64;
/** Engines take 100,000 segments, and a library that joins the module brings its own. */
const MOST_SEGMENTS = 50_000;
/** The bytes from `start` on that are not zero, as memory is already. Only longer runs of zeros split a large image. */
export function nonZeroSegments(
  image: Uint8Array,
  start: number,
  base = 0,
  splittingZeros = SPLITTING_ZEROS,
): PhysicalModuleStorage["dataSegments"] {
  const segments: { offset: number; bytes: Uint8Array }[] = [];
  let offset = start;
  let end = start;
  const close = (): void => {
    if (end > offset) segments.push({ offset: base + offset, bytes: image.subarray(offset, end) });
  };
  for (let at = start; at < image.length; at++) {
    if (image[at] === 0) continue;
    if (at - end >= splittingZeros) {
      close();
      offset = at;
    }
    end = at + 1;
  }
  close();
  return segments.length > MOST_SEGMENTS ? nonZeroSegments(image, start, base, splittingZeros * 2) : segments;
}
