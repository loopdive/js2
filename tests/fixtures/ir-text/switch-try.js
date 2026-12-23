// `switch` with a fall-through, `throw`, `catch` and `finally`.
function classify(code) { //| func @classify(%0: externref code) -> externref {
                          //|   slot $text: externref
                          //|   slot $__switch_number_value: externref
                          //|   slot $__switch_number_key: i32
                          //|   slot $__switch_disc: i32
                          //|   slot $__catch_error: externref
  let text = "";          //|   %1: string = string.const ""
                          //|   %2: externref = coerce.to_externref %1
                          //|   slot.write %2 $text
  try {                   //|   try
    switch (code) {       //|   body {
                          //|     slot.write %0 $__switch_number_value
                          //|     %3: i32 = const i32 0
                          //|     slot.write %3 $__switch_number_key
                          //|     %4: externref = slot.read $__switch_number_value
                          //|     %5: i32 = intrinsic js.value.is_number (%4)
                          //|     if.stmt %5
                          //|     then {
                          //|       %6: externref = slot.read $__switch_number_value
                          //|       %7: f64 = intrinsic js.number.unbox (%6)
                          //|       %8: i32 = unary i32.trunc_sat_f64_s %7
                          //|       %9: f64 = unary f64.convert_i32_s %8
                          //|       %10: i32 = binary f64.eq %7, %9
                          //|       %11: i32 = const i32 0
                          //|       %12: i32 = select %10, %8, %11
                          //|       slot.write %12 $__switch_number_key
                          //|     } else {
                          //|     }
                          //|     %13: i32 = slot.read $__switch_number_key
                          //|     switch %13 breakLabel=0 discSlot=$__switch_disc tests=[1, 2, null]
                          //|     bodies[0] {
      case 1:
      case 2:
        text = "low";     //|     } bodies[1] {
                          //|       %14: string = string.const "low"
                          //|       %15: externref = coerce.to_externref %14
                          //|       slot.write %15 $text
        break;            //|       br.label label=0 mode=break
      default:
        throw code;       //|     } bodies[2] {
                          //|       %16: externref = coerce.to_externref %0
                          //|       throw %16
                          //|     }
    }
  } catch (error) {
    text = "other";       //|   } catchClause payloadSlot=$__catch_error {
                          //|     %17: string = string.const "other"
                          //|     %18: externref = coerce.to_externref %17
                          //|     slot.write %18 $text
  } finally {
    text += "!";          //|   } finallyBody {
                          //|     %19: externref = slot.read $text
                          //|     %20: string = string.const "!"
                          //|     %21: externref = coerce.to_externref %20
                          //|     %22: i32 = intrinsic js.value.is_string (%19)
                          //|     %23: string = if %22
                          //|     then {
                          //|       %24: string = intrinsic js.value.as_string (%19)
                          //|     } else {
                          //|       %25: i32 = intrinsic js.value.is_number (%19)
                          //|       %26: string = if %25
                          //|       then {
                          //|         %27: f64 = intrinsic js.number.unbox (%19)
                          //|         %28: string = call @async.number.to-string (%27)
                          //|       } else {
                          //|         %29: i32 = intrinsic js.value.is_boolean (%19)
                          //|         %30: string = if %29
                          //|         then {
                          //|           %31: i32 = intrinsic js.value.to_boolean (%19)
                          //|           %32: string = if %31
                          //|           then {
                          //|             %33: string = string.const "true"
                          //|           } else {
                          //|             %34: string = string.const "false"
                          //|           } thenValue=%33 elseValue=%34
                          //|         } else {
                          //|           %35: i32 = intrinsic js.extern.is_undefined (%19)
                          //|           %36: string = if %35
                          //|           then {
                          //|             %37: string = string.const "undefined"
                          //|           } else {
                          //|             %38: string = string.const "null"
                          //|           } thenValue=%37 elseValue=%38
                          //|         } thenValue=%32 elseValue=%36
                          //|       } thenValue=%28 elseValue=%30
                          //|     } thenValue=%24 elseValue=%26
                          //|     %39: string = intrinsic js.value.as_string (%21)
                          //|     %40: string = string.concat %23, %39 concatMode=immutable
                          //|     %41: externref = coerce.to_externref %40
                          //|     slot.write %41 $text
                          //|   }
  }
  return text;            //|   %42: externref = slot.read $text
                          //|   return %42
                          //| }
}
classify(2);              //| func @<module-init>() {
                          //|   %0: f64 = const f64 2
                          //|   %1: externref = intrinsic js.number.box (%0)
                          //|   %2: externref = call @classify (%1)
                          //|   return
                          //| }
