// _Z17__cublas_multiplyPfPKfS1_S1_iiiiiiiiiiii
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
p2: i32,
p3: i32,
p4: i32,
p5: i32,
p6: i32,
p7: i32,
p8: i32,
p9: i32,
p10: i32,
p11: i32,
p12: i32,
p13: i32,
p14: i32,
p15: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
var<private> leaving: u32 = 0u;
override group_words: u32 = 1u;
var<workgroup> group_memory: array<u32, group_words>;
var<workgroup> shown: array<f32, 2u * group_threads>;
var<private> round: u32 = 0u;
fn neighbour_xor(by: u32) -> u32 { return thread_index ^ by; }
fn neighbour_down(by: u32, width: u32) -> u32 {
  let behind = (thread_index % 32u) % width + by;
  return select(thread_index, thread_index + by, behind < width);
}
var<workgroup> waiting: atomic<u32>;
fn wait(for_whom: i32) -> i32 {
  if (for_whom != 0i) { atomicOr(&waiting, u32(for_whom)); }
  let found = workgroupUniformLoad(&waiting);
  if (thread_index == 0u) { atomicStore(&waiting, 0u); }
  storageBarrier(); workgroupBarrier();
  round = round ^ 1u;
  return select(select(1i, 2i, (found & 2u) != 0u), 0i, found == 0u);
}
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: i32;
var s1: i32;
var s2: i32;
var s3: i32;
var s4: i32;
var s5: i32;
var s6: f32;
var s7: f32;
var s8: i32;
var s9: f32;
var s10: f32;
var s11: f32;
var s12: f32;
var s13: i32;
var s14: i32;
var s15: i32;
var s16: i32;
var s17: i32;
var s18: i32;
var s19: i32;
var s20: i32;
var s21: i32;
var s22: i32;
var s23: i32;
var s24: i32;
var s25: i32;
var s26: i32;
var s27: i32;
var s28: i32;
var s29: i32;
var s30: i32;
var s31: i32;
var s32: i32;
var s33: i32;
var s34: i32;
var s35: i32;
var s36: i32;
var s37: i32;
var s38: i32;
var s39: i32;
var s40: i32;
var s41: i32;
var s42: i32;
var s43: i32;
var s44: i32;
var s45: i32;
var s46: f32;
var s47: i32;
var s48: i32;
var s49: i32;
var s50: i32;
var s51: i32;
var s52: i32;
var s53: i32;
var s54: i32;
var s55: i32;
var s56: i32;
var s57: i32;
var s58: i32;
s0 = (0i);
s1 = (2i);
s2 = (1i);
loop {
switch (0i) { default: {
let v20 = s1;
let v22 = (v20 == (2i));
let v23 = s2;
let v25 = (v23 == (1i));
let v26 = (v22 | v25);
if (v26) {
let v27 = s1;
let v29 = (v27 == (0i));
if (v29) {
let v30 = s0;
s4 = v30;
s5 = v27;
break;
} else {
let v31 = s0;
s3 = v31;
switch (0i) { default: {
switch (0i) { default: {
let v32 = s3;
switch (v32) {
case (1i): {
let v33 = s14;
let v34 = bitcast<f32>(group_memory[(bitcast<u32>(v33)) >> 2u]);
let v35 = s15;
let v36 = bitcast<f32>(group_memory[(bitcast<u32>(v35)) >> 2u]);
let v37 = (v34 * v36);
let v38 = s7;
let v39 = (v38 + v37);
let v40 = s16;
let v41 = bitcast<f32>(group_memory[(bitcast<u32>(v40)) >> 2u]);
let v42 = s17;
let v43 = bitcast<f32>(group_memory[(bitcast<u32>(v42)) >> 2u]);
let v44 = (v41 * v43);
let v45 = (v39 + v44);
let v46 = s18;
let v47 = bitcast<f32>(group_memory[(bitcast<u32>(v46)) >> 2u]);
let v48 = s19;
let v49 = bitcast<f32>(group_memory[(bitcast<u32>(v48)) >> 2u]);
let v50 = (v47 * v49);
let v51 = (v45 + v50);
let v52 = s20;
let v53 = bitcast<f32>(group_memory[(bitcast<u32>(v52)) >> 2u]);
let v54 = s21;
let v55 = bitcast<f32>(group_memory[(bitcast<u32>(v54)) >> 2u]);
let v56 = (v53 * v55);
let v57 = (v51 + v56);
let v58 = s22;
let v59 = bitcast<f32>(group_memory[(bitcast<u32>(v58)) >> 2u]);
let v60 = s23;
let v61 = bitcast<f32>(group_memory[(bitcast<u32>(v60)) >> 2u]);
let v62 = (v59 * v61);
let v63 = (v57 + v62);
let v64 = s24;
let v65 = bitcast<f32>(group_memory[(bitcast<u32>(v64)) >> 2u]);
let v66 = s25;
let v67 = bitcast<f32>(group_memory[(bitcast<u32>(v66)) >> 2u]);
let v68 = (v65 * v67);
let v69 = (v63 + v68);
let v70 = s26;
let v71 = bitcast<f32>(group_memory[(bitcast<u32>(v70)) >> 2u]);
let v72 = s27;
let v73 = bitcast<f32>(group_memory[(bitcast<u32>(v72)) >> 2u]);
let v74 = (v71 * v73);
let v75 = (v69 + v74);
let v76 = s28;
let v77 = bitcast<f32>(group_memory[(bitcast<u32>(v76)) >> 2u]);
let v78 = s29;
let v79 = bitcast<f32>(group_memory[(bitcast<u32>(v78)) >> 2u]);
let v80 = (v77 * v79);
let v81 = (v75 + v80);
let v82 = s30;
let v83 = bitcast<f32>(group_memory[(bitcast<u32>(v82)) >> 2u]);
let v84 = s31;
let v85 = bitcast<f32>(group_memory[(bitcast<u32>(v84)) >> 2u]);
let v86 = (v83 * v85);
let v87 = (v81 + v86);
let v88 = s32;
let v89 = bitcast<f32>(group_memory[(bitcast<u32>(v88)) >> 2u]);
let v90 = s33;
let v91 = bitcast<f32>(group_memory[(bitcast<u32>(v90)) >> 2u]);
let v92 = (v89 * v91);
let v93 = (v87 + v92);
let v94 = s34;
let v95 = bitcast<f32>(group_memory[(bitcast<u32>(v94)) >> 2u]);
let v96 = s35;
let v97 = bitcast<f32>(group_memory[(bitcast<u32>(v96)) >> 2u]);
let v98 = (v95 * v97);
let v99 = (v93 + v98);
let v100 = s36;
let v101 = bitcast<f32>(group_memory[(bitcast<u32>(v100)) >> 2u]);
let v102 = s37;
let v103 = bitcast<f32>(group_memory[(bitcast<u32>(v102)) >> 2u]);
let v104 = (v101 * v103);
let v105 = (v99 + v104);
let v106 = s38;
let v107 = bitcast<f32>(group_memory[(bitcast<u32>(v106)) >> 2u]);
let v108 = s39;
let v109 = bitcast<f32>(group_memory[(bitcast<u32>(v108)) >> 2u]);
let v110 = (v107 * v109);
let v111 = (v105 + v110);
let v112 = s40;
let v113 = bitcast<f32>(group_memory[(bitcast<u32>(v112)) >> 2u]);
let v114 = s41;
let v115 = bitcast<f32>(group_memory[(bitcast<u32>(v114)) >> 2u]);
let v116 = (v113 * v115);
let v117 = (v111 + v116);
let v118 = s42;
let v119 = bitcast<f32>(group_memory[(bitcast<u32>(v118)) >> 2u]);
let v120 = s43;
let v121 = bitcast<f32>(group_memory[(bitcast<u32>(v120)) >> 2u]);
let v122 = (v119 * v121);
let v123 = (v117 + v122);
let v124 = s44;
let v125 = bitcast<f32>(group_memory[(bitcast<u32>(v124)) >> 2u]);
let v126 = s45;
let v127 = bitcast<f32>(group_memory[(bitcast<u32>(v126)) >> 2u]);
let v128 = (v125 * v127);
let v129 = (v123 + v128);
s46 = v129;
s4 = (2i);
s5 = (1i);
leaving = 1u; break;
}
case (2i): {
let v132 = s8;
let v134 = (v132 + (16i));
let v135 = (v134 < arguments.p6);
if (v135) {
let v136 = s46;
s7 = v136;
s8 = v134;
leaving = 2u; break;
} else {
let v137 = s46;
s6 = v137;
leaving = 3u; break;
}
}
case default: {
let v138 = thread.x;
s47 = bitcast<i32>(v138);
let v139 = thread.y;
s48 = bitcast<i32>(v139);
let v140 = (group.x + arguments.first_group_x);
let v142 = (bitcast<i32>(v140) << (bitcast<u32>((4i)) & 31u));
let v143 = (v142 + bitcast<i32>(v139));
s49 = v143;
let v144 = (group.y + arguments.first_group_y);
let v146 = (bitcast<i32>(v144) << (bitcast<u32>((4i)) & 31u));
let v147 = (v146 + bitcast<i32>(v138));
s50 = v147;
let v148 = (group.z + arguments.first_group_z);
let v149 = (bitcast<i32>(v148) * arguments.p11);
let v151 = (v149 * (4i));
let v152 = (arguments.p1 + v151);
let v153 = (v143 * arguments.p9);
let v155 = (v153 * (4i));
let v156 = (v152 + v155);
s51 = v156;
let v157 = (group.z + arguments.first_group_z);
let v158 = (bitcast<i32>(v157) * arguments.p14);
let v160 = (v158 * (4i));
let v161 = (arguments.p2 + v160);
let v162 = (group.y + arguments.first_group_y);
let v164 = (bitcast<i32>(v162) << (bitcast<u32>((4i)) & 31u));
let v165 = (v164 + bitcast<i32>(v139));
let v166 = (v165 * arguments.p13);
let v168 = (v166 * (4i));
let v169 = (v161 + v168);
s52 = v169;
let v171 = (arguments.p6 > (0i));
if (v171) {
let v172 = s49;
let v173 = (v172 < arguments.p4);
s53 = select(0i, 1i, v173);
let v175 = s48;
let v177 = (v175 * (64i));
let v178 = ((0i) + v177);
let v179 = s47;
let v181 = (v179 * (4i));
let v182 = (v178 + v181);
s54 = v182;
let v185 = (v175 * (64i));
let v186 = ((1024i) + v185);
let v188 = (v179 * (4i));
let v189 = (v186 + v188);
s55 = v189;
let v192 = (v175 * (64i));
let v193 = ((0i) + v192);
s14 = v193;
let v196 = (v179 * (64i));
let v197 = ((1024i) + v196);
s15 = v197;
let v200 = (v175 * (64i));
let v201 = ((0i) + v200);
let v203 = (v201 + (4i));
s16 = v203;
let v206 = (v179 * (64i));
let v207 = ((1024i) + v206);
let v209 = (v207 + (4i));
s17 = v209;
let v212 = (v175 * (64i));
let v213 = ((0i) + v212);
let v215 = (v213 + (8i));
s18 = v215;
let v218 = (v179 * (64i));
let v219 = ((1024i) + v218);
let v221 = (v219 + (8i));
s19 = v221;
let v224 = (v175 * (64i));
let v225 = ((0i) + v224);
let v227 = (v225 + (12i));
s20 = v227;
let v230 = (v179 * (64i));
let v231 = ((1024i) + v230);
let v233 = (v231 + (12i));
s21 = v233;
let v236 = (v175 * (64i));
let v237 = ((0i) + v236);
let v239 = (v237 + (16i));
s22 = v239;
let v242 = (v179 * (64i));
let v243 = ((1024i) + v242);
let v245 = (v243 + (16i));
s23 = v245;
let v248 = (v175 * (64i));
let v249 = ((0i) + v248);
let v251 = (v249 + (20i));
s24 = v251;
let v254 = (v179 * (64i));
let v255 = ((1024i) + v254);
let v257 = (v255 + (20i));
s25 = v257;
let v260 = (v175 * (64i));
let v261 = ((0i) + v260);
let v263 = (v261 + (24i));
s26 = v263;
let v266 = (v179 * (64i));
let v267 = ((1024i) + v266);
let v269 = (v267 + (24i));
s27 = v269;
let v272 = (v175 * (64i));
let v273 = ((0i) + v272);
let v275 = (v273 + (28i));
s28 = v275;
let v278 = (v179 * (64i));
let v279 = ((1024i) + v278);
let v281 = (v279 + (28i));
s29 = v281;
let v284 = (v175 * (64i));
let v285 = ((0i) + v284);
let v287 = (v285 + (32i));
s30 = v287;
let v290 = (v179 * (64i));
let v291 = ((1024i) + v290);
let v293 = (v291 + (32i));
s31 = v293;
let v296 = (v175 * (64i));
let v297 = ((0i) + v296);
let v299 = (v297 + (36i));
s32 = v299;
let v302 = (v179 * (64i));
let v303 = ((1024i) + v302);
let v305 = (v303 + (36i));
s33 = v305;
let v308 = (v175 * (64i));
let v309 = ((0i) + v308);
let v311 = (v309 + (40i));
s34 = v311;
let v314 = (v179 * (64i));
let v315 = ((1024i) + v314);
let v317 = (v315 + (40i));
s35 = v317;
let v320 = (v175 * (64i));
let v321 = ((0i) + v320);
let v323 = (v321 + (44i));
s36 = v323;
let v326 = (v179 * (64i));
let v327 = ((1024i) + v326);
let v329 = (v327 + (44i));
s37 = v329;
let v332 = (v175 * (64i));
let v333 = ((0i) + v332);
let v335 = (v333 + (48i));
s38 = v335;
let v338 = (v179 * (64i));
let v339 = ((1024i) + v338);
let v341 = (v339 + (48i));
s39 = v341;
let v344 = (v175 * (64i));
let v345 = ((0i) + v344);
let v347 = (v345 + (52i));
s40 = v347;
let v350 = (v179 * (64i));
let v351 = ((1024i) + v350);
let v353 = (v351 + (52i));
s41 = v353;
let v356 = (v175 * (64i));
let v357 = ((0i) + v356);
let v359 = (v357 + (56i));
s42 = v359;
let v362 = (v179 * (64i));
let v363 = ((1024i) + v362);
let v365 = (v363 + (56i));
s43 = v365;
let v368 = (v175 * (64i));
let v369 = ((0i) + v368);
let v371 = (v369 + (60i));
s44 = v371;
let v374 = (v179 * (64i));
let v375 = ((1024i) + v374);
let v377 = (v375 + (60i));
s45 = v377;
s7 = (0f);
s8 = (0i);
leaving = 2u; break;
} else {
s6 = (0f);
leaving = 3u; break;
}
}
}
if (leaving == 1u) { break; }
if (leaving == 2u) { leaving = 0u; break; }
if (leaving == 3u) { break; }
} }
if (leaving == 1u) { break; }
if (leaving == 3u) { leaving = 0u; break; }
switch (0i) { default: {
let v381 = s8;
let v382 = s47;
let v383 = (v381 + v382);
s56 = v383;
let v384 = (v383 < arguments.p6);
s57 = select(0i, 1i, v384);
let v385 = s53;
let v387 = select((0i), select(0i, 1i, v384), (v385 != 0));
if ((v387 != 0)) {
let v388 = s56;
let v389 = (v388 * arguments.p10);
let v390 = s51;
let v392 = (v389 * (4i));
let v393 = (v390 + v392);
let v394 = bitcast<f32>(memory[(bitcast<u32>(v393)) >> 2u]);
s9 = v394;
break;
} else {
s9 = (0f);
break;
}
} }
switch (0i) { default: {
let v396 = s54;
let v397 = s9;
group_memory[(bitcast<u32>(v396)) >> 2u] = bitcast<u32>(v397);
let v398 = (group.y + arguments.first_group_y);
let v400 = (bitcast<i32>(v398) << (bitcast<u32>((4i)) & 31u));
let v401 = s48;
let v402 = (v400 + v401);
let v403 = (bitcast<u32>(v402) < bitcast<u32>(arguments.p5));
let v404 = s57;
let v406 = select((0i), v404, v403);
if ((v406 != 0)) {
let v407 = s56;
let v408 = (v407 * arguments.p12);
let v409 = s52;
let v411 = (v408 * (4i));
let v412 = (v409 + v411);
let v413 = bitcast<f32>(memory[(bitcast<u32>(v412)) >> 2u]);
s10 = v413;
break;
} else {
s10 = (0f);
break;
}
} }
let v415 = s55;
let v416 = s10;
group_memory[(bitcast<u32>(v415)) >> 2u] = bitcast<u32>(v416);
s4 = (1i);
s5 = (1i);
leaving = 1u; break;
} }
if (leaving == 1u) { leaving = 0u; break; }
switch (0i) { default: {
let v419 = s49;
let v420 = (v419 < arguments.p4);
let v421 = s50;
let v422 = (v421 < arguments.p5);
let v423 = (v420 & v422);
if (v423) {
switch (0i) { default: {
let v425 = (arguments.p3 == (0i));
if (v425) {
let v426 = s6;
s11 = v426;
break;
} else {
let v427 = s49;
let v429 = (v427 * (4i));
let v430 = (arguments.p3 + v429);
let v431 = bitcast<f32>(memory[(bitcast<u32>(v430)) >> 2u]);
let v432 = s6;
let v433 = (v432 + v431);
s11 = v433;
break;
}
} }
switch (0i) { default: {
let v434 = (group.z + arguments.first_group_z);
let v435 = (bitcast<i32>(v434) * arguments.p8);
let v437 = (v435 * (4i));
let v438 = (arguments.p0 + v437);
let v439 = s50;
let v440 = (v439 * arguments.p7);
let v442 = (v440 * (4i));
let v443 = (v438 + v442);
let v444 = s49;
let v446 = (v444 * (4i));
let v447 = (v443 + v446);
s58 = v447;
let v449 = (arguments.p15 == (0i));
if (v449) {
let v450 = s11;
s12 = v450;
break;
} else {
let v451 = s58;
let v452 = bitcast<f32>(memory[(bitcast<u32>(v451)) >> 2u]);
let v453 = s11;
let v454 = (v453 + v452);
s12 = v454;
break;
}
} }
let v455 = s58;
let v456 = s12;
memory[(bitcast<u32>(v455)) >> 2u] = bitcast<u32>(v456);
break;
} else {
break;
}
} }
s4 = (0i);
s5 = (0i);
break;
}
} else {
let v459 = s0;
s4 = v459;
s5 = v20;
break;
}
} }
let v460 = s5;
let v461 = wait(v460);
let v463 = (v461 == (0i));
if (v463) {
return;
} else {
let v464 = s4;
s0 = v464;
s1 = v460;
s2 = v461;
continue;
}
}
}

