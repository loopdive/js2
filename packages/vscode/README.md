# js2 types for VS Code

Shows, while you write JavaScript, which types the js2 compiler can tell, and marks those that it cannot.

- **Behind each name:** its type, or `?` where the compiler cannot tell it.
- **Yellow underline:** an unknown type. The message says why, and links to the place that the unknown value comes from.
- **Dots under a name:** several types are possible.
- **Hover:** the type of any expression.

The checker is the analysis that the compiler itself uses. It looks at one file at a time and takes the file for the whole
program: a function that nothing in the file calls or exports has no types. On the command line, `js2wasm types <file.js>`
prints the same.

## Build

```sh
npm install --ignore-scripts
npm run package                          # js2-types-<version>.vsix
code --install-extension js2-types-*.vsix
```

The server is bundled from `../../src/type-check`, so run `pnpm install` at the root of the repository first.
