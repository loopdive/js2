// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10042) Links that open the playground with a program. The program is in the hash, which no server gets to see. */

/** The files of a program by name, the one that starts it first. */
export type LinkedProgram = Readonly<Record<string, string>>;

export const isSourceName = (name: string): boolean => /^[\w-]+\.(?:js|ts|py)$/.test(name);

/** The address of `program` in the playground at `playground`. */
export function programLink(playground: string, program: LinkedProgram): string {
  const values = new URLSearchParams();
  for (const [name, text] of Object.entries(program)) {
    values.append("file", name);
    values.append("code", text);
  }
  return `${playground}#${values}`;
}

/** The program that the hash of an address names. */
export function linkedProgram(hash: string): LinkedProgram | undefined {
  const values = new URLSearchParams(hash.slice(1));
  const names = values.getAll("file");
  const texts = values.getAll("code");
  if (texts.length === 0) return undefined;
  if (names.length === texts.length && names.every(isSourceName))
    return Object.fromEntries(names.map((name, at) => [name, texts[at]!]));
  return { "program.ts": texts[0]! };
}
