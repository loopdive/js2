// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * js2's lean `http` (`scripts/node-lib/runtime/lean/`) for a server that uses nothing beyond it: files of the program
 * rather than functions of a library, so that the compiler sees requests and answers together with what handles them.
 */
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import type { LibraryFiles } from "./library-file.js";
import { leanModule } from "./lean-module.js";
import { isMemberName } from "./module-names.js";
import { isText, memberOf, words } from "./named-members.js";
import { BUFFER, LEAN_BUFFER } from "./lean-buffer.js";
import { moduleFile } from "../shared/contracts/node-library-files.js";

export const HTTP = "http";
export const LEAN_PARTS = "lean/";
const START = `${LEAN_PARTS}http`;

/** Of the module: what it has. Its classes are Node's only by name. */
const MEMBERS = words("METHODS STATUS_CODES createServer maxHeaderSize");

/** Node's modules that no request, answer or server goes to: those of js2 are no streams and no emitters of Node. */
const BESIDE = words(
  `assert assert/strict buffer constants fs fs/promises http os path path/posix path/win32 perf_hooks punycode
  querystring string_decoder sys timers timers/promises url util util/types`,
);

/** Names of members that requests, answers, sockets and servers of Node have and these lack (#9510). */
const LACKING = words(
  `addTrailers assignSocket bufferSize bytesRead bytesWritten chunkedEncoding client closed compose connecting cork
  detachSocket dropMaxConnection eventNames getConnections getMaxListeners getRawHeaderNames headersDistinct
  localAddress localFamily localPort maxConnections maxHeadersCount maxRequestsPerSocket pipe prependListener
  prependOnceListener rawListeners rawTrailers read readable readableAborted readableDidRead readableEncoding
  readableFlowing readableHighWaterMark readableLength readableObjectMode readyState ref resetAndDestroy
  setMaxListeners setTimeout signal strictContentLength timeout toArray trailers trailersDistinct uncork unpipe unref
  useChunkedEncodingByDefault wrap writable writableAborted writableCorked writableHighWaterMark writableLength
  writableNeedDrain writableObjectMode writeEarlyHints writeHeader writeInformation writeProcessing
  allowHalfOpen highWaterMark insecureHTTPParser joinDuplicateHeaders noDelay optimizeEmptyRequests
  rejectNonStandardBodyWrites requireHostHeader shouldUpgradeCallback uniqueHeaders
  _events _handle _hasBody _header _headerSent _headers _implicitHeader _readableState _send _sent100 _writableState`,
);
const LACKING_EVENTS = words(
  "checkContinue checkExpectation clientError connect connection dropRequest lookup pipe readable ready unpipe upgrade",
);
/** What it takes in the objects for `createServer` and `listen`. */
const OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  createServer: words("headersTimeout keepAliveTimeout keepAliveTimeoutBuffer requestTimeout"),
  listen: words("host port"),
};
const ENCODING = /^(utf-?8|latin1)$/i;
const PORT = /^\d+$/;
const LISTENS = /^(addListener|off|on|once|removeListener)$/;

/** Members that are the socket. */
const SOCKETS = words("connection socket");
/** What a socket of a request or an answer has. */
const SOCKET = words(
  `addListener destroy destroySoon destroyed emit off on once remoteAddress remoteFamily remotePort removeListener
  setKeepAlive setNoDelay`,
);

/** Whether a call of a member or function `name` with these `args` asks for something that is not there. */
function isCallBeyond(name: string, args: readonly ts.Expression[]): boolean {
  const [first] = args;
  if (LISTENS.test(name)) return !isText(first) || LACKING_EVENTS.has(first.text);
  if (name === "setEncoding") return !isText(first) || !ENCODING.test(first.text);
  // A path.
  if (name === "listen" && isText(first)) return !PORT.test(first.text);
  const options = OPTIONS[name];
  if (options === undefined || first === undefined) return false;
  if (!ts.isObjectLiteralExpression(first)) return name === "createServer" && args.length > 1;
  return first.properties.some(({ name: key }) => key === undefined || !options.has(key.getText()));
}

