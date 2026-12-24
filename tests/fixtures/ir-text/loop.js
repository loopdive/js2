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
                                 //|     %8: i32 = const i32 1
                                 //|     %9: f64 = const f64 -9223372036854776000
                                 //|     %10: i32 = binary f64.ge %6, %9
                                 //|     %11: f64 = const f64 9223372036854776000
                                 //|     %12: i32 = binary f64.lt %6, %11
                                 //|     %13: i32 = binary i32.and %8, %10
                                 //|     %14: i32 = binary i32.and %13, %12
                                 //|     %15: f64 = if %14
                                 //|     then {
                                 //|       %16: i64 = unary i64.trunc_f64_s %6
                                 //|       %17: i64 = const i64 2n
                                 //|       %18: i64 = binary i64.rem_s %16, %17
                                 //|       %19: f64 = unary f64.convert_i64_s %18
                                 //|       %20: f64 = binary f64.copysign %19, %6
                                 //|     } else {
                                 //|       %21: f64 = call @__fmod (%6, %7)
                                 //|     } thenValue=%20 elseValue=%21
                                 //|     %22: f64 = const f64 0
                                 //|     %23: bool = binary f64.eq %15, %22
                                 //|     if.stmt %23
                                 //|     then {
                                 //|       %24: f64 = slot.read $total
                                 //|       %25: f64 = slot.read $i
                                 //|       %26: f64 = binary f64.add %24, %25
                                 //|       slot.write %26 $total
    else total -= 1;             //|     } else {
                                 //|       %27: f64 = slot.read $total
                                 //|       %28: f64 = const f64 1
                                 //|       %29: f64 = binary f64.sub %27, %28
                                 //|       slot.write %29 $total
                                 //|     }
                                 //|   } update {  <- line 4
                                 //|     %30: f64 = slot.read $i
                                 //|     %31: f64 = const f64 1
                                 //|     %32: f64 = binary f64.add %30, %31
                                 //|     slot.write %32 $i
                                 //|   } condValue=%5
  }
  return total;                  //|   %33: f64 = slot.read $total
                                 //|   return %33
                                 //| }
}
sum(10);                         //| func @<module-init>() {
                                 //|   %0: f64 = const f64 10
                                 //|   %1: externref = intrinsic js.number.box (%0)
                                 //|   %2: f64 = call @sum (%1)
                                 //|   return
                                 //| }
