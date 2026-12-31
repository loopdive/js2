---
name: test262-pass-rates
description: Show the current test262 pass rate of the standalone target from the committed high-water mark, and of linear memory from CI's newest measurement. No compile. Use for a quick conformance status check.
---

# Test262 pass rates

## Standalone (WasmGC), from the repository

`benchmarks/results/test262-standalone-highwater.json` holds the best full measurement of main. `baseline-summary-sync.yml`
raises it. Print it from the root of the checkout:

```bash
node -p "const m = JSON.parse(require('fs').readFileSync('benchmarks/results/test262-standalone-highwater.json', 'utf8'));
\`standalone: \${m.official_pass} / \${m.official_total} (\${(100 * m.official_pass / m.official_total).toFixed(1)} %), \${m.sha.slice(0, 10)}, \${m.generated_at}\`"
```

It is a floor, so main can be better. Always name the commit and the date with the number.

## The newest measurement, both backends

`test262-sharded.yml` measures the full corpus on main about every two hours. Its artifacts are
`test262-ir-standalone-measurement` and `test262-ir-linear-measurement`:

```bash
for artifact in test262-ir-standalone-measurement test262-ir-linear-measurement; do
  run=$(gh api "repos/loopdive/js2/actions/artifacts?name=$artifact&per_page=100" --jq \
    '[.artifacts[] | select(.expired == false and .workflow_run.head_branch == "main")] | max_by(.created_at).workflow_run.id')
  gh run download "$run" --repo loopdive/js2 --name "$artifact" --dir ".tmp/$artifact"
  node -p "const r = JSON.parse(require('fs').readFileSync('.tmp/$artifact/test262-standalone-ir-report.json', 'utf8'));
  const s = r.official_summary ?? r.summary; [r.mode.target, s.pass, s.total, r.baseline_sha, r.timestamp].join(' ')"
done
```

The report has the same file name in both artifacts; `mode.target` says which backend it is. Never add the two up.
