// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) The host of a URL (URL Standard §3.5, §3.6), after the parser of `scripts/node-lib/runtime/bindings/url.js`. */
import { asciiDomain } from "./domain.js";
import { CONTROLS, escapeText, unescapeText } from "./percent-encoding.js";

const FORBIDDEN_HOST = /[\0\t\n\r #/:<>?@[\\\]^|]/;
const FORBIDDEN_DOMAIN = /[\0-\x20#%/:<>?@[\\\]^|\x7f]/;

/** A part of an IPv4 address, decimal, octal or hexadecimal; NaN for what is no number. */
function ipv4Number(text: string): number {
  if (/^0x[0-9a-f]*$/i.test(text)) return text.length === 2 ? 0 : parseInt(text, 16);
  if (/^0[0-7]+$/.test(text)) return parseInt(text, 8);
  return /^(?:0|[1-9][0-9]*)$/.test(text) ? Number(text) : NaN;
}

/** The address of a host whose last part is a number, or null. */
function parseIpv4(host: string): string | null {
  const parts = host.split(".");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  if (parts.length > 4) return null;
  const numbers = parts.map(ipv4Number);
  const last = numbers.pop()!;
  if (!(last < 256 ** (4 - numbers.length)) || !numbers.every((number) => number < 256)) return null;
  const address = numbers.reduce((sum, number, index) => sum + number * 256 ** (3 - index), last);
  return [3, 2, 1, 0].map((power) => Math.floor(address / 256 ** power) % 256).join(".");
}

/** The groups of one side of `::`, or null. Only the end of the address may hold an IPv4 address. */
function ipv6Groups(text: string, isEnd: boolean): number[] | null {
  const groups: number[] = [];
  if (text === "") return groups;
  const parts = text.split(":");
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (/^[0-9a-f]{1,4}$/i.test(part)) {
      groups.push(parseInt(part, 16));
      continue;
    }
    const match =
      isEnd && index === parts.length - 1 ? /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(part) : null;
    const bytes = match === null ? [] : match.slice(1);
    if (bytes.length === 0 || bytes.some((byte) => Number(byte) > 255 || /^0./.test(byte))) return null;
    groups.push(Number(bytes[0]) * 256 + Number(bytes[1]), Number(bytes[2]) * 256 + Number(bytes[3]));
  }
  return groups;
}

const hex = (groups: readonly number[]): string => groups.map((group) => group.toString(16)).join(":");

/** The address, its first longest run of two or more zeros written as `::`; null for what is none. */
function parseIpv6(text: string): string | null {
  const sides = text.split("::");
  if (sides.length > 2) return null;
  const head = ipv6Groups(sides[0]!, sides.length === 1);
  const tail = sides.length === 1 ? [] : ipv6Groups(sides[1]!, true);
  if (head === null || tail === null) return null;
  const zeros = 8 - head.length - tail.length;
  if (sides.length === 1 ? zeros !== 0 : zeros < 1) return null;
  const groups = [...head, ...new Array<number>(zeros).fill(0), ...tail];
  let start = -1;
  let length = 1;
  for (let index = 0; index < groups.length; index++) {
    let end = index;
    while (groups[end] === 0) end++;
    if (end - index > length) {
      start = index;
      length = end - index;
    }
    index = end;
  }
  return start < 0 ? `[${hex(groups)}]` : `[${hex(groups.slice(0, start))}::${hex(groups.slice(start + length))}]`;
}

/** The host as it is written, or null; `isSpecial`: of a URL whose hosts are domains. */
export function parseHost(text: string, isSpecial: boolean): string | null {
  if (text.startsWith("[")) return text.endsWith("]") ? parseIpv6(text.slice(1, -1)) : null;
  if (!isSpecial) return FORBIDDEN_HOST.test(text) ? null : escapeText(text, CONTROLS);
  const domain = asciiDomain(unescapeText(text));
  if (domain === "" || FORBIDDEN_DOMAIN.test(domain)) return null;
  return /(?:^|\.)(?:[0-9]+|0x[0-9a-f]*)\.?$/i.test(domain) ? parseIpv4(domain) : domain;
}