/** Whether `node`, a socket, is handed on, or something is taken of it that is not there. */
const isSocketBeyond = (node: ts.Node): boolean => !SOCKET.has(memberOf(node.parent) ?? "");

/** Whether `source` names something that a server of Node has and the lean one lacks, of whatever object. */
function goesBeyond(source: ts.SourceFile): boolean {
  const isLacking = (name: string): boolean => LACKING.has(name) || SOCKETS.has(name);
  const visit = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node)) return isMemberName(node) && LACKING.has(node.text);
    const member = memberOf(node);
    if (member !== undefined && (LACKING.has(member) || (SOCKETS.has(member) && isSocketBeyond(node)))) return true;
    if (ts.isBindingElement(node) && isLacking((node.propertyName ?? node.name).getText())) return true;
    // It becomes an option of a server.
    if (ts.isObjectLiteralElementLike(node) && node.name?.getText() === "maxHeaderSize") return true;
    if (ts.isCallExpression(node)) {
      const callee = skipOuterExpressions(node.expression);
      if (isCallBeyond(memberOf(callee) ?? callee.getText(), node.arguments)) return true;
    }
    return ts.forEachChild(node, visit) ?? false;
  };
  return visit(source);
}

/** Whether the lean `http` does for a program that takes these `members` of it and the modules `ids` of Node. */
export const isLeanEnough = (
  members: ReadonlySet<string> | "all",
  ids: Iterable<string>,
  sources: readonly ts.SourceFile[],
): boolean =>
  members !== "all" &&
  [...members].every((name) => MEMBERS.has(name)) &&
  [...ids].every((id) => BESIDE.has(id)) &&
  !sources.some(goesBeyond);

/** Another part, or a module of Node, as js2's parts ask for it. */
const LOAD = String.raw`(requireBuiltin|(?:requireBuiltin\.library\.|library\.)?internalBinding|require)\("([\w/-]+)"\)`;
const TAKES = new RegExp(String.raw`^const (\{[^}]*\}) =\s*${LOAD};$`, "gm");
const RUNS = new RegExp(`^${LOAD};$`, "gm");
/** The end of a part that puts its exports together step by step. */
const WHOLE = "\nconst whole = module.exports;\nexport { whole };\n";
const EXPORTS = /^module\.exports = (\{[\w\s,]*\});$/m;

/** The files of the lean `http` by name, with Node's `Buffer` or the lean one. */
export function leanHttpFiles(library: LibraryFiles, hasNodesBuffer: boolean): Record<string, string> {
  const files: Record<string, string> = {};
  const load = (loader: string, name: string): string => {
    // One of Node's own modules.
    if (loader === "require") return moduleFile(name);
    const asked = loader === "requireBuiltin" ? name : `bindings/${name}`;
    if (asked === LEAN_BUFFER && hasNodesBuffer) return moduleFile(BUFFER);
    const part = asked === "bindings/timers" ? "lean/http/timers" : asked;
    const file = moduleFile(part);
    files[file] ??= asModule(library.runtime(part)!);
    return file;
  };
  /** The ES module for a part that is written as Node's files are. */
  const asModule = (text: string): string => {
    let count = 0;
    const body = text
      .replace("const { library } = requireBuiltin;\n", "")
      .replace(TAKES, (_, names: string, loader: string, name: string) => {
        const file = load(loader, name);
        if (!files[file]?.endsWith(WHOLE)) return `import ${names} from ${JSON.stringify(file)};`;
        const whole = `part${count++}`;
        return `import { whole as ${whole} } from ${JSON.stringify(file)};\nconst ${names} = ${whole};`;
      })
      .replace(RUNS, (_, loader: string, name: string) => `import ${JSON.stringify(load(loader, name))};`)
      .replace(EXPORTS, "export $1;");
    if (!body.includes("module.exports")) return `// @ts-nocheck\n${body}`;
    return `// @ts-nocheck\nconst module = { exports: {} };\n${body}${WHOLE}`;
  };
  load("requireBuiltin", START);
  return files;
}

/** The module `http` for a program that takes `names` of it. */
export const leanHttpModule = (names: Iterable<string>): string => leanModule(HTTP, START, MEMBERS, names);
