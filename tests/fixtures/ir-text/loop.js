// A counted loop over a parameter that no call narrows, with a branch in its body.
function sum(n) {                //| func @sum(%0: i32 n) -> i32 {
  let total = 0;                 //|   %1: i32 = const i32 0
  for (let i = 0; i < n; i++) {  //|   for.loop (%1, %1) loopLabel=0
                                 //|   params {
                                 //|     %2: i32 = loop.param name=total
                                 //|     %3: i32 = loop.param name=i
                                 //|   } cond {
                                 //|     %4: bool = binary i32.lt_s %3, %0
    if (i % 2 === 0) total += i; //|   } body {
                                 //|     %5: i32 = const i32 2
                                 //|     %6: i32 = binary i32.rem_s %3, %5
                                 //|     %7: bool = binary i32.eq %6, %1
                                 //|     %8: i32 = if %7
                                 //|     then {
                                 //|       %9: i32 = binary i32.add %2, %3
                                 //|     } else {
                                 //|       %10: i32 = const i32 1
                                 //|       %11: i32 = binary i32.sub %2, %10
                                 //|     } thenValue=%9 elseValue=%11
                                 //|   } update {  <- line 4
                                 //|     %12: i32 = const i32 1
                                 //|     %13: i32 = binary i32.add %3, %12
                                 //|   } condValue=%4 nexts=(%8, %13)
    else total -= 1;
  }
  return total;                  //|   return %2
                                 //| }
}
sum(10);                         //| func @<module-init>() {
                                 //|   %0: i32 = const i32 10
                                 //|   %1: i32 = call @sum (%0)
                                 //|   return
                                 //| }
