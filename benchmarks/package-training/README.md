# Training on separate text fixtures

Use this benchmark helper when a self-contained JavaScript command embeds its data in strings.
For a command with runtime inputs, prefer [ordinary training](../../docs/cli.md) on sample arguments or stdin.

The helper accepts a **trusted** bundle that prints two lines of the form
`result <length> <checksum>`, for the first and second run. It ignores timing lines.
Node executes this bundle and a separate training copy with normal process permissions.

1. Select the input literals in the **unmodified** bundle. Save separate UTF-8 files of the same UTF-16 length with
   examples from the package's tests. Keep the package version, test revision and selection with the manifest.
2. Pin the bundle and every fixture by SHA-256. Paths are relative to the manifest. Each `start` counts UTF-16 units
   from zero in the original bundle, including the opening quote for a string. For a template it points to the first
   character of a text segment, after the opening backtick or the preceding interpolation. Use one entry per changed
   segment. Expressions stay in place.
3. Record an independent expected answer for each input. A manifest can also pin the generated bundle in
   `training.sha256`. The two answers must differ so a change to unused data alone cannot pass.
4. For fixtures that look like source code, you can set `training.escapeText` to `true`. For example, a call
   inside a sample can make the compiler include a library that the measured command never uses. This option
   writes each UTF-16 unit of the sample as a Unicode escape in the training source. It preserves the string
   value and can make the source much larger. Use only with ordinary strings or untagged templates when the
   program does not inspect its source. If present, update `training.sha256` for the new spelling. Keep the
   original hashes for the measured bundle and the external texts. The default spelling remains unchanged.
5. Run from the repository root with its dependencies installed and a matching clang and llvm-profdata.

```sh
node --test benchmarks/package-training/inputs.test.mjs
node --import tsx benchmarks/package-training/build.mjs /path/to/inputs.json /path/to/new-directory
```

Here is a small working example. The two strings have three UTF-16 units and their first characters have
different character codes. Replace the toy program and sample with your bundle and test data.

```sh
mkdir -p .tmp
folder=$(mktemp -d .tmp/fixtures-XXXXXX)
node --input-type=module - "$folder" <<'JS'
import { hash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
const put = (file, data) => {
  writeFileSync(join(process.argv[2], file), data)
  return { file, sha256: hash("sha256", data) }
}
const code = 'const text = "cat"\nfor (let i=0;i<2;i++) console.log("result " + text.length + " " + text.charCodeAt(0))'
const program = { ...put("bundle.js", code), answer: "3 99" }
const texts = [{ ...put("sample.txt", "dog"), start: code.indexOf('"cat"') }]
put("inputs.json", JSON.stringify({ program, training: { texts, answer: "3 100" } }))
JS
node --import tsx benchmarks/package-training/build.mjs "$folder/inputs.json" "$folder/output"
```

The helper checks selected texts for exact overlap. The caller must ensure that these sites really are data,
that test cases are independent of the evaluation set and that the two inputs exercise comparable work.
Equal text length alone guarantees none of these. No package scripts are discovered or run automatically.

Each source gets one preparation for WasmGC, linear memory and the native executable.
Only the training copy writes counters. The two measured executables, `measured/plain` and
`measured/native`, use the **same original linear module**. The second uses the merged profile.
The shared build uses optimization level 3. Its ordinary command can differ from a separate native-only build.
Compare both with `measured/gc.wasm` and `measured/linear.wasm` outside the build. Exclude training from run time.

Only accept a successful exit with `verified.json`. It records the input and output hashes and the compiler.
A bad answer, optimization failure, diagnostic during counter collection, merge or profile use invalidates the run.
Equal lengths do not guarantee identical code between training and evaluation. Always rebuild the profile after a change.
