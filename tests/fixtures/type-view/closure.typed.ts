//| A type without a note is proven by the compiler alone.
// A closure that writes a variable of its function.
function counter(): Function { //| counter(): known, but held as any
  let count: number = 0;       //| count: from TypeScript, the file shows it too
  return (): number => {       //| result: known, but held as any
    count += 1;
    return count;
  };
}
counter()();
