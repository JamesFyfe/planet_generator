# Progress

## 2026-11-27 — Phase 0 scaffold

**Changed.** pnpm workspace with `packages/engine`, `packages/renderer`, and `apps/explorer`. Strict TypeScript, ESLint, Prettier, and Vitest in every package. Root scripts `dev`, `build`, `test`, `lint`, `typecheck`, and `check`. GitHub Actions runs `pnpm check` on pull requests.

Engine: mulberry32 PRNG, seeded 3D simplex, fBm, ridged multifractal, billow, domain warp, and Worley. All take a seed. Tests cover determinism, ranges, and seed changes. Parameter registry has `seed`, `radius` (meters, 5 km–500 km, default 50 km), and `noiseScale`. `PlanetParams.version` is 1.

Explorer: Vite + React + R3F unit sphere, orbit controls, zustand store, leva panel generated from the registry, and a readout of the store. The engine is imported from source. The renderer package is reserved and not imported yet. No `vercel.json`.

**Unfinished.** No terrain, LOD, chunks, workers, atmosphere, or renderer meshes. `noiseScale` is stored and not sampled. `Planet`, chunk request/response, and the feature-layer interface are intentionally undefined.

**Known issues.** The placeholder mesh is unit-sized so orbit controls have a stable target; radius is not applied to geometry yet. Simplex permutations are cached for the process lifetime; results do not depend on call order. Vercel still needs the dashboard checkbox that includes source files outside `apps/explorer`. The production JS chunk is about 1.3 MB (about 386 KB gzip) because three.js ships in the first load. drei logs a `THREE.Clock` deprecation warning from three r187; it does not affect the placeholder.

**Next.** Phase 1: single-resolution cube-sphere displaced by layered noise, sea level, height-based color, flat normals, and a debug-view channel switch.

## 2026-11-27 — Phase 0 review fixes

**Changed.** Worley grows its search shell until the second-nearest feature point cannot lie farther out. A fixed 3×3×3 reported a too-large `f2` on some samples. The simplex seed test now checks negative and non-finite seeds against `normalizeSeed`. Leva number boxes are wide enough for a 7-digit seed and a 6-digit radius in meters, and the panel is wide enough for the "Noise scale" label. CI runs `pnpm build` after `pnpm check`.

**Unfinished.** Same as the scaffold note. Radius stays in meters on the slider; the number box is wider so 500000 fits.

**Known issues.** Unchanged, apart from the Worley neighborhood and the clipped slider text, which are fixed.

**Next.** Phase 1, as above.

## 2026-11-27 — Phase 1 sphere and noise displacement

**Changed.** `PlanetParams` is version 2. The registry now includes `octaves`, `amplitude` (meters), and `seaLevel` (meters), beside the existing `noiseScale`. `createPlanet(params).sample(dir)` returns height and sea-relative height from fBm at the unit-sphere direction. Amplitude is applied once inside `sample`.

`buildPlanetMesh` builds one spherified cube (`PLANET_MESH_SEGMENTS` = 128) as typed arrays: positions, finite-difference normals, channel colors, and indices. Positions are planet-centered and divided by radius (`1 + height / radius`) so the buffer stays near unit length. The explorer orbits that mesh. Debug channels are `terrain`, `height`, and `slope`; the dropdown is generated from `DEBUG_CHANNEL_REGISTRY`. Terrain is lit; the data channels are unlit.

Screenshots, default settings except the seed: `docs/screenshots/phase-1/seed-1-terrain.png`, `seed-42-terrain.png`, `seed-1-height.png`, `seed-1-slope.png`.

Merged `d36bc5a` (Worley shell search, leva number-box width, CI `pnpm build`). The height field does not call Worley, so samples are unchanged. `App.tsx` keeps that panel theme so the new sliders do not clip seed or radius again.

**Unfinished.** No chunks, LOD, workers, floating origin, biomes, or `buildChunk`. Generation still runs on the main thread. The whole planet is one mesh.

**Known issues.** A full rebuild is about 200 ms, so slider drags are debounced by 80 ms and the mesh updates when the drag pauses. At high noise scale the grid is coarser than the noise, and cube-face edges show up as aliasing rather than a crack in `sample`. Coastlines are stair-stepped at this resolution. Amplitude can exceed radius at the slider extremes and pull the surface through the center. The shore band is a small fraction of radius and amplitude so it reads from orbit; it is not a physical beach width. The checked-in screenshots were taken before the panel theme merge, so their radius box still shows four digits. drei still logs the `THREE.Clock` deprecation from three r187.

**Next.** Phase 2: quadtree chunks, worker generation, skirts, and a floating origin with chunk-local positions.

## 2026-11-27 — Phase 2 chunk quadtree and LOD (main thread)

**Changed.** Each cube face is a quadtree. `Planet.buildChunk({ face, lod, x, y })` returns chunk-local positions, grid normals, height, sea-relative height, slope, indices, a float64 origin, and a bounding radius. The grid is `CHUNK_GRID_SIZE` (33). Edges grow a skirt so a one-level LOD gap does not crack. `selectChunks` splits the worst screen-space error first, leaves chunks outside the view cone coarse, keeps edge neighbors within one LOD, and does not import three.js. The renderer adds and removes meshes through `ChunkMeshSource` (payload or promise). The explorer implementation is synchronous. The camera stays at the scene origin and each mesh is placed at `origin - camera`. Frustum and horizon culling hide the rest. The overlay shows chunk count, visible count, last and average generation time, and max LOD. Debug channel `lod` colors chunks by level. The single-resolution mesh helper is unchanged and is no longer what the explorer draws.

Screenshots at seed 1, default params. Distances are from the planet center: orbit 160 km (`seed-1-orbit-terrain.png`), approach 80 km (`seed-1-approach-terrain.png`), about 6 km above the surface (`seed-1-low-terrain.png` and `seed-1-low-height.png`), and 110 km for the LOD rings (`seed-1-low-lod.png`). Files are in `docs/screenshots/phase-2/`.

**Unfinished.** No worker pool, LRU, or cancellation. Generation still runs on the main thread, 32 new meshes per frame once the first shell exists. Vertex morphing between LODs is not implemented. `selectChunks` measures distance to the sphere of `radius`, so a tall mountain is tessellated as if the camera were that peak's height above the mean sphere. The perf flight script is not in this half.

