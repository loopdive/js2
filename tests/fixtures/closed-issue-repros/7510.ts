function eq(s: string): number {
  return s === null ? 1 : 0;
}
function ne(s: string): number {
  return s !== null ? 1 : 0;
}
var out = "" + eq("a") + ne("a") + eq(null as any) + ne(null as any);
