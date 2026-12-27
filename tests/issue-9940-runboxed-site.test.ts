// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../website/cloudflare/worker.js";
import { workflowStep } from "./helpers/workflow-step.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf-8");

afterEach(() => vi.unstubAllGlobals());

describe("#9940: the website on runboxed.org", () => {
  it("is published after GitHub Pages, and only with a token", () => {
    const workflow = read(".github/workflows/deploy-pages.yml");
    const step = workflowStep(workflow, "Deploy to runboxed.org on Cloudflare");
    expect(workflow.indexOf(step)).toBeGreaterThan(workflow.indexOf("uses: actions/deploy-pages@"));
    expect(step.indexOf("exit 0")).toBeLessThan(step.indexOf("wrangler@"));
  });

  it("leaves out what Cloudflare's free plan can't take", () => {
    const ignored = read("website/cloudflare/assetsignore").split("\n");
    expect(ignored).toContain("/test262");
    expect(ignored).toContain("/benchmarks/results/test262-results.jsonl");
  });

  it("reads a path that was not uploaded from GitHub Pages", async () => {
    const fetched = vi.fn(async () => new Response("source"));
    vi.stubGlobal("fetch", fetched);
    const response = await worker.fetch(new Request("https://runboxed.org/test262/test/a.js?x=1"));
    expect(await response.text()).toBe("source");
    expect(fetched).toHaveBeenCalledWith("https://js2.loopdive.com/test262/test/a.js?x=1", { method: "GET" });
  });

  it("passes no writes on", async () => {
    const response = await worker.fetch(new Request("https://runboxed.org/", { method: "POST" }));
    expect(response.status).toBe(405);
  });
});
