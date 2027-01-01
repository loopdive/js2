// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The text form of keys and certificates (RFC 7468): a name, lines of base64, the name again. */

export interface PemText {
  readonly label: string;
  /** Lines before the bytes, which an older form of locked keys has. */
  readonly headers: ReadonlyMap<string, string>;
  readonly base64: string;
}

/** The texts whose label `isWanted`, up to the first that is broken. */
export function* readPems(text: string, isWanted: (label: string) => boolean): Generator<PemText, void, void> {
  const lines = text.split(/\r?\n/).map((line) => line.trimEnd());
  for (let start = 0; start < lines.length; start++) {
    const label = /^-----BEGIN (.+)-----$/.exec(lines[start]!)?.[1];
    if (label === undefined || !isWanted(label)) continue;
    const end = lines.indexOf(`-----END ${label}-----`, start);
    if (end < 0) return;
    const headers = new Map<string, string>();
    let at = start + 1;
    for (let colon = lines[at]!.indexOf(":"); colon > 0; colon = lines[++at]!.indexOf(":"))
      headers.set(lines[at]!.slice(0, colon), lines[at]!.slice(colon + 1).trim());
    const base64 = lines.slice(at, end).join("");
    if (!/^[A-Za-z0-9+/\s]*={0,2}$/.test(base64)) return;
    yield { label, headers, base64 };
    start = end;
  }
}
/** The first of them, or undefined. */
export const readPem = (text: string, isWanted: (label: string) => boolean): PemText | undefined =>
  readPems(text, isWanted).next().value ?? undefined;

export function writePem(label: string, base64: string, headers: readonly string[] = []): string {
  const before = headers.length > 0 ? [...headers, ""] : [];
  const lines = base64.match(/.{1,64}/g) ?? [];
  return [`-----BEGIN ${label}-----`, ...before, ...lines, `-----END ${label}-----`, ""].join("\n");
}
