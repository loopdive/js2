const name = process.argv[2] || "Nova";
let seed = 7;
for (let i = 0; i < name.length; i++) {
  seed = (seed * 31 + name.charCodeAt(i)) | 0;
}

for (let y = 0; y < 11; y++) {
  let left = "";
  let right = "";
  for (let x = 0; x < 6; x++) {
    seed = (seed * 1664525 + 1013904223) | 0;
    const pixel = "...+#@"[(seed >>> 8) % 6];
    left += pixel;
    if (x < 5) right = pixel + right;
  }
  console.log(left + right);
}
