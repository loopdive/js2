// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { bindDom } from "./direct-dom.generated.js";
import { DOM_LITERALS, DOM_BUFFER as B } from "../shared/contracts/direct-dom.js";
import type { PageOptions } from "./page-host.js";

function isDocument(root: PageOptions["domRoot"]): root is Document {
  return !!root && "nodeType" in root && root.nodeType === 9;
}

/** Only compiler-generated programs whose embedder entrusted them with the whole document. */
export function domImports(options: PageOptions, getExports: () => unknown = () => undefined) {
  if (!Object.hasOwn(options, "pageAccess") || options.pageAccess !== "trusted")
    throw new TypeError("Direct DOM imports require trusted page access");
  const domRoot = Object.hasOwn(options, "domRoot") ? options.domRoot : undefined;
  const onRequest = Object.hasOwn(options, "onRequest") && options.onRequest;
  if (!isDocument(domRoot) || onRequest)
    throw new TypeError("Direct DOM imports require a whole document without a page request observer");
  const document = domRoot;
  return {
    ...bindDom(document),
    DOM_indexText: (prefix: string, n: number) => prefix + n,
    Document_flush: commandReader(document, getExports),
  };
}

/** A literal's import field carries its UTF-8 bytes. JS engines without string builtins ask for the fallback here. */
export function domStrings(): WebAssembly.Imports {
  return {
    [DOM_LITERALS]: new Proxy(Object.create(null), { get: (_, key) => key }),
    "wasm:js-string": Object.setPrototypeOf(
      {
        concat: (a: string, b: string) => {
          if (typeof a !== "string" || typeof b !== "string") throw new WebAssembly.RuntimeError("Expected strings");
          return a + b;
        },
        length: (s: string) => {
          if (typeof s !== "string") throw new WebAssembly.RuntimeError("Expected a string");
          return s.length;
        },
      },
      null,
    ),
  };
}

/** The string table is an imported literal shared by all packets in one
 * module. Bind it once. Dynamic data lives only in the Wasm memory view. */
function commandReader(document: Document, getExports: () => unknown) {
  let pool: string | undefined;
  let names: string[] = [];
  let memory: WebAssembly.Memory | undefined;
  let view: DataView | undefined;
  const bytes = (): DataView => {
    const mem = (getExports() as WebAssembly.Exports | undefined)?.[B.memory];
    if (!(mem instanceof WebAssembly.Memory)) throw new TypeError("DOM commands require setInstance before execution");
    if (mem !== memory || !view || view.buffer !== mem.buffer) {
      memory = mem;
      view = new DataView(mem.buffer, 0, B.end);
    }
    return view;
  };
  const name = (key: number) => {
    const value = names[key];
    if (value === undefined) throw new RangeError("Invalid DOM string index");
    return value;
  };
  return (start: number, end: number, table: string) => {
    let data = bytes();
    if (
      start !== B.start + data.getUint32(B.cursor, true) ||
      start < B.start ||
      start + B.stride > B.end ||
      end < start + 11 ||
      end >= start + B.stride ||
      (end - start - 8) % 3 !== 0 ||
      data.getUint8(start + 8) !== B.create
    )
      throw new RangeError("Invalid DOM command frame");
    if (pool !== table) {
      const parsed: unknown = JSON.parse(table);
      if (!Array.isArray(parsed) || parsed.length > 256 || !parsed.every((x) => typeof x === "string"))
        throw new TypeError("Invalid DOM command literals");
      names = parsed;
      pool = table;
    }
    let index = data.getUint32(start, true);
    data.setUint32(B.cursor, start - B.start + B.stride, true);
    try {
      let el = document.createElement(name(data.getUint8(start + 9)));
      for (let i = start + 11; i < end; i += 3) {
        // A callback may re-enter Wasm and grow its linear memory.
        if (!data.buffer.byteLength) data = bytes();
        const op = data.getUint8(i);
        if (op === B.create) {
          ++index;
          el = document.createElement(name(data.getUint8(i + 1)));
          continue;
        }
        const value = name(data.getUint8(i + 2));
        switch (op) {
          case B.set:
            el.setAttribute(name(data.getUint8(i + 1)), value);
            break;
          case B.setIndex:
            el.setAttribute(name(data.getUint8(i + 1)), value + index);
            break;
          case B.text:
            el.textContent = value;
            break;
          case B.textIndex:
            el.textContent = value + index;
            break;
          default:
            throw new RangeError("Unknown DOM command");
        }
      }
      return el;
    } finally {
      if (!data.buffer.byteLength) data = bytes();
      data.setUint32(B.cursor, start - B.start, true);
    }
  };
}
