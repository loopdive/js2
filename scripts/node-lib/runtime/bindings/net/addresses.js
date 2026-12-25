// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** IP addresses as text, in the one spelling that Linux prints. */
const MAPPED = "::ffff:";

/** The eight numbers of an IPv6 address, or undefined for a text that is none. */
function groupsOf(text) {
  let address = text.split("%")[0];
  const [, ipv4] = /:(\d+\.\d+\.\d+\.\d+)$/.exec(address) ?? [];
  if (ipv4 !== undefined) {
    const [a, b, c, d] = ipv4.split(".").map(Number);
    address = `${address.slice(0, -ipv4.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = address.split("::").map((part) => (part === "" ? [] : part.split(":")));
  const zeros = tail === undefined ? [] : new Array(8 - head.length - tail.length).fill("0");
  const groups = [...head, ...zeros, ...(tail ?? [])].map((group) => parseInt(group, 16));
  return groups.length === 8 && groups.every((group) => group >= 0 && group <= 0xffff) ? groups : undefined;
}

/** RFC 5952: the first of the longest runs of zeros, if longer than one, is `::`. */
function textOf(groups) {
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const [high, low] = groups.slice(6);
    return `${MAPPED}${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  let start = -1;
  let length = 1;
  for (let index = 0; index < 8; index++) {
    let end = index;
    while (groups[end] === 0) end++;
    if (end - index > length) [start, length] = [index, end - index];
  }
  const hex = groups.map((group) => group.toString(16));
  if (start < 0) return hex.join(":");
  return `${hex.slice(0, start).join(":")}::${hex.slice(start + length).join(":")}`;
}

const isIPv4 = (address) => /^\d+(\.\d+){3}$/.test(address) && address.split(".").every((part) => Number(part) <= 255);

/** The address in its one spelling, or undefined for a text that is none. */
function canonical(address) {
  if (isIPv4(address)) return address;
  if (!address.includes(":")) return undefined;
  const groups = groupsOf(address);
  return groups && textOf(groups);
}

/** The IPv4 address in one that IPv6 maps it to, else the address itself. */
const unmapped = (address) => (address.startsWith(MAPPED) ? address.slice(MAPPED.length) : address);
const isAny = (address) => address === "0.0.0.0" || address === "::";
/** Whether an address leads to this machine; js2 reaches no other. */
const isLocal = (address) => isAny(address) || address === "::1" || unmapped(address).startsWith("127.");
const isMulticast = (address) => {
  if (!isIPv4(address)) return /^ff/i.test(address);
  const first = Number(address.split(".")[0]);
  return first >= 224 && first <= 239;
};

module.exports = { MAPPED, groupsOf, isIPv4, canonical, unmapped, isAny, isLocal, isMulticast };
