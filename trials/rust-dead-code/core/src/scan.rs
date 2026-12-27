#[cfg(not(target_feature = "simd128"))]
pub fn count_flagged(flags: &[i32], mask: i32) -> u32 {
    flags.iter().map(|word| (word & mask != 0) as u32).sum()
}

#[cfg(target_feature = "simd128")]
pub fn count_flagged(flags: &[i32], mask: i32) -> u32 {
    use core::arch::wasm32::*;
    let (lanes, rest) = flags.as_chunks::<4>();
    let masks = i32x4_splat(mask);
    let mut counts = i32x4_splat(0);
    for lane in lanes {
        let words = unsafe { v128_load(lane.as_ptr().cast()) };
        // A lane that is true is -1.
        counts = i32x4_sub(counts, i32x4_ne(v128_and(words, masks), i32x4_splat(0)));
    }
    let sum = i32x4_extract_lane::<0>(counts)
        + i32x4_extract_lane::<1>(counts)
        + i32x4_extract_lane::<2>(counts)
        + i32x4_extract_lane::<3>(counts);
    sum as u32
        + rest
            .iter()
            .map(|word| (word & mask != 0) as u32)
            .sum::<u32>()
}
