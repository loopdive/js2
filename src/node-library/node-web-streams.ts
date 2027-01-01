// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10798) Whether a program needs the web streams of Node's library in place of js2's own, which has fewer classes. */
import { ts } from "../ts-api.js";
import { globalMember, globalObjectNames } from "./global-object.js";
import type { NodeImport } from "./module-files.js";
import { isMemberName } from "./module-names.js";
import { WEB_STREAM_CLASSES, WEB_STREAMS } from "./web-stream-names.js";

/** Calls that hand streams from Node's library to the program or back. */
const HANDED_OVER = /\b(?:fromWeb|toWeb|readableWebStream)\b/;

const LACKING: ReadonlySet<string> = new Set(WEB_STREAM_CLASSES.lacking);

/** Whether the file does more with the global class that the import stands for than to ask whether there is one. */
function needsClass({ source, names, ofGlobalObject }: NodeImport): boolean {
  const name = ofGlobalObject ?? names[0]!;
  if (!LACKING.has(name)) return false;
  const globalObject = globalObjectNames(source);
  const visit = (node: ts.Node): boolean => {
    const isRead = ofGlobalObject
      ? globalMember(node, globalObject) === name
      : ts.isIdentifier(node) && node.text === name && !isMemberName(node) && !ts.isPartOfTypeNode(node);
    if (isRead && !ts.isTypeOfExpression(node.parent)) return true;
    return ts.forEachChild(node, visit) ?? false;
  };
  return visit(source);
}

/**
 * `imports` without the global streams where js2's own are enough for all files. One program has one class for each name,
 * so that `instanceof` answers the same everywhere.
 */
export function withStreamsAsNeeded<Import extends NodeImport>(
  imports: readonly Import[],
  texts: readonly string[],
): readonly Import[] {
  const ofStreams = imports.filter(({ id, typeOnly }) => id === WEB_STREAMS && !typeOnly);
  const globals = ofStreams.filter(({ place }) => typeof place === "string");
  const needsNodes =
    ofStreams.length > globals.length ||
    globals.some(needsClass) ||
    (globals.length > 0 && texts.some((text) => HANDED_OVER.test(text)));
  return needsNodes ? imports : imports.filter(({ id, place }) => id !== WEB_STREAMS || typeof place !== "string");
}
