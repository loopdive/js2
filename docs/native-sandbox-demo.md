# Rebuild the native sandbox demo

The [interactive example](https://js2.loopdive.com/demos/native-sandbox/) runs a fixed WASI Preview 1 command in the browser. The source and its compiled module live together in [the demo directory](../website/public/demos/native-sandbox/). Each run receives a fresh in-memory file system and an explicit set of environment variables.

## Build and test

With the project dependencies installed, run these commands from the repository root.

```sh
node --import tsx scripts/build-native-sandbox-demo.mts
pnpm exec vitest run tests/issue-10360-native-sandbox-demo.test.ts tests/issue-9884-node-demo.test.ts
```

The [build script](../scripts/build-native-sandbox-demo.mts) compiles `probe.js` into `probe.wasm` with the fast profile and optimization level 4. Commit both files together when changing the program. The tests exercise all eight combinations of permissions, check the guest's output and inspect the contents of `output.txt`. They also run the existing Node examples that share the same WASI host.

## Updating the native comparison

The native results on the page come from an experimental build. Rebuilding the browser module does not refresh them. When updating the example, compile the same module for each native mode and run each executable in its own empty working directory with `DEMO_KEY=demo-42` and an `input.txt` containing exactly `hello`. Check the exit status, printed lines and the presence and contents of `output.txt`. Record the platform and date with the results.

Keep tests of direct operating system calls separate. The restricted runtime can reject a request before the operating system sees it, so identical guest output alone cannot establish that the OS policy took effect.
