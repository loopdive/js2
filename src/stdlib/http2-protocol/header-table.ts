// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The headers that both ends of a connection know by a number (RFC 7541, section 2.3 and appendix A). */
import { HeaderError } from "./header-error.js";

export interface Header {
  readonly name: string;
  readonly value: string;
}

const STATIC: Header[] = (
  ":authority|:method=GET|:method=POST|:path=/|:path=/index.html|:scheme=http|:scheme=https|:status=200|:status=204|" +
  ":status=206|:status=304|:status=400|:status=404|:status=500|accept-charset|accept-encoding=gzip, deflate|" +
  "accept-language|accept-ranges|accept|access-control-allow-origin|age|allow|authorization|cache-control|" +
  "content-disposition|content-encoding|content-language|content-length|content-location|content-range|content-type|" +
  "cookie|date|etag|expect|expires|from|host|if-match|if-modified-since|if-none-match|if-range|if-unmodified-since|" +
  "last-modified|link|location|max-forwards|proxy-authenticate|proxy-authorization|range|referer|refresh|retry-after|" +
  "server|set-cookie|strict-transport-security|transfer-encoding|user-agent|vary|via|www-authenticate"
)
  .split("|")
  .map((entry) => {
    const [name, value = ""] = entry.split("=");
    return { name: name!, value };
  });
/** The first number of each name, and of each name with its value. */
const staticNames = new Map<string, number>();
const staticHeaders = new Map<string, number>();
for (const [index, { name, value }] of STATIC.entries()) {
  if (!staticNames.has(name)) staticNames.set(name, index + 1);
  staticHeaders.set(`${name}=${value}`, index + 1);
}

/** What an entry counts for beside its characters. */
const OVERHEAD = 32;
export const sizeOf = (name: string, value: string): number => name.length + value.length + OVERHEAD;

export class HeaderTable {
  /** The oldest first; the number of the newest is the first after the static ones. */
  #entries: Header[] = [];
  /** Those before this place have made room; they go when they are half of all, so that each is moved only once. */
  #start = 0;
  size = 0;
  #limit: number;

  constructor(limit: number) {
    this.#limit = limit;
  }

  get limit(): number {
    return this.#limit;
  }

  set limit(limit: number) {
    this.#limit = limit;
    this.#makeRoom(0);
  }

  #makeRoom(size: number): void {
    for (; this.size + size > this.#limit && this.#start < this.#entries.length; this.#start++) {
      const { name, value } = this.#entries[this.#start]!;
      this.size -= sizeOf(name, value);
    }
    if (this.#start * 2 <= this.#entries.length) return;
    this.#entries = this.#entries.slice(this.#start);
    this.#start = 0;
  }

  /** One that is larger than the whole table leaves it empty. */
  add(header: Header): void {
    const size = sizeOf(header.name, header.value);
    this.#makeRoom(size);
    if (size > this.#limit) return;
    this.#entries.push(header);
    this.size += size;
  }

  at(index: number): Header {
    const place = this.#entries.length + STATIC.length - index;
    const header = index <= STATIC.length ? STATIC[index - 1] : place < this.#start ? undefined : this.#entries[place];
    if (header === undefined) throw new HeaderError();
    return header;
  }

  /** The number of the header, negative where only its name is known, 0 where nothing is. */
  find(name: string, value: string): number {
    const whole = staticHeaders.get(`${name}=${value}`);
    if (whole !== undefined) return whole;
    let named = staticNames.get(name) ?? 0;
    for (let place = this.#entries.length - 1; place >= this.#start; place--) {
      const entry = this.#entries[place]!;
      if (entry.name !== name) continue;
      const index = STATIC.length + this.#entries.length - place;
      if (entry.value === value) return index;
      if (named === 0) named = index;
    }
    return -named;
  }
}