// _Z13scaled_kernelPfPKffi
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
p2: f32,
p3: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: f32;
var s1: i32;
var s2: f32;
var s3: f32;
switch (0i) { default: {
let v4 = (group.x + arguments.first_group_x);
let v5 = group_size_x;
let v6 = (bitcast<i32>(v5) * bitcast<i32>(v4));
let v7 = thread.x;
let v8 = (v6 + bitcast<i32>(v7));
s1 = v8;
let v9 = (v8 < arguments.p3);
if (v9) {
switch (0i) { default: {
let v10 = s1;
let v12 = (v10 * (4i));
let v13 = (arguments.p1 + v12);
let v14 = bitcast<f32>(memory[(bitcast<u32>(v13)) >> 2u]);
s2 = v14;
let v15 = (v14 * arguments.p2);
s3 = v15;
let v17 = (v14 > (0.5f));
if (v17) {
s0 = (1f);
break;
} else {
let v19 = s2;
let v20 = (-v19);
let v21 = exp(v20);
let v22 = (-v21);
s0 = v22;
break;
}
} }
let v23 = s3;
let v24 = s0;
let v25 = (v23 + v24);
let v26 = s1;
let v28 = (v26 * (4i));
let v29 = (arguments.p0 + v28);
memory[(bitcast<u32>(v29)) >> 2u] = bitcast<u32>(v25);
break;
} else {
break;
}
} }
return;
}

