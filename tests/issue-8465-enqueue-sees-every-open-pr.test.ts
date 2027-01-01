// #8465 — the auto-enqueue sweep read only the newest 100 open PRs, so with 124 open the oldest were never enqueued.

import { describe, expect, it } from "vitest";
import { connectionNodes, openPrs } from "../scripts/enqueue-green-prs.mjs";

const OPEN = Array.from({ length: 124 }, (_, i) => ({ number: 8500 - i }));

function labels(nodes: { name: string }[] = []) {
  return { nodes, pageInfo: { hasNextPage: false } };
}

function page(nodes: unknown[], endCursor: string | null = null) {
  const pageInfo = { hasNextPage: endCursor !== null, endCursor };
  return JSON.stringify({ data: { repository: { pullRequests: { nodes, pageInfo } } } });
}

describe("#8465 the sweep sees every open PR", () => {
  it("lists more than 100 open PRs, the oldest included", () => {
    const exec = (_command: string, args: string[]) => {
      const match = /pullRequests\(first:(\d+)(?:,after:"c(\d+)")?/.exec(args.join(" "))!;
      const start = Number(match[2] ?? 0);
      const end = start + Number(match[1]);
      return page(
        OPEN.slice(start, end).map((pr) => ({ ...pr, labels: labels() })),
        end < OPEN.length ? `c${end}` : null,
      );
    };
    expect(openPrs({ exec })).toEqual(OPEN.map((pr) => ({ ...pr, labels: [] })));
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

  it("aborts on a cursor cycle instead of reading duplicate pages", () => {
    const cursors = ["a", "b", "a"];
    expect(() =>
      connectionNodes(() => {
        const endCursor = cursors.shift();
        return { nodes: [], pageInfo: { hasNextPage: !!endCursor, endCursor } };
      }),
    ).toThrow("repeated GraphQL cursor");
  });

  it("answers no nodes for a connection GitHub does not return", () => {
    expect(connectionNodes(() => undefined)).toEqual([]);
  });
});

describe("#10981 a failed page cannot lose or duplicate a candidate", () => {
  it("retries only the page that returned 502 and carries the queue's decision fields through", () => {
    const seen: string[] = [];
    const pauses: number[] = [];
    const pr = {
      number: 42,
      mergeStateStatus: "BLOCKED",
      mergeable: "CONFLICTING",
      isDraft: true,
      author: { login: "app/bot" },
      headRepositoryOwner: { login: "fork" },
      labels: [{ name: "hold" }, { name: "priority" }],
    };
    const exec = (command: string, args: string[]) => {
      expect([command, ...args.slice(0, 2)]).toEqual(["gh", "api", "graphql"]);
      const query = args.find((arg) => arg.startsWith("query="))!;
      seen.push(query);
      if (seen.length === 1) return page([{ number: 43, labels: labels() }], "cursor");
      if (seen.length === 2) throw new Error("HTTP 502: 502 Bad Gateway");
      return page([{ ...pr, author: { __typename: "Bot", login: "bot" }, labels: labels(pr.labels) }]);
    };
    expect(openPrs({ exec, sleep: (s: number) => pauses.push(s), log: () => {} })).toEqual([
      { number: 43, labels: [] },
      pr,
    ]);
    expect(pauses).toEqual([2]);
    expect(seen).toHaveLength(3);
    expect(seen[0]).toContain("first:25,states:OPEN,orderBy:{field:CREATED_AT,direction:DESC}");
    const fields = seen[0]!.replace(/\s+/g, " ");
    expect(fields).toContain("number mergeStateStatus mergeable isDraft id title headRefName headRefOid baseRefName");
    expect(fields).toContain("author { __typename login }");
    expect(fields).toContain("headRepositoryOwner { login }");
    expect(fields).toContain("labels(first:100) { nodes { name } pageInfo { hasNextPage } }");
    expect(fields).toContain("pageInfo { hasNextPage endCursor }");
    expect(seen[1]).toContain('first:25,after:"cursor"');
    expect(seen[2]).toBe(seen[1]);
  });

  it("never treats a truncated label list as permission to enqueue", () => {
    const exec = () => page([{ number: 43, labels: { nodes: [], pageInfo: { hasNextPage: true } } }]);
    expect(() => openPrs({ exec })).toThrow("incomplete open PR labels");
  });

  it("aborts on a partial GraphQL answer", () => {
    const exec = () => JSON.stringify({ ...JSON.parse(page([])), errors: [{ message: "partial" }] });
    expect(() => openPrs({ exec })).toThrow("incomplete open PR page");
  });

  it.each([
    [403, 1],
    [502, 4],
  ])("aborts after HTTP %i even if a page succeeded", (status, attempts) => {
    let calls = 0;
    const exec = () => {
      if (++calls === 1) return page([{ number: 43, labels: labels() }], "cursor");
      throw new Error(`HTTP ${status}`);
    };
    expect(() => openPrs({ exec, sleep: () => {}, log: () => {} })).toThrow(`HTTP ${status}`);
    expect(calls).toBe(1 + attempts);
  });
});
