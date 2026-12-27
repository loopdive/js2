// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10042) Links that open the playground with a program. The program is in the hash, which no server gets to see. */

export interface LinkedProgram {
  readonly fileName: string;
  readonly text: string;
}

const FILE_NAME = /^[\w-]+\.(?:js|ts|py)$/;

/** The address of `program` in the playground at `playground`. */
export function programLink(playground: string, { fileName, text }: LinkedProgram): string {
  return `${playground}#${new URLSearchParams({ file: fileName, code: text })}`;
}

/** The program that the hash of an address names. */
export function linkedProgram(hash: string): LinkedProgram | undefined {
  const values = new URLSearchParams(hash.slice(1));
  const text = values.get("code");
  if (text === null) return undefined;
  const fileName = values.get("file") ?? "";
  return { fileName: FILE_NAME.test(fileName) ? fileName : "program.ts", text };
}
