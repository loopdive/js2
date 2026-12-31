// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { virtualFilename } from "../shared/contracts/virtual-filename.js";

type GuestFile = string | { readonly text: string; readonly mode: number };
export type PrivateFiles = boolean | Readonly<Record<string, GuestFile>>;

function checkedFile(file: GuestFile): GuestFile | undefined {
  if (typeof file === "string") return file;
  if (!file || typeof file !== "object" || Array.isArray(file)) return undefined;
  const { text, mode } = file;
  if (typeof text !== "string" || !Number.isInteger(mode) || mode < 0 || mode > 0o777) return undefined;
  return { text, mode };
}

/** Only guest text files, never paths to read on the build machine. */
export function privateFileError(files?: PrivateFiles): string | undefined {
  if (files === undefined || typeof files === "boolean") return undefined;
  if (!files || typeof files !== "object" || Array.isArray(files))
    return "privateFs requires a boolean or guest file map";
  const encoder = new TextEncoder();
  for (const [path, file] of Object.entries(files)) {
    if (path.split("/").some((part) => encoder.encode(part).length > 255))
      return "privateFs filename exceeds 255 bytes";
    if (checkedFile(file) === undefined || path !== virtualFilename(path.slice(1)))
      return `Invalid privateFs file: ${path}`;
    if (path === "/tmp") return "privateFs cannot replace the /tmp directory";
    for (let i = path.indexOf("/", 1); i >= 0; i = path.indexOf("/", i + 1)) {
      if (Object.hasOwn(files, path.slice(0, i))) return `privateFs file used as directory: ${path.slice(0, i)}`;
    }
  }
  return undefined;
}

/** The in-memory binding reads givenFiles as byte strings when first loaded. */
export function privateFileSetup(files?: PrivateFiles): string {
  if (!files) return "";
  const bytes: Record<string, GuestFile> = {};
  const encoder = new TextEncoder();
  if (files !== true) {
    for (const [path, input] of Object.entries(files)) {
      // An option getter can return a different value after the initial validation.
      const file = checkedFile(input);
      if (file === undefined) throw new Error(`Invalid privateFs file: ${path}`);
      const text = typeof file === "string" ? file : file.text;
      const encoded = Array.from(encoder.encode(text), (byte) => String.fromCharCode(byte)).join("");
      bytes[path] = typeof file === "string" ? encoded : { text: encoded, mode: file.mode };
    }
  }
  return `load.library.givenFiles = ${JSON.stringify(bytes)};\n`;
}