// _Z10sum_kernelPfPKf
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
var<private> leaving: u32 = 0u;
override group_words: u32 = 1u;
var<workgroup> group_memory: array<u32, group_words>;
var<workgroup> shown: array<f32, 2u * group_threads>;
var<private> round: u32 = 0u;
fn neighbour_xor(by: u32) -> u32 { return thread_index ^ by; }
fn neighbour_down(by: u32, width: u32) -> u32 {
  let behind = (thread_index % 32u) % width + by;
  return select(thread_index, thread_index + by, behind < width);
}
fn exchange(value: f32, other: u32) -> f32 {
  shown[thread_index] = value;
  workgroupBarrier();
  let found = shown[other];
  workgroupBarrier();
  return found;
}
fn barrier() { storageBarrier(); workgroupBarrier(); }
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: f32;
var s1: i32;
var s2: f32;
var s3: f32;
switch (0i) { default: {
let v2 = (group.x + arguments.first_group_x);
let v3 = group_size_x;
let v4 = (bitcast<i32>(v3) * bitcast<i32>(v2));
let v5 = thread.x;
let v7 = (v4 * (4i));
let v8 = (arguments.p1 + v7);
let v10 = (bitcast<i32>(v5) * (4i));
let v11 = (v8 + v10);
let v12 = bitcast<f32>(memory[(bitcast<u32>(v11)) >> 2u]);
let v15 = exchange(v12, neighbour_down(bitcast<u32>((16i)), bitcast<u32>((32i))));
let v16 = (v12 + v15);
let v19 = exchange(v16, neighbour_down(bitcast<u32>((8i)), bitcast<u32>((32i))));
let v20 = (v16 + v19);
let v23 = exchange(v20, neighbour_down(bitcast<u32>((4i)), bitcast<u32>((32i))));
let v24 = (v20 + v23);
let v27 = exchange(v24, neighbour_down(bitcast<u32>((2i)), bitcast<u32>((32i))));
let v28 = (v24 + v27);
s2 = v28;
let v31 = exchange(v28, neighbour_down(bitcast<u32>((1i)), bitcast<u32>((32i))));
s3 = v31;
let v32 = thread.x;
let v34 = (bitcast<i32>(v32) & (31i));
let v36 = (v34 == (0i));
if (v36) {
let v37 = s2;
let v38 = s3;
let v39 = (v37 + v38);
let v40 = thread.x;
let v42 = (v40 >> (bitcast<u32>((5i)) & 31u));
let v45 = (bitcast<i32>(v42) * (4i));
let v46 = ((0i) + v45);
group_memory[(bitcast<u32>(v46)) >> 2u] = bitcast<u32>(v39);
break;
} else {
break;
}
} }
switch (0i) { default: {
barrier();
let v47 = thread.x;
let v49 = (bitcast<i32>(v47) == (0i));
if (v49) {
s0 = (0f);
s1 = (0i);
loop {
let v53 = group_size_x;
let v55 = (v53 >> (bitcast<u32>((5i)) & 31u));
let v56 = s1;
let v57 = (bitcast<u32>(v56) < v55);
if (v57) {
let v59 = s1;
let v61 = (v59 * (4i));
let v62 = ((0i) + v61);
let v63 = bitcast<f32>(group_memory[(bitcast<u32>(v62)) >> 2u]);
let v64 = s0;
let v65 = (v64 + v63);
let v67 = (v59 + (1i));
s0 = v65;
s1 = v67;
continue;
} else {
let v68 = (group.x + arguments.first_group_x);
let v70 = (bitcast<i32>(v68) * (4i));
let v71 = (arguments.p0 + v70);
let v72 = s0;
memory[(bitcast<u32>(v71)) >> 2u] = bitcast<u32>(v72);
leaving = 1u; break;
}
}
if (leaving == 1u) { leaving = 0u; break; }
} else {
break;
}
} }
return;
}

