// `+` on operands of unknown type, and a property read of an object literal.
function join(a, b) {          //| func @join(%0: externref a, %1: externref b) -> externref {
  const pair = { x: a, y: b }; //|   %2: f64 = intrinsic js.number.unbox (%0)
                               //|   %3: i32 = unary i32.trunc_sat_f64_s %2
                               //|   %4: bool = intrinsic js.value.is_string (%1)
                               //|   %5: string = if %4
                               //|   then {
                               //|     %6: string = intrinsic js.value.as_string (%1)
                               //|   } else {
                               //|     %7: string = call @__to_string_slow (%1)
                               //|   } thenValue=%6 elseValue=%7
                               //|   %8: externref = global.get @join.prototype
                               //|   %9: bool = intrinsic js.extern.is_undefined (%8)
                               //|   %10: bool = unary ref.is_null %8
                               //|   %11: bool = binary i32.or %9, %10
                               //|   %12: bool = const bool true
                               //|   %13: i32 = binary i32.and %11, %12
                               //|   %14: bool = if %13
                               //|   then {
                               //|     %15: bool = const bool false
                               //|   } else {
                               //|     %16: bool = const bool true
                               //|   } thenValue=%15 elseValue=%16
                               //|   %17: externref = if %14
                               //|   then {
                               //|   } else {
                               //|     %18: externref = call @js.object.create-default ()
                               //|     %19: externref = call @js.object.get-prototype-of (%18)
                               //|     global.set @join.prototype %19
                               //|   } thenValue=%8 elseValue=%19
                               //|   %20: externref = coerce.to_externref %17
                               //|   %21: class<Record<string, any>> = class.new (%20, %3, %5) shape=Record<string, any>
                               //|   %22: externref = coerce.to_externref %21
  return pair.x + pair.y;      //|   %23: bool = class.instanceof %22 targetShape=Record<string, any>
                               //|   %24: externref = if %23
                               //|   then {
                               //|   } else {
                               //|     %25: string = intrinsic js.value.unsupported ()
                               //|     %26: externref = coerce.to_externref %25
                               //|   } thenValue=%22 elseValue=%26
                               //|   %27: class<Record<string, any>> = coerce.from_externref %24
                               //|   %28: i32 = class.get %27 fieldName=.x
                               //|   %29: f64 = unary f64.convert_i32_s %28
                               //|   %30: externref = if %23
                               //|   then {
                               //|   } else {
                               //|     %31: string = intrinsic js.value.unsupported ()
                               //|     %32: externref = coerce.to_externref %31
                               //|   } thenValue=%22 elseValue=%32
                               //|   %33: class<Record<string, any>> = coerce.from_externref %30
                               //|   %34: string = class.get %33 fieldName=.y
                               //|   %35: string = call @async.number.to-string (%29)
                               //|   %36: string = string.concat %35, %34 concatMode=immutable
                               //|   %37: externref = coerce.to_externref %36
                               //|   return %37
                               //| }
}
join(1, "2");                  //| func @<module-init>() {
                               //|   %0: externref = intrinsic js.value.undefined ()
                               //|   global.set @join.prototype %0
                               //|   %1: closure(externref,externref,externref)->externref = closure.new @__realm_builtin_caller () captureFieldTypes=[] signature=closure(externref,externref,externref)->externref
                               //|   %2: callable(externref,externref,externref)->externref = coerce.to_externref %1
                               //|   %3: externref = coerce.to_externref %2
                               //|   call @js.closure.install-builtin-caller (%3)
                               //|   %4: f64 = const f64 1
                               //|   %5: externref = intrinsic js.number.box (%4)
                               //|   %6: string = string.const "2"
                               //|   %7: externref = coerce.to_externref %6
                               //|   %8: externref = call @join (%5, %7)
                               //|   return
                               //| }
