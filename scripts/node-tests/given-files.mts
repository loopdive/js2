// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The files that one of Node's tests finds in the file system of its program: its own, and the fixtures it names. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** A call of `test/common/fixtures.js` with its arguments. */
const FIXTURE_CALL = /\bfixtures\.(path|fileURL|readSync|readKey)\(([^)]*)\)/g;
const LITERALS = /^[\s,[\]]*(?:(?:'[^']*'|"[^"]*")[\s,[\]]*)+$/;
const LITERAL = /'([^'\n]*)'|"([^"\n]*)"/g;

const isKey = (name: string): boolean => /^[\w-]+\.pem$/.test(name);
const keyPath = (name: string): string => join("keys", name);

/** The paths under `test/fixtures` that `source` names with literals. */
function fixturesNamed(source: string): string[] {
  const literals = (text: string) => [...text.matchAll(LITERAL)].map(([, single, double]) => single ?? double!);
  const named = [...source.matchAll(FIXTURE_CALL)].flatMap(([, method, list]) => {
    // A name that the test computes: any key whose name it spells somewhere can be meant.
    if (!LITERALS.test(list!)) return method === "readKey" ? literals(source).filter(isKey).map(keyPath) : [];
    // An encoding can follow the path, which then names no file.
    const parts = literals(list!);
    const isJoined = method === "path" || method === "fileURL" || list!.trimStart().startsWith("[");
    return join(method === "readKey" ? "keys" : "", ...(isJoined ? parts : parts.slice(0, 1)));
  });
  return source.includes("utf8TestTextPath") ? [...named, "utf8_test_text.txt"] : named;
}

function filesAt(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { recursive: true, encoding: "utf8" })
    .map((name) => join(path, name))
    .filter((file) => existsSync(file) && statSync(file).isFile());
}

/** By name, the bytes as the characters of a string (`latin1`). */
export function givenFiles(sources: readonly string[], checkout: string): Record<string, string> {
  const fixtures = sources
    .filter((file) => !file.endsWith(".json"))
    .flatMap((file) => fixturesNamed(readFileSync(file, "utf8")))
    .flatMap((name) => filesAt(join(checkout, "test/fixtures", name)));
  return Object.fromEntries(
    [...new Set([...sources, ...fixtures])].map((file) => [file, readFileSync(file, "latin1")]),
  );
}
