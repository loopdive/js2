//! Integers of every width, floats, and their conversions and texts.
use std::hint::black_box as given;

macro_rules! integers {
    ($($type:ident)+) => { $({
        let values: [$type; 8] = given([0, 1, 7, 100, $type::MAX, $type::MIN, $type::MAX / 3, $type::MIN / 5 + 2]);
        let mut hash = 0u64;
        let mut note = |value: u64| hash = (hash.rotate_left(5) ^ value).wrapping_mul(0x517c_c1b7_2722_0a95);
        for a in values {
            for text in [format!("{a}"), format!("{a:x}"), format!("{a:#b}"), format!("{a:>42o}")] {
                text.bytes().for_each(|byte| note(byte.into()));
            }
            note(a.count_ones().into());
            note(a.leading_zeros().into());
            note(a.trailing_zeros().into());
            note(a.swap_bytes() as u64);
            note(a.reverse_bits() as u64);
            note((a as f64).to_bits());
            note((a as f32).to_bits().into());
            note(a as u8 as u64);
            note(a as i16 as u64);
            note((a as i128 >> 9) as u64);
            for shift in [0, 1, $type::BITS / 2, $type::BITS - 1, $type::BITS, 200] {
                note(a.wrapping_shl(shift) as u64);
                note(a.wrapping_shr(shift) as u64);
                note(a.rotate_left(shift) as u64);
                note(a.checked_shl(shift).map_or(3, |value| value as u64));
            }
            for b in values {
                note(a.wrapping_add(b) as u64);
                note(a.wrapping_sub(b) as u64);
                note(a.wrapping_mul(b) as u64);
                note(a.saturating_add(b) as u64);
                note(a.saturating_sub(b) as u64);
                note(a.saturating_mul(b) as u64);
                let (product, overflows) = a.overflowing_mul(b);
                note(product as u64 ^ overflows as u64);
                note(a.checked_add(b).map_or(1, |value| value as u64));
                note(a.checked_sub(b).map_or(2, |value| value as u64));
                note(a.checked_div(b).map_or(4, |value| value as u64));
                note(a.checked_rem(b).map_or(5, |value| value as u64));
                note(a.checked_rem_euclid(b).map_or(6, |value| value as u64));
                note(a.abs_diff(b) as u64);
                note((a & b | a ^ !b) as u64);
                note(a.cmp(&b) as u64);
                note((a < b) as u64 + 2 * (a >= b) as u64 + 4 * (a == b) as u64);
                note(a.min(b) as u64 ^ a.max(b) as u64);
                note(a.wrapping_pow(b as u32 % 9) as u64);
            }
        }
        println!("{} {hash:016x} {} {}", stringify!($type), values[6].wrapping_neg(), values[7]);
    })+ };
}

macro_rules! floats {
    ($($type:ident)+) => { $({
        let values: [$type; 12] = given([
            0.0, -0.0, 1.5, 2.5, -2.5, 0.1, 1e10, -3.7e-9, 300.7, $type::MAX, $type::INFINITY, $type::NAN,
        ]);
        for a in values {
            print!("{a} {a:?} {a:.3} {a:e} | {} {} {} {} ", a as i8, a as u16, a as i32, a as u64);
            print!("{} {} {} | ", a as i64, a as u128, a as char_code);
            print!("{} {} {} {} ", a.floor(), a.ceil(), a.trunc(), a.round());
            println!("{} {} {}", a.round_ties_even(), a.sqrt(), a.abs().copysign(-1.0));
            for b in values {
                let orders = [a < b, a <= b, a > b, a >= b, a == b, a != b];
                let code = orders.iter().fold(0, |code, &order| code * 2 + order as u32);
                print!("{} {} {code} {:?};", a % b, a.min(b), a.partial_cmp(&b));
            }
            println!();
        }
        println!("{:?}", values.iter().copied().filter(|v| v.is_finite()).fold(0.0, |a: $type, b| a.mul_add(0.5, b)));
    })+ };
}
#[allow(non_camel_case_types)]
type char_code = u8;

fn main() {
    integers!(u8 i8 u16 i16 u32 i32 u64 i64 u128 i128 usize isize);
    floats!(f32 f64);
    let big = given(0x1234_5678_9abc_def0_0fed_cba9_8765_4321_u128);
    println!(
        "{} {} {}",
        big / given(1_000_000_007),
        big % given(1 << 70),
        (big as i128).wrapping_neg() / given(-12345)
    );
    println!("{} {}", big as f64, given(1e30) as u128);
    match given(big >> 100) {
        0x1234567 => println!("wide match"),
        1 | 2 => println!("small"),
        _ => println!("other"),
    }
    let x = given(0.7f64);
    println!(
        "{:.9} {:.9} {:.9} {:.9} {:.9}",
        x.sin(),
        x.exp(),
        x.ln(),
        x.powf(2.5),
        x.atan2(0.3)
    );
    println!(
        "{:?} {:?}",
        "3.25e-3".parse::<f64>(),
        "17976931348623157e400".parse::<f32>()
    );
    println!(
        "{:?} {:?} {:?}",
        "256".parse::<u8>().is_err(),
        "-128".parse::<i8>(),
        i64::from_str_radix("-zz", 36)
    );
    println!(
        "{:08.3}|{:+}|{:<6}|{:^7}|{:#06x}|{:e}",
        3.14159, 5, 'x', true, 255, 1234.5
    );
}