// _Z13uneven_kernelPf
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
var<private> leaving: u32 = 0u;
override group_words: u32 = 1u;
var<workgroup> group_memory: array<u32, group_words>;
var<workgroup> shown: array<f32, 2u * group_threads>;
var<private> round: u32 = 0u;
fn neighbour_xor(by: u32) -> u32 { return thread_index ^ by; }
fn neighbour_down(by: u32, width: u32) -> u32 {
  let behind = (thread_index % 32u) % width + by;
  return select(thread_index, thread_index + by, behind < width);
}
var<workgroup> waiting: atomic<u32>;
fn wait(for_whom: i32) -> i32 {
  if (for_whom != 0i) { atomicOr(&waiting, u32(for_whom)); }
  let found = workgroupUniformLoad(&waiting);
  if (thread_index == 0u) { atomicStore(&waiting, 0u); }
  storageBarrier(); workgroupBarrier();
  round = round ^ 1u;
  return select(select(1i, 2i, (found & 2u) != 0u), 0i, found == 0u);
}
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: i32;
var s1: i32;
var s2: i32;
var s3: i32;
var s4: i32;
var s5: i32;
var s6: f32;
var s7: i32;
var s8: f32;
var s9: i32;
var s10: i32;
var s11: i32;
var s12: f32;
var s13: f32;
var s14: f32;
s0 = (0i);
s1 = (2i);
s2 = (1i);
loop {
switch (0i) { default: {
let v5 = s1;
let v7 = (v5 == (2i));
let v8 = s2;
let v10 = (v8 == (1i));
let v11 = (v7 | v10);
if (v11) {
let v12 = s1;
let v14 = (v12 == (0i));
if (v14) {
let v15 = s0;
s4 = v15;
s5 = v12;
break;
} else {
let v16 = s0;
s3 = v16;
switch (0i) { default: {
switch (0i) { default: {
let v17 = s3;
switch (v17) {
case (1i): {
let v18 = s10;
let v20 = (v18 % (5i));
s11 = v20;
let v22 = (v20 > (0i));
if (v22) {
let v23 = s10;
let v25 = (v23 % (64i));
let v28 = (v25 * (4i));
let v29 = ((0i) + v28);
let v30 = bitcast<f32>(group_memory[(bitcast<u32>(v29)) >> 2u]);
let v32 = (v30 + (0f));
s12 = v32;
s4 = (2i);
s5 = (1i);
leaving = 1u; break;
} else {
s6 = (0f);
leaving = 2u; break;
}
}
case (2i): {
let v36 = s11;
let v38 = (v36 == (1i));
if (v38) {
let v39 = s12;
s6 = v39;
leaving = 2u; break;
} else {
let v40 = s10;
let v42 = (v40 + (1i));
let v44 = (v42 % (64i));
let v47 = (v44 * (4i));
let v48 = ((0i) + v47);
let v49 = bitcast<f32>(group_memory[(bitcast<u32>(v48)) >> 2u]);
let v50 = s12;
let v51 = (v50 + v49);
s13 = v51;
s4 = (3i);
s5 = (1i);
leaving = 1u; break;
}
}
case (3i): {
let v54 = s11;
let v56 = (v54 == (2i));
if (v56) {
let v57 = s13;
s6 = v57;
leaving = 2u; break;
} else {
let v58 = s13;
let v60 = (v58 + (100f));
let v61 = s11;
let v63 = (v61 == (3i));
if (v63) {
s6 = v60;
leaving = 2u; break;
} else {
s7 = (3i);
s8 = v60;
leaving = 3u; break;
}
}
}
case (4i): {
let v65 = s7;
let v67 = (v65 + (1i));
let v68 = s11;
let v69 = (v67 == v68);
if (v69) {
let v70 = s14;
s6 = v70;
leaving = 2u; break;
} else {
let v71 = s14;
s7 = v67;
s8 = v71;
leaving = 3u; break;
}
}
case default: {
let v72 = thread.x;
s10 = bitcast<i32>(v72);
let v75 = (bitcast<i32>(v72) * (4i));
let v76 = ((0i) + v75);
group_memory[(bitcast<u32>(v76)) >> 2u] = bitcast<u32>((1f));
s4 = (1i);
s5 = (1i);
leaving = 1u; break;
}
}
if (leaving == 1u) { break; }
if (leaving == 2u) { leaving = 0u; break; }
if (leaving == 3u) { break; }
} }
if (leaving == 1u) { break; }
if (leaving == 3u) { leaving = 0u; break; }
let v80 = (group.x + arguments.first_group_x);
let v81 = group_size_x;
let v82 = (bitcast<i32>(v81) * bitcast<i32>(v80));
let v84 = (v82 * (4i));
let v85 = (arguments.p0 + v84);
let v86 = s10;
let v88 = (v86 * (4i));
let v89 = (v85 + v88);
let v90 = s6;
memory[(bitcast<u32>(v89)) >> 2u] = bitcast<u32>(v90);
s4 = (0i);
s5 = (0i);
leaving = 1u; break;
} }
if (leaving == 1u) { leaving = 0u; break; }
let v93 = s7;
let v94 = s10;
let v95 = (v93 + v94);
let v97 = (v95 % (64i));
let v100 = (v97 * (4i));
let v101 = ((0i) + v100);
let v102 = bitcast<f32>(group_memory[(bitcast<u32>(v101)) >> 2u]);
let v103 = s8;
let v104 = (v103 + v102);
s14 = v104;
s4 = (4i);
s5 = (1i);
break;
}
} else {
let v107 = s0;
s4 = v107;
s5 = v5;
break;
}
} }
let v108 = s5;
let v109 = wait(v108);
let v111 = (v109 == (0i));
if (v111) {
return;
} else {
let v112 = s4;
s0 = v112;
s1 = v108;
s2 = v109;
continue;
}
}
}

