---
id: 9940
title: "Publish the website on runboxed.org as a Cloudflare Worker, beside GitHub Pages"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: medium
horizon: s
feasibility: high
reasoning_effort: low
task_type: infrastructure
area: website
goal: maintainability
---

## Problem

The website is only on GitHub Pages. It should also be on `runboxed.org`, which
is registered at Cloudflare, served by a Worker.

## Implementation Plan

- `website/cloudflare/`: the Worker's configuration, its script, and the list of
  files that are not uploaded.
- `.github/workflows/deploy-pages.yml`: one more step after "Deploy to GitHub
  Pages", in the same job (#9610), on the same `dist/pages`. No second build.
  Without the secret `CLOUDFLARE_API_TOKEN` the step skips itself.
- Measured on the Pages artifact of 2026-12-27 01:48Z: 56,874 files, 48,735 of
  them under `test262/`, and one file of 50.8 MB
  (`benchmarks/results/test262-results.jsonl`). Cloudflare's free plan takes
  20,000 files of 25 MiB each. Those two paths stay on GitHub Pages and the
  Worker reads them from there; about 8,100 files are uploaded.

Acceptance: every page answers on the Worker as on GitHub Pages; a failure of
this step never stops the GitHub Pages deploy.

## Result

Served that artifact with `wrangler dev` 4.177.0 and opened 13 pages in Chromium:
all answered 200. The two left-out paths came from GitHub Pages. An unknown path
answers 404. The one script error seen (`report.html`, "Unexpected token
'export'") is on the GitHub Pages site as well.

Cloudflare drops `.html` from addresses (`/npm-compat.html` redirects to
`/npm-compat`, the query is kept). Old links keep working.
