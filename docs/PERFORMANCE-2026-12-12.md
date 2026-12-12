# Rendering and world construction, 12 December 2026

Baseline `667e10e` on master. The flight model, the 240 Hz physics tick, display presets, draw distances, grass density and AO sample counts are unchanged. The earlier [October methods](PERFORMANCE-2026-10-25.md) remain useful for historical comparisons.

## Runtime changes

- `59ae7aa` uses the resolved multisample depth for GTAO. The shader stores occlusion and the reconstructed normal in one half-float texel for the denoiser. This removes an extra geometry pass and the two full-screen filters have no depth attachments. Shading differs slightly where surfaces meet. Thin edges initially showed black outlines. The shader now softens unreliable grazing normals and clamps the horizon calculation. Compare with `?depthAO=0` to force the old geometry pass. `?ao=0` disables both. Keep the shader compatibility check and revalidate on Three upgrades.
- `72e5b11` gives each camera a compact list of occupied grass blocks. One offset covers 256 cells. The shader skips padding on partial blocks. Its bend direction stays normalized even under strong wash so a blade cannot stretch outside the culling box. The scene hook must run before Three uploads geometry, with the current camera matrices. This supersedes October's separate mesh per tile.
- `c0d6ad8` streams transformed scenery into packed buffers by material and shadow flags. The builder snapshots mutable inputs when added. Keep indexed triangles, baked shade, normalized attributes and 32-bit indices where primitive restart requires them.
- `f61d605` draws a moving sun map directly. Once the view holds still it saves the static pass and draws movers on top, then restores on later frames. Ten moving updates did zero copies, followed by one per stationary update. Both stationary maps matched every colour byte of the direct render. The test must use the full scene render. Calling the shadow renderer alone failed because Three had no current render state.
- `3868c4d` precomputes permanent pin weights and particle offsets, accumulates normals in place and defers square roots until a contact is possible. The solver keeps its previous iteration order, rate and interpolation.

## How to repeat

Build each revision in a separate checkout or output directory. Use an unused port for each Vite child, wait for its own Local banner and verify the build. Keep browser benchmarks serial. On Windows always use `tools/browser-safety.mjs` for Chrome.

```sh
npm run check
npm run build -- --outDir scratch/dec-final
node tests/run-e2e.mjs depth-ao shadow-cache phone-batches phone-memory people e2e.mjs --outDir scratch/dec-final --port 4771
node tests/perf-batch.mjs --baseline=667e10e
node tests/perf-cloth.mjs --baseline=667e10e
node tests/perf-render.mjs BEFORE_URL AFTER_URL
node tests/perf-render.mjs BEFORE_URL AFTER_URL --phone
node tests/perf-bench.mjs URL --size 1920x1080 --settle 1200 --ms 2100 --out flight
node tests/perf-interleave.mjs BEFORE_URL AFTER_URL
node tests/perf-interleave-summary.mjs
```

For the repeat, save the first `test-results/perf/interleave.json` to a second filename, then run `node tests/perf-interleave.mjs AFTER_URL BEFORE_URL chinook skycrane`. Give the summary tool both JSON paths, original first. Use the same two servers throughout. It pairs by aircraft, location and view, and uses the URLs to reverse the second comparison.

The component comparisons need Git history. The packing regression uses getY/getZ on buffer attributes and tests for the presence of index 65535. Three's plane index order ends at a different vertex. Local reports and captures live in `test-results/perf/`, `test-results/depth-ao/` and `logs/reviews/dec-*`. Named logs preserve failures because the default summary gets overwritten.

## Evidence

Chrome on Windows with ANGLE D3D11 and an RTX 3080 Ti. Fixed cameras ran in alternating order for three rounds. Desktop used 1920×1080 high, phone emulation used 390×844 medium, DPR 1. Counts cover the postprocessing render of the paused scene. No physical mobile hardware was measured.

| View | Draw calls before → after | Triangles before → after |
| --- | ---: | ---: |
| Desktop kitchen | 798 → 433 | 1,872,941 → 1,202,625 |
| Desktop garden | 517 → 319 | 1,883,991 → 1,186,153 |
| Desktop street | 149 → 89 | 472,089 → 291,304 |
| Phone kitchen | 145 → 142 | 343,746 → 308,418 |
| Phone garden | 122 → 116 | 357,252 → 255,468 |
| Phone street | 52 → 52 | 99,241 → 99,241 |

Desktop counts were identical after the grass and packed-mesh commits. The phone comparison used the grass commit. Phone timing was flat. Median desktop ready time in the packed-mesh comparison was 4.67 → 4.37 seconds over three loads, with a slow 8.07 s first baseline load. Treat startup as indicative only.

Seven alternating CPU samples per implementation gave 72.27 → 57.95 ms to build 6,000 synthetic pieces with byte-identical attributes and indices. Cloth at 120 updates per second measured 1.001 → 0.789 ms/update on high, 0.098 → 0.066 on low. Both tiers matched the old particle positions, displayed positions and normals through 240 variable frame intervals.

