# JavaScript dialect of the IR

This directory contains a type forwarder for earlier callers. Edit the
[canonical declarations](../core/dialect/js.ts) and consume them through
[the core instruction union](../core/nodes.ts).

The dialect covers ECMAScript semantics such as dynamic coercion, iteration,
async operations and string indexing. Shared operations such as control flow,
calls and slots live in the core. See [the architecture guide](../../../docs/architecture/codegen-axes.md#the-producer-axis).

Run `pnpm run check:ir-dialect` and `pnpm run check:ir-kind-neutrality` when
changing this boundary. The [canonical check](../../../scripts/lib/check-canonical-ir-dialect.mjs)
enforces which module may import the dialect, the declared names and the
compatibility forwarder.
