# Cross-engine axis benchmark (#3684)

This harness loads [the direct-path default](../../scripts/lib/direct-path.mjs).
Record the compiler path separately from the storage target when reporting
results. A standalone target alone does not establish a Prepared IR run.

The drivers share the functions in [axes-core.js](axes-core.js) and supply
their own entry points. Node.js (V8) is the reference. The other runs use
Porffor and a js2 standalone module. Check the printed checksums for each
operation before comparing timings. The drivers run separately and do not
compare the results for you.

## Why this exists

A single package timing can hide very different costs in method calls,
property access, strings and allocation. Use these smaller examples to choose
what to profile, then verify the effect on the complete workload.

## Running it

Set `PORFFOR_DIR` to the directory containing the `porf` executable. The
[Node driver](run-node-porffor.mjs) defaults to `/home/user/porffor` and
prints `SKIPPED` for that run if the executable is missing. In that case
report only the engines that actually ran.

```bash
# node + Porffor (both read the same generated driver)
node benchmarks/cross-engine/run-node-porffor.mjs

# js2 standalone (compiles the same core, times each exported bench)
node --import tsx benchmarks/cross-engine/run-js2.mjs
```

`run-js2.mjs` embeds the string subject in 4 KB chunks — a single 35 KB string
literal overflows the compiler's expression recursion.

## Reading the results

Report **min-of-5** after a warmup call. The absolute numbers are
machine-specific; only the **ratios between engines on the same axis** are
meaningful, and only when the checksums match.

> **Always re-run all three legs together.** Absolute ms are NOT comparable
> across container restarts — this is not a small effect. Measured 2026-07-27:
> after a restart the same node build ran the numeric axis in 2.46 ms where the
> previous instance did 1.25 ms, i.e. **the whole box was ~2x slower**.
> Re-running only the js2 leg and diffing against a previous session's node
> numbers reported "numeric regressed 95%" when nothing had changed — the real
> same-machine ratio was flat at 0.98x. `uptime` is the tell: a low value means
> a fresh instance and every stored absolute is void.

Axes below ~0.1 ms are loop-bound rather than measuring the named operation —
scale the iteration count up before drawing a conclusion. (The first cut of
this harness "measured" `charCodeAt` at a size where deleting `charCodeAt`
entirely did not change the time.)