// _Z16histogram_kernelPfPjPKii
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
p2: i32,
p3: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<atomic<u32>>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
fn atomic_add_float(address: u32, given: f32) -> f32 {
  var old = atomicLoad(&memory[address >> 2u]);
  loop {
    let answer = atomicCompareExchangeWeak(&memory[address >> 2u], old, bitcast<u32>(bitcast<f32>(old) + given));
    if (answer.exchanged) { return bitcast<f32>(old); }
    old = answer.old_value;
  }
}
fn atomic_increment(address: u32, given: u32) -> u32 {
  var old = atomicLoad(&memory[address >> 2u]);
  loop {
    let answer = atomicCompareExchangeWeak(&memory[address >> 2u], old, select(old + 1u, 0u, old >= given));
    if (answer.exchanged) { return bitcast<u32>(old); }
    old = answer.old_value;
  }
}
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: i32;
switch (0i) { default: {
let v4 = (group.x + arguments.first_group_x);
let v5 = group_size_x;
let v6 = (bitcast<i32>(v5) * bitcast<i32>(v4));
let v7 = thread.x;
let v8 = (v6 + bitcast<i32>(v7));
s0 = v8;
let v9 = (v8 < arguments.p3);
if (v9) {
let v10 = s0;
let v12 = (v10 * (4i));
let v13 = (arguments.p2 + v12);
let v14 = bitcast<i32>(atomicLoad(&memory[(bitcast<u32>(v13)) >> 2u]));
let v16 = (v14 * (4i));
let v17 = (arguments.p0 + v16);
let v18 = f32(v14);
let v20 = (v18 * (0.5f));
let v21 = atomic_add_float(bitcast<u32>(v17), v20);
let v22 = bitcast<i32>(atomicLoad(&memory[(bitcast<u32>(v13)) >> 2u]));
let v24 = (v22 * (4i));
let v25 = (arguments.p1 + v24);
let v27 = atomic_increment(bitcast<u32>(v25), bitcast<u32>((1000i)));
break;
} else {
break;
}
} }
return;
}