Long sequential uncapped hover runs varied with other workloads. Across two 12-scenario sweeps per build, median FPS was 156.1 at baseline and 151.1 after the first three changes. The latter sweeps separately measured 184.6 and 123.1, with some stalls over 300 ms. This comparison cannot establish a general FPS gain. A single draw-count reading also depends on whether the hook camera drew that frame.

## Matched flight workloads

The interleaved test compares the final runtime (`3868c4d`) with `667e10e`. It advances one page at a time, alternating order over five rounds. It drops 12 transition frames then measures 60 frames per block. The aircraft hovers on autopilot, with strikes and recording disabled, 1920×1080 high, fixed DPR 1. Both pages advance 1/120 s of game time per native animation callback at world speed 1. The hook camera draws every second frame in the cockpit. Each block checks the aircraft remains in flight, the view and DPR match, and the expected physics ticks happened. This fixes the work per frame even if one build runs faster.

CPU is median callback time across 300 frames per scenario per build. Wall time is the median block time per frame including browser pacing. Draw calls are the median block average. These measure throughput in uncapped Chrome. A physical display, a phone GPU, controller latency and long-session stutters require separate testing.

| Scenario | CPU ms | Wall ms | Draw calls |
| --- | ---: | ---: | ---: |
| micro house chase | 6.00 → 4.60 | 6.34 → 4.70 | 756 → 454 |
| micro house cockpit | 6.20 → 4.70 | 6.60 → 5.06 | 798 → 537 |
| micro garden chase | 5.40 → 3.90 | 5.61 → 4.26 | 664 → 419 |
| micro garden cockpit | 6.20 → 5.20 | 6.42 → 5.49 | 786 → 542 |
| chinook house chase | 6.40 → 5.60 | 6.71 → 5.96 | 993 → 608 |
| chinook house cockpit | 8.00 → 8.70 | 8.72 → 14.21 | 901 → 637 |
| chinook garden chase | 13.80 → 12.90 | 12.09 → 11.34 | 873 → 559 |
| chinook garden cockpit | 13.60 → 11.90 | 13.17 → 10.95 | 864 → 628 |
| skycrane house chase | 10.20 → 12.70 | 14.95 → 13.23 | 1022 → 616 |
| skycrane house cockpit | 7.70 → 6.70 | 9.10 → 8.18 | 878 → 631 |
| skycrane garden chase | 7.20 → 6.10 | 8.67 → 7.67 | 880 → 557 |
| skycrane garden cockpit | 7.90 → 7.20 | 9.41 → 8.45 | 877 → 643 |

Across these 12 scenarios the median relative reduction was 11.5% for wall time and about 13% for CPU time. The table uses the benchmark's upper middle callback for 300 samples. The summary tool averages the two middle values for even samples and leaves draw counts unrounded. The kitchen Chinook cockpit was slower on both measures. The Skycrane kitchen chase camera also took more CPU time. To check those results, I repeated all eight heavy helicopter scenarios with the URLs reversed. Save the first JSON report before repeating because each run writes the same filename.

| Second run, baseline → new, ms/frame | Kitchen chase | Kitchen cockpit | Garden chase | Garden cockpit |
| --- | ---: | ---: | ---: | ---: |
| Chinook | 7.81 → 11.49 | 9.19 → 8.28 | 8.39 → 7.33 | 10.80 → 13.51 |
| Skycrane | 8.19 → 7.23 | 8.03 → 8.20 | 8.96 → 8.05 | 8.80 → 8.29 |

Combining both runs gives each heavy helicopter ten blocks per build and each micro scenario five. For each scenario take the median of its blocks per build, divide the new time by the baseline, then take the median of those ratios across the 12 scenarios. By that measure **frame time fell 9.6%**, draw calls fell 34.3% and triangles fell 32.7%. The four micro views took 14.5–25.9% less time. Changes as small as the pooled Chinook kitchen cockpit result (9.02 → 8.82 ms) are within the variability of the run. Draw counts fell in every sample group, including the slower ones.

## Validation and troubleshooting

The full local check passed on rerun, including the original Chinook CPU budget. The first pass measured 1.330 ms against 1 ms under load and the repeat measured 0.555 ms. Keep other performance runs idle before investigating a timing miss. Six selected browser suites passed 95 checks in total, including direct shadow comparisons and depth AO. The production smoke test entered cockpit flight on all three aircraft on desktop and in a touch viewport without JS or GL errors. An early portrait capture showed overlapping hints during rapid aircraft switching. Physical touch controls and native pointer capture remain separate acceptance checks.

The people suite failed the same cup-offer check on GitHub at baseline and after the changes. Agnes needs 1.4 seconds nearby in simulation time. With high quality forced on a busy SwiftShader renderer, 30.2 seconds of wall time advanced the simulation only 1.75 seconds. At 1.47 simulated seconds the offer was already visible. A single 30-second wait still timed out before the intended 2.45 simulated seconds, and later fixed sleeps checked the second tea reaction and collision too early. Use the original play intervals for the sequence with a 120-second wall-time guard per wait. Check the reactions independently. To reproduce on Windows, set `HELICOPTEA_SOFTWARE_GL=1` in the child environment for the people suite.

With the updated fixture all 15 checks passed on both local renderers. The software run took 178.6 seconds and the hardware run took 31.3 seconds. These are full suite durations, including startup and captures.
