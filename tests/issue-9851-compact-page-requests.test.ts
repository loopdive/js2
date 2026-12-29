// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { beforeAll, describe, expect, it } from "vitest";
import { build, run, type Target } from "./helpers/web-page.js";

const PROGRAM = `
  const node = document.createElement("p");
  document.body.appendChild(node);
  export function update(value) {
    node.title = value;
    return node.title;
  }
  export function counts() {
    return indexedDB.open() + "," + indexedDB.open(undefined) + "," + indexedDB.open(undefined, undefined);
  }
  export function pair(first, second) {
    return indexedDB.open(first, second);
  }
  export function nested(name) {
    return indexedDB.cmp(() => {
      node.title = "nested-" + name;
      return node.title;
    }, name);
  }
  export function withGetter() {
    return indexedDB.open("first", { get field() {
      node.id = "value";
      return node.id;
    } });
  }
  export function interrupted() {
    try {
      indexedDB.open("pending", { get field() {
        node.id = "inside";
        throw new RangeError(node.id);
      } });
    } catch (error) {
      return error.message + "-" + update("after");
    }
  }
`;

describe.each<Target>(["standalone", "linear"])("#9851 page requests on %s", (target) => {
  let page: ReturnType<typeof run>;
  const calls: unknown[][] = [];
  beforeAll(async () => {
    const indexedDB = {
      open(...args: unknown[]) {
        calls.push(args);
        return args.length;
      },
      cmp(call: () => string, name: string) {
        return name + "/" + call();
      },
    };
    page = run(await build(PROGRAM, target, { allowJs: true, fileName: "program.js" }), { indexedDB });
    return () => page.window.close();
  }, 120_000);

  it("distinguishes no arguments, undefined arguments and a property set to undefined", () => {
    expect(page.api.counts!()).toBe("0,1,2");
    expect(calls.slice(-3)).toStrictEqual([[], [undefined], [undefined, undefined]]);
    expect(page.api.update!(undefined)).toBe("undefined");
    expect(page.root.querySelector("p")!.title).toBe("undefined");
  });

  it("round-trips new and repeated text across callbacks", () => {
    for (const name of ["first", "second", "first"]) {
      expect(page.api.nested!(name)).toBe(name + "/nested-" + name);
      expect(page.root.querySelector("p")!.title).toBe("nested-" + name);
    }
  });

  it("keeps distinct text numbers for property names, indices and arbitrary UTF-16", () => {
    const names = ["__proto__", "constructor", "toString", "", "1", "01", "4294967295", "a\0b", "🦋", "\ud800"];
    for (const name of [...names, ...names.toReversed()]) {
      expect(page.api.pair!(name, "other")).toBe(2);
      expect(calls.at(-1)).toStrictEqual([name, "other"]);
    }
  });

  it("keeps both arguments when converting the second calls the page", () => {
    expect(page.api.withGetter!()).toBe(2);
    expect(calls.at(-1)).toStrictEqual(["first", { field: "value" }]);
  });

  it("does not deliver an interrupted request and recovers after a throwing getter", () => {
    const count = calls.length;
    expect(page.api.interrupted!()).toBe("inside-after");
    expect(calls).toHaveLength(count);
  });
});