// _Z11seen_kernelPiPKi
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
fn barrier() { storageBarrier(); workgroupBarrier(); }
var<workgroup> shown: array<f32, 2u * group_threads>;
var<private> round: u32 = 0u;
fn neighbour_xor(by: u32) -> u32 { return thread_index ^ by; }
fn neighbour_down(by: u32, width: u32) -> u32 {
  let behind = (thread_index % 32u) % width + by;
  return select(thread_index, thread_index + by, behind < width);
}
fn exchange(value: f32, other: u32) -> f32 {
  shown[thread_index] = value;
  workgroupBarrier();
  let found = shown[other];
  workgroupBarrier();
  return found;
}
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
switch (0i) { default: {
let v2 = thread.x;
let v4 = (bitcast<i32>(v2) == (0i));
if (v4) {
let v6 = (arguments.p0 + (768i));
let v8 = (arguments.p1 + (4i));
let v9 = bitcast<i32>(memory[(bitcast<u32>(v8)) >> 2u]);
memory[(bitcast<u32>(v6)) >> 2u] = bitcast<u32>(v9);
break;
} else {
break;
}
} }
barrier();
let v10 = (group.x + arguments.first_group_x);
let v11 = group_size_x;
let v12 = (bitcast<i32>(v11) * bitcast<i32>(v10));
let v13 = thread.x;
let v15 = (arguments.p0 + (768i));
let v16 = bitcast<i32>(memory[(bitcast<u32>(v15)) >> 2u]);
let v17 = thread.x;
let v19 = (bitcast<i32>(v17) * (4i));
let v20 = (arguments.p1 + v19);
let v21 = bitcast<f32>(memory[(bitcast<u32>(v20)) >> 2u]);
let v23 = exchange(v21, neighbour_xor(bitcast<u32>((5i))));
let v24 = bitcast<i32>(v23);
let v25 = (v16 + v24);
let v27 = (v12 * (4i));
let v28 = (arguments.p0 + v27);
let v30 = (bitcast<i32>(v13) * (4i));
let v31 = (v28 + v30);
memory[(bitcast<u32>(v31)) >> 2u] = bitcast<u32>(v25);
return;
}

