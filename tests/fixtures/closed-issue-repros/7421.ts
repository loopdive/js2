function t(g: RegExp | undefined, s: string) {
  return String(g?.test(s)) + String(g?.exec(s)?.index);
}
var out = t(/b/, "ab") + t(undefined, "a");
