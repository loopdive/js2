// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** jco copies UTF-8 between instances. The realm reads and writes UTF-16 code units.
 * The canonical caller supplies valid UTF-8. Count units first to allocate the GC string once.
 */
export const UTF8 = `
(func $decode (param $p i32) (result f64)
  (local $start i32)(local $i i32)(local $n i32)(local $units i32)(local $c i32)(local $left i32)
  (local.set $start (i32.load (local.get $p)))
  (local.set $n (i32.load offset=4 (local.get $p)))
  (block $counted (loop $count
    (br_if $counted (i32.ge_u (local.get $i)(local.get $n)))
    (local.set $c (i32.load8_u (i32.add (local.get $start)(local.get $i))))
    (local.set $units (i32.add (local.get $units)
      (i32.add (i32.ne (i32.and (local.get $c)(i32.const 192))(i32.const 128))
               (i32.ge_u (local.get $c)(i32.const 240)))))
    (local.set $i (i32.add (local.get $i)(i32.const 1))) (br $count)))
  (call $text_start (f64.convert_i32_u (local.get $units)))
  (local.set $i (i32.const 0)) (local.set $units (i32.const 0))
  (block $done (loop $next
    (br_if $done (i32.ge_u (local.get $i)(local.get $n)))
    (local.set $c (i32.load8_u (i32.add (local.get $start)(local.get $i))))
    (local.set $i (i32.add (local.get $i)(i32.const 1)))
    (if (i32.ge_u (local.get $c)(i32.const 128)) (then
      (local.set $left (i32.add (i32.const 1)(i32.add
        (i32.ge_u (local.get $c)(i32.const 224))(i32.ge_u (local.get $c)(i32.const 240)))))
      (local.set $c (i32.and (local.get $c)(i32.shr_u (i32.const 63)(local.get $left))))
      (loop $more
        (if (i32.ge_u (local.get $i)(local.get $n)) (then unreachable))
        (local.set $c (i32.or (i32.shl (local.get $c)(i32.const 6))
          (i32.and (i32.load8_u (i32.add (local.get $start)(local.get $i)))(i32.const 63))))
        (local.set $i (i32.add (local.get $i)(i32.const 1)))
        (br_if $more (local.tee $left (i32.sub (local.get $left)(i32.const 1)))))))
    (if (i32.ge_u (local.get $c)(i32.const 65536)) (then
      (call $text_put (f64.convert_i32_u (local.get $units))
        (f64.convert_i32_u (i32.add (i32.const 0xd7c0)(i32.shr_u (local.get $c)(i32.const 10)))))
      (local.set $units (i32.add (local.get $units)(i32.const 1)))
      (local.set $c (i32.or (i32.const 0xdc00)(i32.and (local.get $c)(i32.const 1023))))))
    (call $text_put (f64.convert_i32_u (local.get $units))(f64.convert_i32_u (local.get $c)))
    (local.set $units (i32.add (local.get $units)(i32.const 1))) (br $next)))
  (call $text_end))
(func $encode (param $p i32)(param $v f64)
  (local $n i32)(local $data i32)(local $i i32)(local $out i32)(local $c i32)(local $low i32)(local $shift i32)
  (local.set $n (i32.trunc_f64_u (call $text_open (local.get $v))))
  (local.set $data (call $alloc (local.get $n)(i32.const 3)))
  (local.set $out (local.get $data))
  (block $done (loop $next
    (br_if $done (i32.ge_u (local.get $i)(local.get $n)))
    (local.set $c (i32.trunc_f64_u (call $text_unit (f64.convert_i32_u (local.get $i)))))
    (local.set $i (i32.add (local.get $i)(i32.const 1)))
    (if (i32.eq (i32.and (local.get $c)(i32.const 0xf800))(i32.const 0xd800)) (then
      (if (i32.or (i32.ge_u (local.get $i)(local.get $n))(i32.ge_u (local.get $c)(i32.const 0xdc00))) (then unreachable))
      (local.set $low (i32.trunc_f64_u (call $text_unit (f64.convert_i32_u (local.get $i)))))
      (if (i32.ne (i32.and (local.get $low)(i32.const 0xfc00))(i32.const 0xdc00)) (then unreachable))
      (local.set $i (i32.add (local.get $i)(i32.const 1)))
      (local.set $c (i32.add (i32.shl (i32.sub (local.get $c)(i32.const 0xd7c0))(i32.const 10))
                             (i32.and (local.get $low)(i32.const 1023))))))
    (if (i32.lt_u (local.get $c)(i32.const 128))
      (then (i32.store8 (local.get $out)(local.get $c)))
      (else
        (local.set $shift (select (i32.const 6)
          (select (i32.const 12)(i32.const 18)(i32.lt_u (local.get $c)(i32.const 65536)))
          (i32.lt_u (local.get $c)(i32.const 2048))))
        (i32.store8 (local.get $out)(i32.or
          (select (i32.const 192) (select (i32.const 224)(i32.const 240)(i32.eq (local.get $shift)(i32.const 12)))
             (i32.eq (local.get $shift)(i32.const 6)))
          (i32.shr_u (local.get $c)(local.get $shift))))
        (loop $more
          (local.set $shift (i32.sub (local.get $shift)(i32.const 6)))
          (local.set $out (i32.add (local.get $out)(i32.const 1)))
          (i32.store8 (local.get $out)(i32.or (i32.const 128)
            (i32.and (i32.shr_u (local.get $c)(local.get $shift))(i32.const 63))))
          (br_if $more (local.get $shift)))))
    (local.set $out (i32.add (local.get $out)(i32.const 1))) (br $next)))
  (i32.store (local.get $p)(local.get $data))
  (i32.store offset=4 (local.get $p)(i32.sub (local.get $out)(local.get $data))))`;