// _Z12edges_kernelPfPKf
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
fn is_nan(value: f32) -> bool { return (bitcast<u32>(value) & 0x7fffffffu) > 0x7f800000u; }
fn pow_of(base: f32, exponent: f32) -> f32 {
  if (exponent == 0f) { return 1f; }
  if (!(base < 0f)) { return pow(base, exponent); }
  if (trunc(exponent) != exponent) { return bitcast<f32>(no_bits | 2143289344u); }
  let size = pow(-base, exponent);
  return select(size, -size, fract(abs(exponent) * 0.5f) != 0f);
}
fn to_i32(value: f32) -> i32 {
  if (is_nan(value)) { return 0i; }
  return select(i32(value), 2147483647i, value >= 2147483648f);
}
fn to_u32(value: f32) -> u32 {
  if (is_nan(value)) { return 0u; }
  return select(u32(value), 4294967295u, value >= 4294967296f);
}
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
let v2 = thread.x;
let v4 = (bitcast<i32>(v2) * (4i));
let v5 = (arguments.p1 + v4);
let v6 = bitcast<f32>(memory[(bitcast<u32>(v5)) >> 2u]);
let v8 = (is_nan(v6));
let v9 = (is_nan((0f)));
let v10 = (v8 | v9);
let v13 = select((0f), (1f), v10);
let v14 = thread.x;
let v16 = (bitcast<i32>(v14) << (bitcast<u32>((2i)) & 31u));
let v18 = (v16 * (4i));
let v19 = (arguments.p0 + v18);
memory[(bitcast<u32>(v19)) >> 2u] = bitcast<u32>(v13);
let v21 = pow_of(v6, (3f));
let v22 = thread.x;
let v24 = (bitcast<i32>(v22) << (bitcast<u32>((2i)) & 31u));
let v26 = (v24 | (1i));
let v28 = (v26 * (4i));
let v29 = (arguments.p0 + v28);
memory[(bitcast<u32>(v29)) >> 2u] = bitcast<u32>(v21);
let v31 = pow_of(v6, (2f));
let v32 = thread.x;
let v34 = (bitcast<i32>(v32) << (bitcast<u32>((2i)) & 31u));
let v36 = (v34 | (2i));
let v38 = (v36 * (4i));
let v39 = (arguments.p0 + v38);
memory[(bitcast<u32>(v39)) >> 2u] = bitcast<u32>(v31);
let v41 = min(v6, (1000000f));
let v42 = v41;
let v43 = to_i32(v42);
let v44 = f32(v43);
let v45 = thread.x;
let v47 = (bitcast<i32>(v45) << (bitcast<u32>((2i)) & 31u));
let v49 = (v47 | (3i));
let v51 = (v49 * (4i));
let v52 = (arguments.p0 + v51);
memory[(bitcast<u32>(v52)) >> 2u] = bitcast<u32>(v44);
return;
}
