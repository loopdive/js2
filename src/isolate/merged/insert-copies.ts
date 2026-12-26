// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9655) Puts copies into the sources where an object goes to a box that changes it. */
import type * as TS from "typescript";
import { ts } from "../../ts-api.js";
import { relativePath } from "../parse-file.js";
import { COPY, copySource, typedArraysIn } from "./copy.js";
import type { Crossing } from "./crossings.js";

/** The file with the function that copies for one box, and the name of that function in other files. */
const copierFile = (index: number): string => `js2-copies/${index}.js`;
const copierName = (index: number): string => `${COPY}${index}`;

/** What a call of the copying function gives belongs to the box that it copies for. */
export function copierOf(node: TS.Node): string | undefined {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return undefined;
  const { text } = node.expression;
  return text.startsWith(COPY) && text !== COPY ? copierFile(Number(text.slice(COPY.length))) : undefined;
}

/** Whether the program uses a name that stands for a copying function. */
export const isReserved = (node: TS.Node): boolean => ts.isIdentifier(node) && node.text.startsWith(COPY);

/**
 * The sources with a call of the copying function around each value, and that function for every box that needs it, which
 * is added to `boxes`.
 */
export function withCopies(
  files: Readonly<Record<string, string>>,
  copies: readonly Crossing[],
  boxes: Map<string, string>,
): Record<string, string> {
  const result = { ...files };
  const source = copySource(typedArraysIn(Object.values(files)));
  const receivers = [...new Set(copies.map(({ to }) => to))];
  for (const [index, box] of receivers.entries()) {
    const file = copierFile(index);
    if (Object.hasOwn(files, file)) throw new Error(`Cannot keep objects apart: the name ${file} is reserved`);
    boxes.set(file, box);
    result[file] = source;
  }
  for (const file of Object.keys(files)) {
    const here = copies.filter(({ value }) => value.getSourceFile().fileName === file);
    if (here.length === 0) continue;
    const imports = [...new Set(here.map(({ to }) => receivers.indexOf(to)))].map(
      (index) => `import { ${COPY} as ${copierName(index)} } from "${relativePath(file, copierFile(index))}"; `,
    );
    result[file] = imports.join("") + wrapped(files[file]!, here, ({ to }) => copierName(receivers.indexOf(to)));
  }
  return result;
}

function wrapped(text: string, copies: readonly Crossing[], copier: (crossing: Crossing) => string): string {
  const inserts = copies.flatMap((crossing) => {
    const { value } = crossing;
    const [start, end] = [value.getStart(), value.end];
    // Of values that start or end at the same place, the longer one is outside.
    return [
      { at: start, order: -end, text: `${copier(crossing)}(` },
      { at: end, order: -start - text.length, text: ")" },
    ];
  });
  inserts.sort((a, b) => a.at - b.at || a.order - b.order);
  let result = "";
  let copied = 0;
  for (const { at, text: added } of inserts) {
    result += text.slice(copied, at) + added;
    copied = at;
  }
  return result + text.slice(copied);
}
