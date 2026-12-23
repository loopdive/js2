// A counted loop over a parameter that no call narrows, with a branch in its body.
function sum(n) {                //| func @sum(%0: externref n) -> f64 {
                                 //|   slot $total: f64
                                 //|   slot $i: f64
  let total = 0;                 //|   %1: f64 = const f64 0
                                 //|   slot.write %1 $total
  for (let i = 0; i < n; i++) {  //|   %2: f64 = const f64 0
                                 //|   slot.write %2 $i
                                 //|   for.loop loopLabel=0
                                 //|   cond {
                                 //|     %3: f64 = slot.read $i
                                 //|     %4: f64 = intrinsic js.number.unbox (%0)
                                 //|     %5: bool = binary f64.lt %3, %4
    if (i % 2 === 0) total += i; //|   } body {
                                 //|     %6: f64 = slot.read $i
                                 //|     %7: f64 = const f64 2
                                 //|     %8: f64 = unary f64.trunc %6
                                 //|     %9: i32 = binary f64.eq %8, %6
                                 //|     %10: f64 = const f64 -9223372036854776000
                                 //|     %11: i32 = binary f64.ge %6, %10
                                 //|     %12: f64 = const f64 9223372036854776000
                                 //|     %13: i32 = binary f64.lt %6, %12
                                 //|     %14: i32 = binary i32.and %9, %11
                                 //|     %15: i32 = binary i32.and %14, %13
                                 //|     %16: f64 = if %15
                                 //|     then {
                                 //|       %17: i64 = unary i64.trunc_f64_s %6
                                 //|       %18: i64 = const i64 2n
                                 //|       %19: i64 = binary i64.rem_s %17, %18
                                 //|       %20: f64 = unary f64.convert_i64_s %19
                                 //|       %21: f64 = binary f64.copysign %20, %6
                                 //|     } else {
                                 //|       %22: f64 = call @__fmod (%6, %7)
                                 //|     } thenValue=%21 elseValue=%22
                                 //|     %23: f64 = const f64 0
                                 //|     %24: bool = binary f64.eq %16, %23
                                 //|     if.stmt %24
                                 //|     then {
                                 //|       %25: f64 = slot.read $total
                                 //|       %26: f64 = slot.read $i
                                 //|       %27: f64 = binary f64.add %25, %26
                                 //|       slot.write %27 $total
    else total -= 1;             //|     } else {
                                 //|       %28: f64 = slot.read $total
                                 //|       %29: f64 = const f64 1
                                 //|       %30: f64 = binary f64.sub %28, %29
                                 //|       slot.write %30 $total
                                 //|     }
                                 //|   } update {  <- line 4
                                 //|     %31: f64 = slot.read $i
                                 //|     %32: f64 = const f64 1
                                 //|     %33: f64 = binary f64.add %31, %32
                                 //|     slot.write %33 $i
                                 //|   } condValue=%5
  }
  return total;                  //|   %34: f64 = slot.read $total
                                 //|   return %34
                                 //| }
}
sum(10);                         //| func @<module-init>() {
                                 //|   %0: f64 = const f64 10
                                 //|   %1: externref = intrinsic js.number.box (%0)
                                 //|   %2: f64 = call @sum (%1)
                                 //|   return
                                 //| }
