# A notebook as a Mac app

`build.mts` turns the notebook of [`/demos/notebook/`](../../website/demos/notebook) into `Spiral.app`: Python with
PyTorch, which trains a small model on the graphics processor, and TypeScript, which draws it into a window. The app
has the two finished WebAssembly modules (with and without WebGPU), the system's own web view and nothing else: no
Python, no compiler, no server.

```bash
npx tsx examples/notebook-app/build.mts   # needs Xcode's command line tools
open examples/notebook-app/dist/Spiral.app
```

`dist/Spiral.app/Contents/MacOS/Spiral` started in a terminal shows there what the Python cells print.

- WebGPU needs macOS 26, and a program can wait for its results since Safari 27. On an older system the model trains on
  the processor, and the window stands still until the end.
- The app is signed for the Mac that built it. Giving it to others needs a signature of Apple's developer program.