**Known issues.** A fast zoom builds the new leaves over later frames, so the horizon can be coarse until the budget catches up. The selection cap is 2048 leaves before the LOD-gap pass. Coastlines are still stair-stepped because the shore is a vertex-color band on the grid. Skirt depth is a bound, not a measured crack. Shared materials mean a lit and an unlit chunk cannot coexist; the cache key includes the debug channel, so a channel change rebuilds. drei is unused after orbit controls moved into the scene. `THREE.Clock` deprecation from drei is gone with that import.

**Next.** Move `createPlanetChunkSource` behind a worker pool without changing the mesh manager. Add the scripted flight perf log after that, since the 16 ms stall budget depends on generation leaving the main thread.

## 2026-11-27 — Orbit drag direction and pole roll

**Changed.** Pointer drag follows the surface. A right drag increases theta and a down drag decreases phi, which is the direction that matches a camera fixed at the scene origin looking back at the planet. Screen-up is world +Y projected onto the view plane at every latitude. It used to switch to world +X once the view was within about 26° of a pole, and that swap rolled the camera by roughly a right angle in one frame.

**Unfinished.** Same as the phase 2 note. Chunk-edge normals are still one-sided grid differences, so lit seams of several degrees remain on coarse boundaries.

**Known issues.** The orbit stops 0.05 rad short of either pole so the up projection does not vanish. Crossing that clamp ends the pitch instead of tumbling over the pole.

**Next.** Unchanged.

## 2026-11-27 — Phase 2 worker pool

**Changed.** Chunk meshes are built in a Comlink pool (`apps/explorer/src/chunk.worker.ts`), constructed with `new Worker(new URL("./chunk.worker.ts", import.meta.url), { type: "module" })`. The production build emits `chunk.worker-*.js`. The pool is one core fewer than `hardwareConcurrency`, clamped to 1–4. Jobs are ordered by the screen error and distance `selectChunkPlan` already computed (largest error, then closest). `retain` cancels queued work that left the selection; an in-flight job can still fill the LRU, and its promise rejects so the mesh is not uploaded. The LRU holds 1024 payloads. Position, normal, color, and index buffers are transferred. The mesh manager keeps a coarser chunk on screen until every selected replacement is uploaded, and keeps finer meshes until a coarser selection is uploaded. It requests at most 64 new chunks a frame and uploads at most 8.

`pnpm perf` builds the explorer and flies from orbit (3.2 radii) to the surface in headless Chromium. Baseline on this machine, seed 1, default params, 1280×720: average frame 16.70 ms, worst frame 33.30 ms, longest animation-frame task 18.93 ms. Handling a worker message peaked at 0.24 ms. The worst `selectChunkPlan` call was 9.6 ms and the worst mesh sync was 9.2 ms, so the 18.9 ms frame is that work plus the draw, not a chunk build on the main thread. The flight ended 40 m above the surface (camera distance 49,901 m on the 50 km planet). Four worker scripts loaded with HTTP 200. Screenshots: `docs/screenshots/phase-2/seed-1-worker-orbit.png`, `seed-1-worker-ground.png`.

**Unfinished.** Vertex morphing between LODs is still absent, so a refine swaps the parent for its children in one frame. `selectChunks` still measures distance to the sphere of `radius`.

