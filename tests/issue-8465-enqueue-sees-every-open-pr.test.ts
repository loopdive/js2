// #8465 — the auto-enqueue sweep read only the newest 100 open PRs, so with 124 open the oldest were never enqueued.

import { describe, expect, it } from "vitest";
import { connectionNodes, openPrs } from "../scripts/enqueue-green-prs.mjs";

const OPEN = Array.from({ length: 124 }, (_, i) => ({ number: 8500 - i }));

describe("#8465 the sweep sees every open PR", () => {
  it("lists more than 100 open PRs, the oldest included", () => {
    // What `gh pr list` does: newest first, cut at `--limit`.
    const ghList = (args: string[]) => JSON.stringify(OPEN.slice(0, Number(args[args.indexOf("--limit") + 1])));
    expect(openPrs(ghList)).toEqual(OPEN);
  });

  it("follows a connection past its first page", () => {
    const asked: string[] = [];
    const nodes = connectionNodes((page: string) => {
      asked.push(page);
      return page === "first:100"
        ? { nodes: OPEN.slice(0, 100), pageInfo: { hasNextPage: true, endCursor: "c100" } }
        : { nodes: OPEN.slice(100), pageInfo: { hasNextPage: false, endCursor: "c124" } };
    });
    expect(nodes).toEqual(OPEN);
    expect(asked).toEqual(["first:100", 'first:100,after:"c100"']);
  });

  it("answers no nodes for a connection GitHub does not return", () => {
    expect(connectionNodes(() => undefined)).toEqual([]);
  });
});
