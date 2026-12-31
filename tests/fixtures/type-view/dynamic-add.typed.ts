//| A type without a note is proven by the compiler alone.
// `+` on operands of unknown type, and a property read of an object literal.
function join(a: number | string, b: number | string): string { //| a: one of these, held as any
                                                    //| b: one of these, held as any
  const pair: Record<string, any> = { x: a, y: b }; //| pair: one of these, held as any
  return pair.x + pair.y;
}
join(1, "2"); join("1", 2);