**Vercel preview.** [PR 5](https://github.com/JamesFyfe/planet_generator/pull/5) deployed and the Vercel check is Ready: https://planet-generator-git-cursor-414472a1-jamesfyfes-projects.vercel.app. An anonymous request is a 302 to Vercel SSO (Deployment Protection), and the saved CLI token is rejected, so the worker response was not loaded from that URL. The same production build, served by `vite preview`, requested `chunk.worker-D9QwYHvV.js` four times and each response was HTTP 200.

**Known issues.** One frame interval in the scripted flight was 33.3 ms; the average stayed on a 60 fps cadence. Headless Chromium was launched with Metal (`--use-angle=metal`). Coastlines are still a vertex-color band. Chunk-edge normals are still one-sided. The ground screenshot is a close fill of the surface (2,046 chunks, max LOD 12); cracks would show the dark background and do not.

**Next.** Phase 3 terrain fields. A signed-in look at the preview would still be worth it, because Deployment Protection blocked the anonymous worker check.

## 2026-11-27 — Phase 3 layered terrain and shareable settings

**Changed.** `PlanetParams` is version 3. `noiseScale` and `octaves` are gone. Height is a layered function of the unit direction: domain warp, a continent mask with a coast shelf, ridged mountains gated toward inland, hills, and fine detail. Layer weights are normalized and scaled by `amplitude` (label Relief, meters), then clamped to `[-amplitude, amplitude]`. Every layer knob is in the registry under World, Continents, Mountains, Hills, Detail, Warp, and Surface.

Slope replaces the land color with rock between 0.28 and 0.72 rad. Ocean and the shore band ignore slope. The lit material injects `slope` and `seaHeight` and calls `sampleTriplanar` on a deterministic grain texture. Debug channels stay unlit vertex colors. Worker payloads also transfer sea-relative height and slope.

The panel is generated from the registry and grouped. Earthlike, Highlands, and Archipelago apply their overrides and keep the current seed. The query string stores `v`, `seed`, and clamped non-default params; load restores it and later edits rewrite it with `replaceState`. Save and Load JSON use the same object. Unknown keys, including a version 2 query, are ignored.

Screenshots at default params except the seed: `docs/screenshots/phase-3/seed-1-orbit.png`, `seed-1-ground.png`, `seed-42-orbit.png`, `seed-42-ground.png`, `seed-7-orbit.png`, `seed-7-ground.png`. Orbit is 3.2 radii. The ground frames are a stepped descent to about 11 km above the mean sphere, aimed at land.

**Unfinished.** No plates, climate, rivers, or features. The triplanar hook samples placeholder grain, not a texture set. Vertex morphing between LODs is still absent.

**Known issues.** Jumping the camera to the surface can leave coarse parents visible until every selected child has uploaded; stepping the distance down does not. A chunk is about 2 ms in the worker, heavier than the old five-octave fBm. Chunk-edge normals are still one-sided. Skirt depth can hit the quarter-edge cap because the layer frequency is higher than the old noise scale of 1. The grain is faint at orbit distance.

**Next.** Phase 4: atmosphere, water, and lighting.

## 2026-11-28 — Triplanar grain stays on the planet

**Changed.** The lit shader adds `uCameraWorld` to the camera-relative vertex before `sampleTriplanar`. The mesh manager writes that uniform from the same camera it subtracts when placing chunks. Orbiting leaves the grain on the same geographic point.

**Unfinished.** The hook still samples placeholder grain, not a texture set.

**Known issues.** Float32 error on the restored position is an ulp of the camera distance, well under the 90 m tile. The other phase 3 issues are unchanged.

**Next.** Phase 4: atmosphere, water, and lighting.

## 2026-11-28 — Phases 4, 5, and 6 merged onto the layered terrain

**Changed.** Phases 4 and 5 were branched before the layered height field and the chunk workers, so they did not merge. The three phases now sit on current `main` together. `PlanetParams` is version 6.

Atmosphere, stars, clouds, and a sea-level ocean share the floating origin. Time stays outside the engine. Plate fields are baked once per tectonic parameter set; continents and boundary belts are that shelf, and the layered noise remains the detail. Climate advection reads that height, and material class reads crust, boundary, and hotspot from the same bake instead of the continent-mask stand-in. The phase screenshots are in `docs/screenshots/phase-4`, `phase-5`, and `phase-6`.

**Unfinished.** No rivers, weather, or feature stamps. The climate cubemap is still separate from the tectonic cubemap. Hotspots do not move height. The first chunk in each worker pays for its own plate bake.

**Known issues.** A 512 bake is about a second locally and longer on a GitHub runner, so engine tests allow two minutes and a tectonic slider keeps the previous planet until the worker finishes. Climate samples can show a one-cell seam at a cube face. Forest is a thin windward band on the default tectonic shelves.

**Next.** Phase 7 features, using the plate bake for volcanoes and hotspots.

## 2026-11-29 — Atmosphere occlusion, plate ranges, presets, and sky fill

**Changed.** The atmosphere draws the back of the shell and depth-tests against terrain, so the ground covers air behind it. In-scatter fades out just below the local horizon, so the night side is dark except a thin terminator. Plate boundaries are a belt of peaks, passes, and valleys instead of one smooth wall. Default mountain height is 300 m, rift depth is 200 m, and boundary warp is 0.5 with a second octave so the borders jag. The coast ramp is wider and noisy, and still meets at the suture. Earthlike, Highlands, and Archipelago change the plate field (fraction, count, sea level, mountain height). Leva was replaying the previous slider values on that rebuild and writing them back, which snapped every preset to Earthlike; the panel now ignores that replay and pushes the store into the sliders. Day-side terrain gets a sun-aimed hemisphere light, a low ambient, and a shader fill based on whether the point faces the star, so a hill facing away from the sun is no longer black. Night terrain is a little lighter than the old ambient.

**Unfinished.** No aerial perspective on the planet disc: the atmosphere shows at the limb and in the sky, and the terrain covers the column behind it. Rivers, weather, and feature stamps are still absent.

**Known issues.** The continental shelf is still about 2 km, spread over a wider ramp, so a continent edge is a slope rather than a range. A 512 bake is still about a second, and the extra boundary noise makes it somewhat slower.

**Next.** Phase 7 features, using the plate bake for volcanoes and hotspots.

## 2026-11-29 — Twilight fade and night clouds

**Changed.** The atmosphere no longer cuts in-scatter off in a narrow band at the local horizon. A sample stays lit until the sun ray meets the ground, so the shadow line moves outward with height and the limb glow tapers, darkens, and thins into the night. Columns in full shadow are transparent, so the night side does not keep a dark veil. Clouds share that shadow: day decks stay white, the terminator picks up a warm tint, and the night side is a dim blue at lower opacity.

**Unfinished.** No aerial perspective on the planet disc. Rivers, weather, and feature stamps are still absent.

**Known issues.** The continental shelf is still about 2 km, spread over a wider ramp. A 512 bake is still about a second.

**Next.** Phase 7 features, using the plate bake for volcanoes and hotspots.

## 2026-11-29 — Phase 7a feature layers and craters

**Changed.** `PlanetParams` is version 7. Height is the tectonic shelf, then layered detail, then `FEATURE_LAYERS` in order. A layer generates a seeded list, serves it from a spherical grid hash, and may override height, biome, and material. Craters are the only layer (`order` 100). Volcanoes and canyons should take 200 and 300 and register themselves; they should not edit the sampler. The contract is in `docs/ARCHITECTURE.md` under Feature layers.

Craters use a diameter^-3 power law, uniform positions, and an age bias. Simple bowls have a rim and an ejecta blanket. Wider craters are complex (flat floor, central peak). Older stamps are shallower. A newer crater of similar size replaces the bowl under it; a smaller one only dents that surface. Chunks query stamps near the patch. Bowls smaller than the grid fade out instead of aliasing. `Planet.sample` stays full detail. Density 0 leaves the previous height field unchanged. The Craters debug channel shows `featureMask`. The Airless moon preset drops air, clouds, ocean, and detail noise so the stamps are the relief.

Screenshots, moon preset, seed 4: `docs/screenshots/phase-7/moon-orbit-terrain.png`, `moon-approach-terrain.png`, `moon-ground-terrain.png`, `moon-orbit-craters.png`, `moon-ground-craters.png`.

**Unfinished.** No volcanoes, canyons, dunes, or island chains. Crater color is a bare-rock and basalt blend on the climate biome, so plains between stamps still take the climate palette. The stamp list is capped at 8192, so a large planet at high density is less saturated than the power law alone would be.

**Known issues.** `Planet.sample` and a coarse chunk disagree on purpose where the fade is active. A one-level LOD gap can still show a shallow version of a bowl beside the resolved one; skirts cover the seam, they do not morph it. The flat crust makes the existing chunk-edge lighting seams easier to see than they are on a noisy continent. The first chunk in a worker still pays for the plate bake, and now also for the stamp list. On this machine the moon at seed 4 built chunks in about 14–23 ms on average (42 ms while the first orbit filled), with max LOD 3 from orbit, 6 on approach, and 8 near the ground.

**Next.** Phase 7b volcanoes on the same interface, at order 200, using the plate bake for hotspots and boundaries.

## 2026-11-29 — Phase 7b volcanoes

**Changed.** `PlanetParams` is version 8. Volcanoes are a `FeatureLayer` at order 200. The interface is unchanged. Stamps are placed only from the plate model: subduction arcs on the overriding plate, in the same 0.04–0.28 rad lobe as the tectonic arc; low shields on ocean ridges; hotspot chains that step along plate velocity, youngest on the plume and worn down at the tail. `hotspotCount` stays the tectonic slider, so the hotspot field and the chains are one list. Stratovolcanoes are steep cones and shields are broad. Summit craters and calderas meet the flank with a flat derivative. Erupting edifices add a downslope channel. The cone is basalt. Fresh lava, including an active crater, is material `lava`, and that row's emissive flag is the palette alpha the terrain shader glows. Density 0 leaves the previous height field unchanged. The Volcanoes debug channel reads `featureMask`: dim rust is extinct, bright yellow is erupting. The Lava world preset drops detail noise, lowers sea level under the basins, and turns the volcano sliders up.

Screenshots, seed 5: `docs/screenshots/phase-7/lava-orbit-terrain.png`, `lava-orbit-volcanoes.png`, `lava-orbit-boundaries.png`, `lava-close-terrain.png`, `lava-close-volcanoes.png`, `lava-chain-close-terrain.png`, `earth-chain-orbit-terrain.png`, `earth-chain-orbit-volcanoes.png`, `earth-chain-orbit-hotspots.png`.

**Unfinished.** No canyons, dunes, or island chains beyond the hotspot trails. Craters and volcanoes share `featureMask`, so the two debug views mix where both densities are above zero.

**Known issues.** `Planet.sample` and a coarse chunk disagree on purpose where the LOD fade is active. The first chunk in a worker still pays for the plate bake, the stamp list, and the downslope walks. An arc can gap where the warp pull fails the boundary-pair check. Ridge shields are low and often stay under an Earthlike sea. On the lava preset the wide shore band paints the dry basins blue, so the cones read as the high ground and the glow.

**Next.** Phase 7c canyons at order 300.

## 2026-11-29 — Phase 7c canyons

**Changed.** `PlanetParams` is version 9. Canyons are a `FeatureLayer` at order 300. The interface is unchanged. A path is a polyline of segments in the sphere hash, so a chunk only evaluates segments whose footprint reaches it. Erosional canyons start on arid or elevated land and follow a domain-warped ridged field, plus a meander. Rift valleys and trench slots are separate paths along divergent boundaries: continental rifts are wider with a flat floor and two benches, oceanic ridges are narrower and steeper, and both stop when the next step would leave the land. Depth and width taper at the ends and peak in the middle. Walls are terraced. The cut is clamped to sea level, which is the minimum floor, and it never exceeds the depth slider. Walls and floors set the biome to bare rock and the material to `stratified`. The terrain shader bands that material in 64 m beds and keeps the bands on steep slopes. Count 0 leaves the height field unchanged. The Canyons debug channel reads `featureMask` as the cut divided by that segment's depth. The Canyonlands preset dries the climate and turns the canyon sliders up.

Screenshots, Canyonlands, seed 11: `docs/screenshots/phase-7/canyon-orbit-terrain.png`, `canyon-orbit-canyons.png`, `canyon-rift-terrain.png`, `canyon-rift-canyons.png`, `canyon-wall-terrain.png`, `canyon-wall-canyons.png`.

**Unfinished.** Dunes, salt flats, and island chains beyond the hotspot trails. An oceanic trench only carves where the ridge stands above sea level, so the Canyonlands ocean hides those slots.

**Known issues.** `featureMask` is still shared, so the canyon view mixes with craters and volcanoes when those densities are above zero. A one-level LOD gap can show a wider, shallower scar; skirts cover the crack and do not morph it. The first chunk in a worker pays for the plate bake, the climate sample used to score starts, and the path walk. After that, a chunk on this machine was about 20–35 ms. From orbit the bright part of the mask is the floor, because the walls are a smaller fraction of the depth.

**Next.** Phase 7 surface extras: dunes in deserts, then salt flats.

## 2026-11-29 — Phase 7d dunes, salt flats, and island chains

**Changed.** `PlanetParams` is version 10. Three `FeatureLayer`s, interface unchanged. Islands are order 400, dunes 500, salt 600. Dunes are one sphere-wide stamp: a single octave of ridged noise stretched along the smoothed prevailing wind, so crests run downwind. Steady wind is linear, moderate wind breaks into crescents, and horse latitudes plus a gust make three-arm stars. Coverage is desert and fades into rock, vegetation, and moisture. Crests are about 48 m times amount. The sand material is index 6. Salt pans are the deepest arid climate-grid pits, flattened to the cell floor and painted with material index 7. The crack network is in the shader, so height stays continuous with `Planet.sample`. Shelves are disks on the oceanic side of a continental margin and stop short of a subduction trench. Island arcs sit in the same 0.04–0.28 rad lobe as volcanic arcs. Hotspot islets read `model.hotspots` and do not step along plate velocity. Amount, frequency, shelf width, and archipelago density default to 0, so the Earthlike height field is unchanged. `duneScale` defaults to 1600 m and does not move height while amount is 0. Dune and salt masks share `featureMask`: dunes use 0–0.48, salt uses 0.52–1. The Dune seas preset turns the new sliders up. Archipelago also sets a shelf and a density.

Screenshots, Dune seas, seed 11: `docs/screenshots/phase-7/dune-orbit-terrain.png`, `dune-orbit-dunes.png`, `dune-close-terrain.png`, `dune-close-dunes.png`, `salt-orbit-terrain.png`, `salt-orbit-salt.png`, `salt-close-terrain.png`, `island-orbit-terrain.png`, `coast-orbit-terrain.png`.

**Unfinished.** Nothing in this phase's list. Rivers, names, caves, and photo mode stay out of scope.

**Known issues.** `featureMask` is still one channel. Dunes and salt split it into halves, and either one is overwritten where a crater, volcano, or canyon mask is higher. Islands write no mask. A salt feather below the material threshold can still sit in the salt half of the mask while the surface stays sand. New islands do not rebake climate, so they are not deserts. Shelves lift the floor and stay below sea level; the water color in the coast shot stays deep blue, so the shelf is easier to see in the height test than as a pale band. Salt pans are round stamps and overlap. Island tops are flat disks. A one-level LOD gap can show a faded dune field beside a resolved one. The first chunk in a worker still pays for the plate bake, the climate grid, and the stamp lists.

**Next.** Phase 7 is complete through surface extras. A later pass can give islands their own mask channel if the shared `featureMask` becomes a problem, which would be a contract change.

## 2026-12-10 — Phase 8 hydrology

**Changed.** `PlanetParams` is version 11. A Hydrology group adds `riverDensity`, `rainfallScale`, `lakeSizeThreshold`, `carvingStrength`, and `glacierExtent`. The UI sliders come from the registry. Rivers, lakes, and glaciers are a 64-cell cubemap (`HYDRO_RESOLUTION`), computed once on the global bake. Chunks only sample it. Flow is D8. A step that leaves a face is the cell under the extrapolated cube point, including the corner where three faces meet. Priority-flood fills pits from the ocean. A depression at least `lakeSizeThreshold` in area is a lake at the spill height. An arid basin is endorheic and flow stops in the lake. A wetter basin keeps the lake and overflows to the sea. Accumulation is rainfall times rainfall scale times cell area. Cells past the density threshold, plus the coastal fan at a mouth, are the river network. The valley is subtracted from the tectonic height before detail noise, and a seeded meander plus a shorter octave shifts the thalweg inside one bake cell. Width grows with the square root of accumulation and stays under about one cell. Where the glacier mask is high the cross-section is wider and flatter. Ice is temperature, altitude, and moisture, and it sets material index 8. The ocean mesh is unchanged. Inland water is a second mesh on the same shader, and a quad is drawn only when all four corners are under the water and within 12 m, so a coarse cell cannot stretch into a sheet. Debug views are flow, accumulation, rivers, lakes, and glaciers. The airless moon and lava presets turn the river and glacier sliders off. Sea level now changes the ocean mask and therefore the carved height, so a flooded planet is not the same mesh as the dry one.

On this machine, after the plate bake and the climate grid are cached, the hydrology pass is about 80 ms. The test asserts that pass stays under 2 s. The same test, which also builds the plate bake and the climate grid, finishes in about 3.7 s.

Screenshots, seed 1, default params, clouds off: `docs/screenshots/phase-8/seed-1-orbit-terrain.png`, `seed-1-orbit-rivers.png`, `seed-1-orbit-lakes.png`, `seed-1-orbit-glaciers.png`, `seed-1-orbit-flow.png`, `seed-1-orbit-accumulation.png`, `seed-1-river-ground-terrain.png`, `seed-1-river-ground-rivers.png`, `seed-1-lake-ground-terrain.png`, `seed-1-lake-ground-lakes.png`, `seed-1-glacier-ground-terrain.png`, `seed-1-glacier-ground-glaciers.png`.

**Unfinished.** Nothing else on the phase list. Names, caves, and photo mode stay out of scope.

**Known issues.** The hydrology grid is 64 cells on a side, not the 512 plate bake, so a river is a sample of that coarse drainage plus the meander. A chunk coarser than the channel does not draw a water quad. `featureMask` is still one shared channel. Chunk-edge lighting seams are unchanged. The first chunk in a worker still pays for the plate bake and the climate grid, and now the hydrology pass.

**Next.** Phase 9: planet-type presets and a simple system of moons.

## 2026-12-10 — Phase 10 walking and the space-to-ground transition

**Changed.** Walking, swimming, and free flight share one float64 planet-centered pose. `queryGround` is the collision sample: full-detail `surfaceFrame`, plus sea level or `sample.waterLevel`, so an unloaded chunk cannot open a hole. `queryGroundHeight` reproduces a chunk vertex when given that chunk's grid step. Gravity is radial. Look yaws around local up and pitches around local right. Walk, sprint, and jump stay on the tangent plane. Slopes steeper than 46° reject uphill input and slide. Water deeper than 1.15 m is a swim with the eye pinned 0.32 m above the surface. Shallower water is a wade on the bed. The eye is never integrated below the terrain or the water.

Orbit is unchanged except its closest approach is the terrain or the water, whichever is higher. F enters fly from orbit, returns to orbit from fly, and takes off from a walk. Fly speed grows with altitude (8 m/s at the surface, capped at 80 km/s) and stops 1.5 m above the blocking surface. G lands from orbit or fly within 120 m. The three.js camera stays at the origin. Grain and salt add a camera wrapped to their texture periods so a 1 m step on a large planet does not quantize the shading. `LodSelectionInput.groundRadius` is optional. When the camera direction falls inside a patch, the split uses altitude above that surface, so standing on a peak refines the ground underfoot instead of treating the peak height as clearance above the mean sphere. The HUD shows mode, altitude, speed, the biome id, and local solar time. No name or label system. `PlanetParams` stays version 11.

Screenshots, seed 1, default params, clouds off: `docs/screenshots/phase-10/seed-1-orbit.png`, `seed-1-fly-low.png`, `seed-1-landed.png`, `seed-1-surface.png`, `seed-1-slope.png`, `seed-1-walk.png`, `seed-1-coast.png`. Headless Chromium, same seed: a swim held 0.32 m for 14 m, a 43° slope walk held 1.70 m for 120 m at max LOD 16, takeoff rose to 4.7 m, and the coast swim held 0.32 m.

**Unfinished.** Phase 9 presets and moons. The globe/map view and heightmap or glTF export in the phase 10 plan are not in this task. No recording; the pass is stills plus the altitude trace.

**Known issues.** A steep slope looking along the ground fills the frame, so the mountain shots read as a close surface rather than a vista. The first frames after a fast descent can show unloaded children until the worker queue catches up. Chunk-edge lighting seams are unchanged. Mouse look was checked by the yaw test, not by a dragged recording.

**Next.** Phase 9: planet-type presets and a simple system of moons.

## 2026-12-10 — Inland water sits on the rendered surface

**Changed.** River and lake surfaces were the tectonic thalweg and spill. Detail noise and feature stamps are added after that bake, so the mesh was a flat sheet one to three kilometers above the ground, and the block edges were the coarse hydrology cells. A river is now a skin of 0.3–4 m on the rendered bed. A lake is drawn only where the ground is within 8 m of the spill, so a tectonic pit cannot leave a rectangle of water on the slope. Quads are kept or dropped by that depth, not by the absolute level, so a channel can run downhill. Mouths at or below sea level still belong to the ocean.

**Unfinished.** Phase 9 presets and moons.

**Known issues.** A lake outline is still the 64-cell mask, so a shore can step by about a cell where the basin wall is steeper than the grid. Chunk-edge lighting seams are unchanged.

**Next.** Phase 9: planet-type presets and a simple system of moons.

## 2026-12-10 — Lakes stay in basins

**Changed.** Rivers still drain the plate shelf. A pit is drawn only when the floor is at least 40 m below the outlet, flatter than about six degrees, large enough, and not a summit or a ledge (the land outside the rim is not mostly below the floor). Within that basin, only the lowest gentle cells of the layered terrain are wet, so a peak or a slope in the same pit stays dry. The water is a 4 m layer on that ground, above sea level. A water quad may change level or depth, but not both, so a river can still follow a slope.

**Unfinished.** Phase 9 presets and moons.

**Known issues.** The lake mask is still the 64-cell grid, so a shore can step by about a cell. A closed mountain valley still fills to its spill, which is a lake in the valley rather than a pond on the slope. Chunk-edge lighting seams are unchanged.

**Next.** Phase 9: planet-type presets and a simple system of moons.

## 2026-12-10 — Phase 11 surface scatter and close detail

**Changed.** `PlanetParams` is version 12. A Scatter group adds vegetation density, scatter radius, rock density, detail strength (`surfaceDetail`), and wind sway. The panel is generated from the registry. Quality (low / medium / high) is an explorer preset, not a planet parameter: it scales radius, instance rank, LOD distance, and detail strength. Low drops grass.

`scatterFromChunk` places trees, shrubs, grass, and rocks from a seeded hash of the chunk. The same chunk and seed always return the same buffers. Water, lakes, glaciers, and slopes past the kind limit place nothing. Rivers keep grass and drop trees and rocks. Biome, moisture, and altitude pick the family, so forest, grassland, desert scrub, and tundra do not share a silhouette. The worker attaches the typed arrays to the chunk payload and transfers them. Coarse chunks (grid step above 28 m) stay empty. The renderer instances two mesh variants, a simpler mesh, and a billboard, with overlapping distance fades and a short scale-in, and the shader bends the crown with the wind. Close terrain adds a triplanar detail normal and albedo tint that fades by about 155 m. The airless moon and lava presets turn vegetation off.

Screenshots, seed 1, quality high, clouds off: `docs/screenshots/phase-11/seed-1-forest.png`, `seed-1-grassland.png`, `seed-1-desert.png`, `seed-1-tundra.png`. `pnpm perf` records the orbit flight and a scripted forest walk, including draw calls.

**Unfinished.** Weather, aurora, and the phase 9 presets and moons. The globe view and exports from the phase 10 plan are still out of this task.

**Known issues.** Raising vegetation density rebuilds chunks, because the instance buffers travel with the mesh. Scatter radius, detail strength, and wind sway do not. A newly loaded chunk scales its instances up from zero over about half a second, so a teleport can show a brief empty patch. The orbit flight stays on the 16.7 ms vsync. A scripted walk through temperate forest at medium quality averaged about 29 ms (worst about 50 ms) with roughly 5,000 instances and about 100 draw calls. On seed 1 the flattest temperate forest is a slope above the coast, so the close shot shows grass on that slope more than a stand of trunks. Chunk-edge lighting seams are unchanged.

**Next.** Phase 9: planet-type presets and a simple system of moons.

## 2026-12-11 — Phase 11 weather

**Changed.** `PlanetParams` is version 12. The Weather group adds `weatherIntensity`, `stormFrequency`, `auroraStrength`, `magneticField`, and `weatherFrozen`. Cloud coverage and wind strength stay the existing Clouds and Climate sliders. `sampleWeather(params, direction, timeSeconds)` returns precipitation, cloud cover, fog, wind, dust, haze, storm, lightning, and aurora, or `null` when `atmosphereDensity` is 0. Temperature gates rain and snow (none of one at or below 0°C, none of the other at or above 2°C, so tropics cannot snow). Moisture and the climate rainfall set the intensity. Hot dry land gets dust and haze. Coasts and cool damp air get fog. Storms are low-frequency noise advected by the prevailing wind. `weatherCloudField` is a cached equirectangular mean of that cover, and the cloud shell drifts storm noise with the same wind belts. Aurora sits on a seeded magnetic pole when the atmosphere and the magnetic field are both on. The five weather-only keys are left out of the climate bake key and the chunk cache key.

The explorer samples weather once per frame at the camera and passes it to the renderer. Rain, snow, and dust are camera-space particles. Fog is exponential and fades with altitude. The terrain shader darkens when wet and tints when snowy. A few grass tufts on vegetated biomes sway with the wind. Lightning is a short deterministic flash. None of this runs for an airless body. The moon preset turns the new sliders off.

Screenshots, seed 1, weather clock frozen at the searched state so daylight does not advect the cell away: `docs/screenshots/phase-11/seed-1-rain.png` (storm rain 1.00 over bare rock), `seed-1-snow.png` (snow 0.21 on the ice cap), `seed-1-dust.png` (dust 0.30 on a beach), `seed-1-fog.png` (temperate forest in a fog bank; the HUD still leads with the rain).

**Unfinished.** Instanced vegetation and surface detail live on the other Phase 11 branch. This branch only sways a handful of camera-local tufts. Phase 9 presets and moons, the globe view, and export are still out of scope.

**Known issues.** The cloud shell's storm noise is value noise, not the engine's simplex fbm, so an overhead cell is only approximately the storm under the camera. A climate cube-face seam can still step the weather. The fog band is about a climate cell wide, kilometers on the default planet. Grass is not the scatter system. Headless frames at a few hundred meters show coarse chunks; the close-up mesh is the same LOD path as walking.

**Next.** Phase 9: planet-type presets and a simple system of moons. The other Phase 11 branch can replace the tufts with instanced scatter.

## 2026-12-11 — Weather merged onto surface scatter

**Changed.** The weather branch was merged onto main after surface scatter landed. `PlanetParams` stays version 12 and now carries both the Scatter group and the Weather group. The terrain shader applies the close-range detail, then rain darkening and snow tint. The moon preset turns vegetation and the weather sliders off. Scatter radius, detail strength, and wind sway stay out of the chunk cache key. The five weather sliders stay out of the climate bake key and the chunk cache key.

**Unfinished.** Phase 9 presets and moons. The globe view and export are still out of scope. The weather layer still draws a handful of camera-local grass tufts on top of the instanced scatter.

**Known issues.** Those tufts and the scatter grass can both show on a vegetated biome. The cloud shell's storm noise is still value noise, so an overhead cell only approximates the storm under the camera. A climate cube-face seam can still step the weather. Vegetation density still rebuilds chunks. Chunk-edge lighting seams are unchanged.

**Next.** Phase 9: planet-type presets and a simple system of moons. The camera-local tufts can go once scatter grass is the only vegetation.

## 2026-12-11 — Greener climate and radius-scaled relief

**Changed.** The radius slider is 5 km–50 km (default still 50 km). The build plan's 500 km ceiling is deferred. Shelf, basin, the relief slider, sea level, and river carving are meters on a 50 km planet and scale with `radius / 50 km`. The tectonic cubemap stays in those reference meters, so dragging radius does not rebake it. Default shelf is 700 m (was 2,000) and default relief is 1,200 m (was 4,000). Presets that used the old shelf were retuned so an archipelago still floods and highlands stay high. At 50 km the silhouette is rolling continents. At 8 km the same geography is a tenth of the height, so a small planet is not a crumpled ball.

Climate classifies on the moisture that arrived plus the rain that fell, then dries subtropical interiors. Coasts stay wet. Poles stay cold enough for ice, and cold land gets a moisture floor so they snow instead of turning to sand. Cold-dry land is grassland. Desert is only the warm dry bin. Glacier ice starts below freezing, and the terrain shader whitens crests rather than every high shelf. On the seed-1 climate grid, forest is more than a fifth of land, verdant cover (forest, grassland, savanna) is more than 45%, desert stays under 22%, and ice stays between 4% and 28%.

Screenshots, clouds off: `docs/screenshots/relief/`. Seed 1 at 50 km (`seed-1-orbit-terrain.png`, `seed-1-orbit-biome.png`) and at 8 km (`seed-1-small-orbit-terrain.png`, `seed-1-small-orbit-biome.png`). Seeds 7 and 42 from the fixed orbit (`seed-7-orbit-terrain.png`, `seed-42-orbit-terrain.png`, `seed-42-orbit-biome.png`). Seed 1 on foot in temperate forest, rainforest, and grassland.

**Unfinished.** Radius above 50 km. Canyon width and dune wavelength are still absolute meters, so they cover a larger angle on a small planet. Alpine still starts at 1,800 m, which is near the new peaks at 50 km and above every peak at 5 km.

**Known issues.** The fixed orbit on seed 42 looks at open ocean; the land is a thin limb. `landOnBiome` still prefers sites between 40 m and 1,400 m, which is why the ground shots are the flattest forest and grassland. Dune LOD fade follows each chunk's grid step, so a shared edge on a crest can differ by a few centimeters. A nonzero sea level scales with radius, so the flood fraction stays put; sea level 0 does not move the coast.

**Next.** Phase 9: planet-type presets and a simple system of moons. Raising the radius ceiling needs the feature widths in angular terms, not only the vertical scale.

## 2026-12-11 — Textured vegetation and a longer draw distance

**Changed.** Scatter meshes are sixteen CC0 models from Quaternius's Ultimate Nature pack (two variants for each family: broadleaf, pine, palm, cactus, bush, tundra plant, grass, rock). Credits are in `packages/renderer/assets/vegetation/CREDITS.md`. The close LOD is the mesh. The middle LOD is a crossed card, and the far LOD is a camera-facing billboard. Both cards use one baked albedo of that mesh, so the mip chain is the distance texture. Tree billboards reach the draw radius. Grass cards reach about 900 m instead of 110 m. The default scatter radius is 1,600 m. New chunks are no longer scaled up from zero. Plant instance colors are a brightness, not a second green, so they do not crush the model albedo. Rocks still take the ground tint.

The weather layer no longer draws the camera-following grass tufts. Scatter grass is the only grass.

Screenshots, seed 1, quality high, clouds off: `docs/screenshots/vegetation/seed-1-grassland.png`, `seed-1-desert.png`, `seed-1-tundra.png`, and `seed-1-forest-far.png` (about 27 m up, so the stand reads past the near ground). The ground forest frame is `seed-1-forest.png`; on seed 1 that landing looks across a drop, so the canopy is the aerial frame.

Wind sway is a fraction of the model height. The meshes are already in meters, and the old 0.95 grass value was bending a 0.7 m tuft over by about a meter.

**Unfinished.** Phase 9 presets and moons. The globe view and export are still out of scope. The billboard is a single front view, so a side-on card is the front silhouette turned edgewise until the crossed pair takes over.

**Known issues.** A chunk split still replaces that tile's instances, because placement is per chunk. Vegetation density still rebuilds chunks. The cloud shell's storm noise is still value noise. Chunk-edge lighting seams are unchanged.

**Next.** Phase 9: planet-type presets and a simple system of moons.

## 2026-12-11 — Thinner scatter, stable across LOD

**Changed.** Plants are placed on a cube-face lattice hashed by seed, face, and cell. A parent chunk and the child that contains a plant share yaw, scale, and kind, so a terrain split does not invent a new set in front of the camera. Chunks coarser than 13 m (LOD 7 and below on the default planet) carry no instances. The terrain shader darkens forest, grassland, wetland, savanna, and tundra on those meshes, and again past the distance where the cards fade, so far cover is a darker green instead of a wall of billboards.

Spacing is wider. Forests stay a stand. Grass and shrubs stop a few hundred meters out. Desert cactus is a rare shrub. Rocks are closer together, the default rock density is 1.15, and rock cards reach farther than the grass. The aurora default was 0 in this working tree and failed the pole test; it is 0.8 again, matching the architecture note.

Screenshots, seed 1, quality high, clouds off: `docs/screenshots/vegetation/seed-1-forest.png`, `seed-1-grassland.png`, `seed-1-desert.png`, `seed-1-tundra.png`, and `seed-1-forest-canopy.png` (about 1.6 km up, temperate forest, no tree cards).

**Unfinished.** Phase 9 presets and moons. The globe view and export are still out of scope.

**Known issues.** A plant can still appear or vanish at a split where the coarse and fine grids disagree on slope or biome. `landOnBiome` on seed 1 still looks across a drop, so the ground frames show the far stand more than the floor underfoot. Vegetation density still rebuilds chunks. Chunk-edge lighting seams are unchanged.

**Next.** Phase 9: planet-type presets and a simple system of moons.

## 2026-12-11 — Flat shelves and small detail

**Changed.** The continent sample is cut into flat shelves with a short scarp between them, including the coast. Hills are pinched toward that shelf, so the common case stays put and the tails are knolls and shallower valleys. Detail is mid-frequency roughness of tens of meters. Defaults are continent octaves 2, hill scale 12, detail scale 36, detail octaves 3, and detail strength 0.04. `PLANET_PARAMS_VERSION` stays 12. The locked sample in `planet.test.ts` matches the new field.

Screenshots, clouds off, in `docs/screenshots/terrain-plains/`: seed 1 orbit terrain and slope, a pass at 6,500 m over grassland, and a frame at 120 m. Seed 42 orbit terrain and slope. Slope is dark on the shelf and yellow on scarps and ranges. The grassland pass is a flat top with a short coast. The near frame is a plain.

**Unfinished.** Phase 9 presets and moons. The globe view and export are still out of scope.

**Known issues.** On the dune preset, an 80-point sample no longer includes land above 1,600 m, because the high ground is the top shelf and the ridges rather than a broad ramp. A coarse dune tile can disagree with its neighbor by under a meter where the dune fade follows that tile's grid step; the terrain field on the shared edge matches. Seed 42's fixed orbit still looks at open ocean.

## 2026-12-11 — Narrow tectonic ranges

**Changed.** Collision belts and subduction arcs are long along the plate boundary and narrow across it. The crest is about 0.1 rad, with a steep flank, a sharp top, peaks, and lower passes. Rifts are a little narrower and keep a flat floor. Default mountain height is 1,400 m so the belts read above the shelf; Highlands stays higher at 2,200 m. Heights stay in the bake's reference meters. The aurora default on this branch was 0 and failed the pole test; it is 0.8 again.

Screenshots, clouds off: `docs/screenshots/mountains/seed-1-orbit-terrain.png`, `seed-1-orbit-boundaries.png`, `seed-1-collision-range.png` (about 17 km up, alpine crest), and `seed-42-orbit-boundaries.png`.

**Unfinished.** Phase 9 presets and moons. Volcanic stamps still use the wider 0.04–0.28 rad lobe.

**Known issues.** From orbit the ranges are a few chunks wide, so the crest looks blockier than the bake. Chunk-edge lighting seams are unchanged.

## 2026-12-11 — Local cover inside climate regions

**Changed.** After the regional classifier, `applySubBiome` may replace the stored biome id with an existing neighbor. Temperate forest and grassland trade meadows, savanna does the same with grass, boreal opens clearings into grassland or tundra, rainforest only breaks on its dry edge, and desert scrub is rare grassland. Ocean, ice, beach, wetland, alpine, and bare rock stay themselves. Temperature, moisture, and the 32-cell bake are unchanged. The grove is about 2.4 km on the 50 km planet, and the angle stays put when the radius changes. The aurora default in the vegetation commit was still 0; it is 0.8 again so the pole test matches the architecture note.

Screenshots, clouds off: `docs/screenshots/biomes/seed-1-orbit-biome.png` (large climate regions, local mottling), `seed-1-low-biome.png` and `seed-1-low-terrain.png` (1.8 km up, temperate forest beside grassland), `seed-42-orbit-biome.png`.

**Unfinished.** Phase 9 presets and moons.

**Known issues.** The fixed seed 42 orbit still looks at open ocean, with land on the limb. Chunk-edge lighting seams are unchanged.

## 2026-12-11 — Scatter variety: groves and low rocks

**Changed.** Each family now has four CC0 Quaternius Ultimate Nature models. The tall Rock_1 and Rock_Moss_1 meshes are gone; the replacements are scaled so the long axis is at least 2.7 times the height and the short axis stays wider than the height. Default rock density is 0.9. Trees and shrubs follow a ~70 m cover field, so a grassland has clumps beside open grass, and grass thins inside the clump. Rocks cluster on a shorter field and stay sparse between outcrops. A parent chunk and the child that contains a plant still share yaw, scale, and kind. The aurora default is 0.8 again so the pole test matches the architecture table. No new npm dependency. `PLANET_PARAMS_VERSION` stays 12.

Screenshots, seed 1, quality high, clouds off, weather intensity 0: `docs/screenshots/scatter-variety/seed-1-grassland.png` (open grass in front, a tree clump along the top of the frame), `seed-1-forest.png` (temperate forest stand on the far ground), `seed-1-desert.png`, `seed-1-rocks.png` (low wide slabs on bare rock, about 1.7 m up), and `seed-1-grassland-grove.png` (about 40 m up; tree clumps sit in open grass and are not an even lattice).

**Unfinished.** Phase 9 presets and moons. The globe view and export are still out of scope.

**Known issues.** On seed 1 the desert landing still looks off a cliff at night, so cactus does not read in that frame. Ground forest and grassland still include a drop beyond the stand. A plant can still appear or vanish where the coarse and fine grids disagree on slope or biome. Vegetation density still rebuilds chunks. Chunk-edge lighting seams are unchanged.

**Next.** Phase 9: planet-type presets and a simple system of moons.

## 2026-12-12 — Shelves, ranges, sub-biomes, and scatter merged

**Changed.** The four branches landed together on main: flat continental shelves, narrow rigid ranges, local biome cover, and grove scatter with low wide rocks. The locked planet sample is the combined field. On the dune preset, eighty samples no longer include land above 1,600 m, so the salt test checks the highest of those samples instead. Coarse dune tiles may disagree by under a meter on a shared edge; fine tiles stay within about a decimeter.

**Unfinished.** Phase 9 presets and moons. Volcanic arcs still use the wider lobe.

**Known issues.** The notes on each branch above still apply. Seed 42's fixed orbit still looks at open ocean.

**Next.** Phase 9: planet-type presets and a simple system of moons.
