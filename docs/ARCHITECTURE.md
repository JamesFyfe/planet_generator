# Architecture

Current contracts for Planet Engine. Phase 2 adds the chunk quadtree, screen-space LOD selection, chunk meshes with a floating origin, and a worker pool for chunk generation. The feature-layer interface is a contract: new stamps are new layers, not edits to the sampler.

## Layout

```
packages/engine     Pure TypeScript. Noise, fields, climate, features, chunk generation.
packages/renderer   three.js meshes, materials, and shaders. No React.
apps/explorer       Vite + React + React Three Fiber. Scene, UI, controls, presets.
docs                ARCHITECTURE.md (this file) and PROGRESS.md (handoff notes).
```

`packages/engine` and `packages/renderer` are consumed from TypeScript source (`exports` points at `src/index.ts`). Vite bundles that source into the explorer. There is no separate emit step.

## Dependency rules

- `engine` must not import `renderer`, `apps`, React, three.js, or DOM APIs. It must run in Node and in Web Workers. ESLint enforces the import ban, and bans `Math.random` and `Date.now` inside `packages/engine`.
- `renderer` must not import React or the explorer. It may import engine types, plus `effectiveSeaLevel` so the ocean and the atmosphere sit on the scaled waterline. `createPlanetMesh` and `createChunkMeshManager` upload buffers; they do not sample the planet.
- `explorer` may import both packages. It owns UI state (zustand) and the leva panel. It calls `createPlanet` and `selectChunks`, and asks a worker pool for chunk meshes. The pool calls `planet.buildChunk` off the main thread and hands the typed arrays to the renderer.

## Determinism

Engine output is a pure function of `(params, seed, input)`.

- `createPrng(seed)` is mulberry32. State is one uint32. `normalizeSeed` maps finite numbers into that uint32 space (`>>> 0`); non-finite seeds become `0`.
- `simplex3`, `fbm`, `billow`, `ridgedMultifractal`, `domainWarp`, and `worley` all take that same seed. Permutation tables are cached per seed. The cache is a pure function of the seed, so call order does not change results.
- `createPlanet(params).sample(dir)`, `buildPlanetMesh`, and `planet.buildChunk` use that noise. Tests lock identical output for identical inputs, including an inline snapshot of one sample. `selectChunks` and `chunkLodScore` are pure functions of the camera, radius, and screen parameters.
- `createPlanet` copies and freezes `params`, so later edits to the caller's object do not change the planet.

## Units

Meters. Do not hardcode planet radius, sea level, or any other value that has a parameter. The radius slider is 5 km to 50 km, default 50 km, stored as meters (`5000`, `50000`). The build plan's 500 km ceiling is deferred so relief can be tuned at these sizes.

Shelf, ocean basin, the relief slider, sea level, and river carving are meters on a 50 km planet. `reliefScale` is `radius / 50 km`. The tectonic cubemap stays in those reference meters so a radius change does not rebake it; the surface, climate, and hydrology scale on read. Feature stamps that are off by default keep their own meter sliders, and those cuts scale with radius where the stamp stores a depth.

`sample` height is meters of radial displacement from `params.radius`. Amplitude is applied once inside `sample`. The mesh adds that height to the radius; it does not multiply by amplitude again.

## Parameters

`PLANET_PARAM_REGISTRY` in `@planet/engine` is the only slider list. Each entry has `key`, `label`, `min`, `max`, `default`, `step`, and `group`.

`PlanetParams` is `version` plus every key in `PLANET_PARAM_REGISTRY`. `version` is `PLANET_PARAMS_VERSION` (`12`) and is not a slider. Version 3 replaced the single fBm layer with the layered terrain field. Version 4 adds atmosphere, clouds, and motion. Version 5 adds the tectonic bake. Version 6 adds climate. Version 7 adds craters. Version 8 adds volcanoes. Version 9 adds canyons. Version 10 adds dunes, salt flats, and island shelves. Version 11 adds hydrology. Version 12 adds surface scatter and weather. Vegetation density, rock density, and the scatter radius change which instances exist. Detail strength and wind sway are shader uniforms. Weather intensity, storm frequency, aurora, the magnetic field, and freeze do not change the climate bake or the chunk mesh. `defaultPlanetParams()` builds the object from the registry. `clampPlanetParam` enforces min and max. The explorer store writes through that clamp.

The leva panel is generated from the registry (`controlsFromRegistry`), one folder per `group`. Do not hand-write a slider for a registered parameter. The debug-view dropdown, the preset menu, and the JSON buttons are not planet parameters.

| key               | group      | range                        | default |
| ----------------- | ---------- | ---------------------------- | ------- |
| seed              | World      | 0 – 1_000_000, step 1        | 1       |
| radius            | World      | 5_000 – 50_000 m, step 1_000 | 50_000  |
| continentScale    | Continents | 0.4 – 6, step 0.1            | 1.4     |
| continentOctaves  | Continents | 1 – 6, step 1                | 2       |
| continentStrength | Continents | 0 – 1, step 0.01             | 0.55    |
| coastBias         | Continents | -0.5 – 0.5, step 0.01        | 0.08    |
| mountainScale     | Mountains  | 1 – 12, step 0.1             | 3.5     |
| mountainOctaves   | Mountains  | 1 – 8, step 1                | 5       |
| mountainStrength  | Mountains  | 0 – 1, step 0.01             | 0.4     |
| mountainLandBias  | Mountains  | 0 – 1, step 0.01             | 0.9     |
| hillScale         | Hills      | 2 – 20, step 0.1             | 12      |
| hillOctaves       | Hills      | 1 – 6, step 1                | 3       |
| hillStrength      | Hills      | 0 – 1, step 0.01             | 0.16    |
| detailScale       | Detail     | 6 – 80, step 0.5             | 36      |
| detailOctaves     | Detail     | 1 – 4, step 1                | 3       |
| detailStrength    | Detail     | 0 – 1, step 0.01             | 0.04    |
| warpStrength      | Warp       | 0 – 0.75, step 0.01          | 0.18    |
| warpScale         | Warp       | 0.4 – 6, step 0.1            | 1.1     |
| amplitude         | Surface    | 0 – 20_000 m, step 100       | 1_200   |
| seaLevel          | Surface    | -10_000 – 10_000 m, step 100 | 0       |

Layer scales are frequencies on the unit sphere. Octave counts are rounded to integers before sampling. The continent sample is cut into flat shelves: most of a shelf sits at one height, and the step between shelves is a short scarp, including the coast. `coastBias` still slides that shoreline. Hills are an fBm pinched toward zero, so the common case stays on the shelf and the tails are knolls and shallower valleys. Detail is mid-frequency fBm. On the 50 km reference planet the default scale runs from about a kilometer and a half down to a few hundred meters, and its weight is tens of meters, so a plain stays a plain. Strengths are weights: the shelves, the ridged mountains, the hills, and the detail are divided by the sum of the strengths and then multiplied by `amplitude`, so the sum stays about [-amplitude, amplitude]. The sampled height adds the tectonic shelf on top of that field, so the full relief is the tectonic shelf, the boundary belts, and these layers. `seaLevel` is meters in that same height space. Sea-relative height is `height - seaLevel`.

Atmosphere, cloud, motion, tectonics, and climate keys live in the same registry. Rayleigh and Mie coefficients are stored in 1e-6 per meter. `atmosphereDensity` of 0 is an airless body. `rotationPeriod` is hours. Time itself is not a parameter: the explorer passes `timeSeconds` into the renderer. Tectonic sliders are plate count, continental fraction, activity, mountain height, rift depth, boundary warp, and hotspot count. Climate sliders are star distance, temperature offset, moisture, wind, and biome sharpness. Density and axial tilt are shared with the sky.

`encodePlanetQuery` writes `v`, `seed`, and every other parameter that is not its default. `decodePlanetQuery` fills the rest from the registry and clamps. `planetParamsToJson` / `planetParamsFromJson` are the save and load format. Unknown keys, including the removed `noiseScale` and `octaves`, are ignored. `PLANET_PRESETS` is Earthlike, Highlands, Archipelago, Airless moon, and Lava world. Applying a preset keeps the current seed.

Crater size is the rim-to-rim diameter in meters. If the minimum is above the maximum, generation swaps them. Density 0 generates no stamps, so the default Earthlike height field is unchanged. Density 1 is 2000 craters on the 50 km reference planet, scaled by `(radius / 50 km)^2`, and the list is capped at 8192. Age bias is the exponent on a uniform draw: below 1 produces more ancient craters, above 1 more fresh ones. Depth / diameter and rim height are ratios. Rim height is a fraction of the fresh depth, and older rims are worn down further.

| key              | group   | range                  | default |
| ---------------- | ------- | ---------------------- | ------- |
| craterDensity    | Craters | 0 – 4, step 0.01       | 0       |
| craterMinSize    | Craters | 50 – 20_000 m, step 10 | 400     |
| craterMaxSize    | Craters | 200 – 200_000 m        | 12_000  |
| craterAge        | Craters | 0.25 – 4, step 0.05    | 1       |
| craterDepthRatio | Craters | 0.02 – 0.4, step 0.01  | 0.16    |
| craterRim        | Craters | 0 – 1, step 0.01       | 0.2     |

Volcano density 0 generates no stamps, so the default Earthlike height field is unchanged. Activity biases ages: 0 is mostly extinct and eroded, 2 is mostly young and erupting. Maximum height is the fresh cone, in meters. Caldera chance is the fraction of edifices with a wide summit crater; the rest may still have a small crater. Lava flow length is meters. Hotspot chains use the existing tectonic `hotspotCount`, so the hotspot field and the chains are the same plumes.

| key              | group     | range                    | default |
| ---------------- | --------- | ------------------------ | ------- |
| volcanicActivity | Volcanoes | 0 – 2, step 0.05         | 1       |
| volcanoDensity   | Volcanoes | 0 – 4, step 0.01         | 0       |
| volcanoMaxHeight | Volcanoes | 100 – 12_000 m, step 100 | 4_500   |
| calderaChance    | Volcanoes | 0 – 1, step 0.01         | 0.3     |
| lavaFlowLength   | Volcanoes | 0 – 80_000 m, step 500   | 14_000  |

Dune amount 0 leaves the height field unchanged. Scale is the ridge spacing in meters. Amount 1 raises a crest by about 48 m, small next to the shelf and still visible up close. Salt frequency 0 places no pans. Shelf width 0 leaves the tectonic coast ramp unchanged. Archipelago density 0 places no islets. Hotspot islets read the plate model's hotspot list and stay inside that plume's kernel; they do not step along plate velocity.

| key                | group      | range                   | default |
| ------------------ | ---------- | ----------------------- | ------- |
| duneAmount         | Dunes      | 0 – 2, step 0.01        | 0       |
| duneScale          | Dunes      | 250 – 12_000 m, step 50 | 1_600   |
| saltFlatFrequency  | Salt flats | 0 – 1, step 0.01        | 0       |
| shelfWidth         | Islands    | 0 – 80_000 m, step 500  | 0       |
| archipelagoDensity | Islands    | 0 – 4, step 0.01        | 0       |

River density 0 removes the network. It is the accumulation threshold: density 1 keeps short catchments, and lower densities keep only the larger rivers. Rainfall scale multiplies the climate rainfall before accumulation. Lake size is the minimum area, in square meters, of a depression that is drawn; smaller pits still route flow. Carving is the thalweg depth of a large river, in meters, applied to the baked height before detail noise. Glacier extent 0 removes ice. Extent 1 is the default snow line, and higher values push that line downhill. An airless body (`atmosphereDensity` 0) skips the hydrology bake.

| key               | group     | range                        | default    |
| ----------------- | --------- | ---------------------------- | ---------- |
| riverDensity      | Hydrology | 0 – 1, step 0.01             | 0.55       |
| rainfallScale     | Hydrology | 0 – 4, step 0.05             | 1          |
| lakeSizeThreshold | Hydrology | 0 – 400_000_000 m², step 1e6 | 12_000_000 |
| carvingStrength   | Hydrology | 0 – 2_000 m, step 10         | 220        |
| glacierExtent     | Hydrology | 0 – 2, step 0.05             | 1          |

Vegetation density and rock density scale how many instances a chunk places. Density 0 places none of that kind. Scatter radius is meters around the camera; the renderer fades instances out before that edge. Detail strength is the close-range normal and albedo, not the height-field `detailStrength`. Wind sway is the shader bend. A quality preset (low, medium, high) is an explorer setting, not a planet parameter: it scales the radius, the fraction of instances drawn, the LOD distances, and the detail strength. Low omits grass.

| key               | group   | range            | default |
| ----------------- | ------- | ---------------- | ------- |
| vegetationDensity | Scatter | 0 – 2, step 0.01 | 1       |
| scatterRadius     | Scatter | 80 – 4_000 m     | 1_600   |
| rockDensity       | Scatter | 0 – 2, step 0.01 | 0.9     |
| surfaceDetail     | Scatter | 0 – 1, step 0.01 | 0.75    |
| windSway          | Scatter | 0 – 2, step 0.01 | 0.85    |

Weather intensity scales precipitation, fog, dust, and storms. Storm frequency is how often an advected cell is a storm. Aurora and the magnetic field are zeroed together: no field means no aurora. Freeze locks the weather clock at 0 while the planet can still spin. Cloud coverage and wind are the existing Clouds and Climate sliders. `WEATHER_VISUAL_PARAMS` are omitted from the climate bake key and from the chunk cache key.

| key              | group   | range            | default |
| ---------------- | ------- | ---------------- | ------- |
| weatherIntensity | Weather | 0 – 2, step 0.01 | 1       |
| stormFrequency   | Weather | 0 – 2, step 0.01 | 0.65    |
| auroraStrength   | Weather | 0 – 2, step 0.01 | 0.8     |
| magneticField    | Weather | 0 – 2, step 0.01 | 1       |
| weatherFrozen    | Weather | 0 – 1, step 1    | 0       |

## Noise

All functions are exported from `@planet/engine`.

| function                                      | result                                                    |
| --------------------------------------------- | --------------------------------------------------------- |
| `simplex3(seed, x, y, z)`                     | 3D simplex in [-1, 1]                                     |
| `fbm(seed, x, y, z, options?)`                | normalized fBm in [-1, 1]                                 |
| `billow(seed, x, y, z, options?)`             | absolute simplex, remapped, stacked, in [-1, 1]           |
| `ridgedMultifractal(seed, x, y, z, options?)` | ridged multifractal in [0, 1]                             |
| `domainWarp(seed, x, y, z, options?)`         | input point plus a simplex displacement                   |
| `worley(seed, x, y, z)`                       | `{ f1, f2 }` Euclidean distances, one point per unit cell |

Fractal options are `octaves` (1–16, default 4), `lacunarity` (default 2), `gain` (default 0.5), and `frequency` (default 1). Domain warp options are `amplitude` (default 1) and `frequency` (default 1). Worley has no frequency argument; scale the coordinates instead. The search starts with the query cell and grows one Chebyshev shell at a time until the next shell cannot contain a closer second neighbor. The octave cap exists so a bad value cannot request an unbounded sample loop. The terrain slider stops at 8, under that cap.

## Planet sample

`createPlanet(params)` returns a `Planet`. `Planet.sample(dir)` returns `{ height, seaRelativeHeight }`.

- `dir` is a 3D direction. It is normalized before sampling, so the vector length does not matter. A zero vector throws.
- Height is the tectonic shelf, then the layered detail, then feature stamps in `FEATURE_LAYERS` order. The sample never uses latitude/longitude, so there is no seam at the antimeridian and no pinch at the poles. Amplitude is applied once, as the meter scale of the normalized layer sum. `Planet.sample` is full detail: it does not fade stamps. Chunks pass their grid step and do.
- `featureMask` is the strongest stamp coverage at that direction, in [0, 1]. The Craters channel draws it as bowl coverage. The Volcanoes channel draws the same slot in two bands: dim rust is an extinct cone, bright yellow is erupting or a lava flow. The bands only mix where a crater and a volcano actually overlap.

## Cube sphere

`buildPlanetMesh(planet, channel, segments?)` returns `PlanetMeshData`: `positions`, `normals`, `colors`, `indices`, and `lit`.

- One resolution, `PLANET_MESH_SEGMENTS` (128). The optional `segments` argument exists so tests can build a small grid. There is no LOD.
- The sphere is a spherified cube (Nowell's map), not a normalized cube, so face quads stay roughly even. The map is continuous: vertices duplicated along a cube edge are the same point.
- Each vertex is displaced to `direction * (1 + height / radius)`. Dividing by radius keeps the float32 buffer near unit length instead of storing raw meter-scale positions. The explorer no longer draws this mesh; it draws chunk meshes. The function remains for tests and for a single-resolution bake.
- Normals are finite differences on that displaced sphere, not averages of mesh faces. Slope is the angle between the normal and the radial direction.
- Colors come from the selected debug channel.

## Debug channels

`DEBUG_CHANNEL_REGISTRY` is the list of color outputs. `isDebugChannelId` guards the dropdown.

| id      | label   | coloring                                                 | lit |
| ------- | ------- | -------------------------------------------------------- | --- |
| terrain | Terrain | ocean, shore, land, high ground from sea-relative height | yes |
| height  | Height  | sea-relative height ramp                                 | no  |
| slope   | Slope   | slope-angle ramp                                         | no  |
| lod     | LOD     | one flat color per chunk level                           | no  |

The shore band is the smaller of a radius fraction and a slice of the amplitude, so the coastline stays visible from orbit without swallowing the lowlands. Data channels are unlit so lighting does not hide the ramp. Hydrology adds `flow`, `accumulation`, `rivers`, `lakes`, and `glaciers`. The full list is `DEBUG_CHANNEL_REGISTRY`.

## Chunks and LOD

One quadtree per cube face. `ChunkRequest` is `{ face, lod, x, y }`. Face order matches the cube sphere: `+X, -X, +Y, -Y, +Z, -Z`. `x` and `y` are tile coordinates in `[0, 2^lod)`.

`CHUNK_GRID_SIZE` is 33 (32 quads along an edge). `planet.buildChunk(request)` returns:

- `positions`, `normals`: chunk-local meters and unit normals. The center grid vertex is the origin, so positions stay small at high LOD.
- `height`, `seaRelativeHeight`, `slope`: one value per vertex, including skirt vertices copied from the edge they hang from.
- `riverMask`, `riverWidth`, `flow`, `accumulation`, `lakeMask`, `lakeLevel`, `glacier`, `delta`, `waterLevel`: the hydrology sample at that direction. `waterLevel` is NaN on dry land. Skirts copy the edge they hang from.
- `indices`, `origin` (planet-centered meters, float64), and `boundingRadius`.

Skirts are a ring of vertices pulled toward the planet center. Their depth scales with the chunk edge and with relief times a strength-weighted layer frequency (detail is down-weighted so its high frequency does not always hit the cap). Depth is capped at a quarter of the edge so a steep gradient cannot pull the skirt through the planet.

`selectChunks` returns the leaves that should exist this frame, nearest camera first. `selectChunkPlan` returns those leaves and the screen-error scores already computed for them. A chunk splits while one grid step projects to more than `DEFAULT_PIXEL_ERROR` (4) pixels and the patch can meet the view cone (the tighter of the field of view and the horizon). Chunks entirely outside that cone stay coarse, so the cover is still complete and the budget is spent on the visible surface. Edge neighbors, including across cube faces, stay within `MAX_LOD_GAP` (1). The distance test uses the mean sphere of `radius` for a camera outside a patch. `groundRadius`, when passed, is the surface under the camera: a patch whose mean-sphere bounds contain the camera splits on the altitude above that surface, so a person standing on a peak is not measured as being the peak's height above the ground. `relief` is accepted and checked, and is not added to every bounding sphere: doing that forced a max-LOD disk the size of the amplitude. `chunkLodScore` reports that same screen-space error and distance so the generator can rank a queue without a second definition of the split.

Generation stays behind `ChunkMeshSource`. `createPlanetChunkSource` keeps an LRU of payloads (1024) and a pool of module workers, one fewer than `navigator.hardwareConcurrency`, clamped to 1–4. Each worker is `new Worker(new URL("./chunk.worker.ts", import.meta.url), { type: "module" })`, wrapped with Comlink. The worker builds the chunk, colors it, and transfers the position, normal, color, index, sea-relative height, and slope buffers. The lit terrain material ignores vertex color: a shader mixes ocean, shore, land, and snow from sea-relative height, then replaces steep land with rock, and multiplies a triplanar placeholder texture. `sampleTriplanar` is the hook later phases can point at real materials. Debug channels stay unlit vertex colors. The mesh matrix is camera-relative. The shader adds `uCameraWorld` back before `sampleTriplanar`, so the grain stays on the planet and a shared edge still reconstructs the same point. The queue runs the largest screen error first and the closer patch when those errors match. `retain(selection, view)` drops queued jobs that left the selection; an in-flight job finishes and may fill the cache, but its promise rejects so the mesh is not uploaded. A params or debug-channel change clears the cache and cancels outstanding jobs.

The manager asks for up to 64 missing selected chunks per call, closest first, then uploads at most `buildsPerFrame` geometries per call (default 8). It does not drop a mesh the moment it leaves the selection. The draw set is the selected leaves that are ready, except a coarser ready ancestor stays up until every selected leaf under it is ready, and resident descendants stay up until a coarser selection is uploaded. The swap happens in one call, so the parent does not disappear while its children are still building. A `cacheKey` change throws the meshes and the payload cache away. Frustum and horizon tests set `mesh.visible`. The horizon occluder is `max(radius * 0.5, radius - relief)` so a mountain can still peek over the limb. Chunk vertices are not transformed by a large planet matrix: each mesh sits at `origin - camera`, both subtracted in float64, and the camera stays at the scene origin.

## Coordinates and precision

Units are meters. The Phase 1 helper mesh is still planet-centered and divided by radius. Chunk vertices are chunk-local meters, and the explorer re-centers the scene on the camera every frame. Do not feed raw float32 world positions into planet-scale meshes.

## Atmosphere, plates, and climate

The renderer stacks stars, a directional sun, a hemisphere fill aimed at the sun, a low ambient, a Rayleigh/Mie atmosphere, and a cloud shell in `createPlanetVisuals`. The atmosphere mesh is the back of the shell and depth-tests against the terrain, so the ground hides the air behind it. In-scatter follows the planet's shadow: dense air goes dark at the terminator, and the thin air higher up stays lit farther around the limb, so the glow thins and fades instead of ending in a line. Unlit air is transparent. Clouds use that same shadow line, warm at the terminator and a dim blue on the night side. The terrain shader adds sky light from the sun angle at the surface point, so a day-side slope that faces away from the sun stays lit. The ocean is a chunk attachment so it shares the terrain mesh's floating origin. Density 0 drops the atmosphere, the clouds, and the sky fill. The chunk cache key omits scattering, cloud, and rotation parameters so those sliders do not rebuild meshes.

`createGlobalBake` fills a 512 cubemap per cube face from a domain-warped spherical Voronoi of plates. A second, higher-frequency warp jags the borders. Height is the crust shelf plus boundary relief. Collision ranges and subduction arcs run a long way along the strike and stay narrow across it: the crest belt is about 0.1 rad, with a steep flank, a sharp crest, distinct peaks, and lower passes. Rift valleys are a little narrower and keep a flat floor. It is not one cliff the length of the plate. Layered noise is added when a chunk or `sample` is built, so detail sliders do not rebake. The explorer bakes that cubemap in `bake.worker.ts` and adopts the buffers before `createPlanet`. Chunk workers bake the same fields in their own cache. Debug views: plates, boundaries, uplift, crust, hotspots. Default mountain height is 1,400 m and rift depth is 200 m.

Mean climate is a separate 32-cubemap. Temperature uses latitude relative to axial tilt, lapse rate, star distance, and atmosphere density. Moisture advects with a three-cell wind over the tectonic height. Crust, boundary class, and hotspot intensity come from the plate bake. Biome rules and palettes are data in `packages/engine/src/data`. The lit shader blends those palettes with slope and altitude. The id stored on a sample starts as that regional class. A seeded noise field can then switch it to a compatible existing id: temperate forest and grassland, savanna and grassland, sparse boreal clearings into tundra or grassland, rainforest clearings only on the dry edge, and rare desert scrub into grassland. Ocean, ice, beach, wetland, alpine, and bare rock stay themselves. The grove wavelength is a couple of kilometers on the 50 km planet. Its frequency is `(radius / wavelength) / reliefScale`, so the angle stays put on a smaller planet and the patches do not become continents. Temperature, moisture, and rainfall stay on the 32-cell grid. `biomeSharpness` is still only the regional blend.

## Feature layers

Height order, every sample and every chunk vertex:

1. Tectonic shelf (`GlobalBake` height).
2. Layered detail (`terrainHeight`), normalized into `amplitude`.
3. `FEATURE_LAYERS`, ascending `order`. Each layer sees the height so far. `context.baseHeight` is the height before step 3, so a cut can erase another stamp without erasing the shelf.

A layer is a `FeatureLayer` in `packages/engine/src/features/`:

- `id`, `order` (unique; leave gaps of 100).
- `generate(params)` returns a `FeatureIndex`: the seeded `stamps` and `query(direction, angularRadius, minInfluence?)`.
- `applyHeight(direction, height, context, nearby)` returns the new height.
- `applySurface`, optional, may replace biome and material. Later layers see the surface earlier layers already wrote.
- `mask`, optional, returns coverage in [0, 1]. The pipeline stores the max on `PlanetSample.featureMask`.
- `minQueryInfluence` and `cull`, optional, drop stamps a coarse chunk cannot show.

`query` returns every stamp whose influence disk overlaps the spherical cap, and drops stamps below `minInfluence`. Directions are unit vectors. Influence is an angular radius in radians. `createSphereHash` is the shared index: small stamps sit in a fine cube grid, wide stamps in a coarse one, and a stamp wider than a hemisphere is on a short list every query reads.

To add a layer without editing `sample.ts` or `chunk.ts`:

1. Implement `FeatureLayer` in `packages/engine/src/features/<name>.ts`. Use `createSphereHash` unless the layer has a better index.
2. Append it to `FEATURE_LAYERS` in `packages/engine/src/features/registry.ts`.
3. Add sliders to `PLANET_PARAM_REGISTRY` and bump `PLANET_PARAMS_VERSION`. The explorer panel and the chunk cache key both follow the registry.
4. A dedicated debug color is a new `DEBUG_CHANNEL_REGISTRY` entry. Height, biome, and material do not need one. Craters, Volcanoes, and Canyons all read `featureMask`. Volcano coverage is split into an extinct band below 0.5 and an erupting band above it. Canyon brightness is the cut as a fraction of that segment's depth.

Orders in use: craters `100`, volcanoes `200`, canyons `300`, islands `400`, dunes `500`, salt `600`. Dunes write coverage into the low half of `featureMask` and salt flats write theirs into the high half, so the two debug views can share the one mask. Other feature densities still mix into that value when they are above zero.

### Craters

`craterLayer` stamps are a deterministic list from the crater parameters and the planet seed. Diameters are drawn from a differential power law with exponent 3 (cumulative counts fall as diameter^-2): many small, few large. Positions are uniform on the sphere. Ages are `u ^ craterAge` with 0 youngest and 1 oldest.

A simple crater is a smooth bowl, a raised rim, and an ejecta blanket that falls to zero. The value and the radial derivative match at the center, the rim crest, and the ejecta edge. A crater whose diameter is at least `max(minSize * 6, maxSize * 0.28)` is complex: flat floor, central peak, then the wall up to the same rim. Older stamps are shallower, and their rims and blankets wear down first.

Stamps apply oldest first. A newer crater at least 75% as wide as the bowl under it replaces that bowl, so two overlapping excavations do not add their depths. A smaller newer crater only dents the surface it hit, which leaves a fresh pit in an older floor. Inside the footprint the material shifts toward basalt and the biome toward bare rock, weighted by coverage.

Chunks query the index once, for a cap that reaches the farthest corner, then each vertex filters that list. `Planet.sample` queries per direction and does not fade. A chunk fades a bowl that spans fewer than about 2.25 grid steps and resolves it by about 7 steps, widening the faint dimple so it does not alias as a one-vertex spike. Skirt depth grows with that fade-band error when density is above zero. The camera relief bound includes one maximum bowl plus its rim.

The Airless moon preset turns atmosphere, clouds, oceans, and detail noise off (`strength` 0, so `amplitude` only scales the shader) and sets a high crater density on a flat oceanic shelf. It also sets volcano density and activity to 0.

### Volcanoes

`volcanoLayer` is order 200. The `FeatureLayer` interface is unchanged. Stamps are not scattered on the sphere. `generate` rebuilds the plate model and keeps a site only when the plate data puts it in one of three places:

- Subduction arcs sit on the overriding plate, in the 0.04–0.28 rad lobe. Tectonic arc uplift is a narrower crest beside the trench, about 0.04–0.14 rad. Continent-continent collisions get no volcanoes.
- Ocean-ocean ridges (`BoundaryKind.ridge`) get low shields on the boundary. Continental rifts do not.
- Each tectonic hotspot grows a chain. The head sits on the plume. Older edifices step along the plate-velocity vector, so the chain trails with the plate. Age increases with distance from the hotspot, and the tail is a low eroded island or seamount. `hotspotCount` stays the tectonic slider so the hotspot field and the chains are one list.

A stratovolcano is a steep cone (`steep` 2.35). A shield holds its height out toward a wide base (`steep` 0.72). A summit crater or caldera is a smooth pit whose lip and the outer base both have a flat derivative, so the profile does not step. Age lowers the peak, widens the base, and fills the crater. Activity 0 biases the field old; activity 2 biases it young.

Erupting edifices walk downhill on the pre-feature height (tectonic shelf plus layered detail) and lay a channel: a low centerline between levees, zero at the toe. The channel is a height change and a material change. The cone is dark basalt. Fresh lava, including an active crater lake, is material `lava`. That row's `emissive` flag is stored in the material palette alpha. The terrain shader adds emission from that alpha and skips the snow line, so a flow stays hot on a summit and on the night side.

Chunks fade a cone narrower than about 2.25 grid steps and resolve it by about 7, widening the faint swell so it does not alias as a spike. `Planet.sample` stays full detail. Overlapping cones take the higher displacement rather than adding, which keeps a shared flank continuous. The camera relief bound includes `volcanoMaxHeight` when density is above zero.

The Lava world preset turns detail noise off, drops sea level below the ocean basins, and turns the volcano sliders up so arcs, ridge shields, and hotspot chains are the relief.

### Canyons

`canyonLayer` is order 300. The `FeatureLayer` interface is unchanged. A canyon is a polyline. Each segment is a stamp: the center is the segment midpoint, and the influence radius covers half the segment plus the widened half-width. Chunks query that index and only evaluate nearby segments. Overlapping segments take the deeper cut, so a joint does not add and two canyons do not drill through each other.

Count 0 leaves the previous height field unchanged. Starts prefer land above sea level that is arid, elevated, or on a rift. Erosional paths follow the perpendicular of a domain-warped ridged field and add a meander. Rift valleys and trench-like slots are separate paths along divergent boundaries: continental rifts (`BoundaryKind.rift`) get a wide flat floor and two benches, oceanic ridges (`BoundaryKind.ridge`) get a narrower steeper trench. Both stay on the boundary instead of the noise field. A path stops at the length cap or when the next step would leave the land.

Depth and width taper to nothing at the ends and are greatest in the middle. The cross-section is a floor, then terraces whose treads are flat and whose risers meet the next tread smoothly, then a rim with zero depth. Wall steepness holds the depth out toward the rim. The floor is flat or tilted, and the tilt never cuts deeper than the centerline. The cut is applied to the height so far and clamped to sea level, which is the minimum floor. Ocean is not carved.

Walls and the floor set the biome to bare rock and the material to `stratified` (index 5). The terrain shader bands that material by elevation in 64 m beds and does not replace the bands with the slope-rock gray. Coarse grids widen a scar that is still at least about half a cell and shallow it, so an orbit view keeps the line. Narrower than that, the scar fades out. `Planet.sample` stays full detail. The Canyons debug channel reads `featureMask` as the cut divided by that segment's depth: dim is the rim, bright is the floor. It shares the mask with craters and volcanoes, so those views mix where more than one density is above zero.

The Canyonlands preset dries the climate, lowers sea level a little, and turns the canyon sliders up.

### Dunes, salt, and islands

`duneLayer` is order 500. The `FeatureLayer` interface is unchanged. Amount 0 generates no stamp. Otherwise one sphere-wide stamp gates a field: oriented ridged noise in the local prevailing wind, with the 30° and 60° cell walls blended so a ridge does not tear. Steady wind builds linear ridges, moderate wind builds crescent-like breaks, and the horse latitudes plus a low-frequency gust build star dunes. Coverage is desert, fading through moisture into vegetation and through slope into rock. Crests are about `48 m * amount`. Coarse grids fade a wavelength that covers fewer than about six cells. The sand material is index 6. The Dunes debug channel reads the low half of `featureMask`.

`saltLayer` is order 600. Frequency 0 generates no stamps. A stamp is a climate-grid pit: land, low slope, arid (desert, or a dry savanna), and lower than its four neighbors. The deepest fraction of those pits, scaled by frequency, becomes a pan. The floor is that cell's height and stays above sea level. The interior is flat; the rim falls to the surrounding ground with a zero derivative. The salt material is index 7. The terrain shader draws a crack network on that material and lets the cracks fade once a cell is smaller than a pixel, so an orbit view stays a bright patch. The Salt flats channel reads the high half of `featureMask`.

`islandLayer` is order 400. The `FeatureLayer` interface is unchanged. Shelf width 0 and density 0 generate no stamps. Shelves are disks on the oceanic side of a continental margin, read from the plate model, and they do not fill a subduction trench. The disk raises the floor toward a depth of about 45–145 m and does not cross sea level. Island arcs are clusters in the same 0.04–0.28 rad subduction lobe the volcano layer uses (`VOLCANO_ARC_START` / `VOLCANO_ARC_END`). Hotspot islets are a cluster inside the shared hotspot kernel. They do not walk plate velocity, so they do not rebuild the volcanic chain. Overlapping lifts take the larger one. Land that is already above sea level is left alone, which keeps a volcano cone. The Dune seas preset turns these sliders up. Archipelago keeps a shelf and a density so that preset still matches its name.

## Hydrology

Rivers, lakes, and glaciers are a 64-cell cubemap (`HYDRO_RESOLUTION`), not a per-chunk simulation and not extra channels on the 512 plate bake. Priority-flood on that coarser grid stays well under a second once plates and climate are cached. Flow uses the plate shelf, which is smooth enough to gather a catchment. Climate rainfall is bilinear-sampled onto the hydrology cells.

Flow is D8. A step that leaves a face is rebuilt from the extrapolated cube point, so the neighbor is the cell on the next face, including the corner where three faces meet. Depression filling raises pits so every land cell drains. A depression is drawn as a lake only when its area is at least `lakeSizeThreshold`, the floor is at least 40 m below the spill, that floor is flatter than about six degrees, and the land a few cells outside the rim is not mostly below the floor. A steep hollow is a mountainside. A bowl with the mountain falling away around it is a summit or a ledge. Neither holds a lake. Inside a kept basin, only cells on the lowest gentle ground of the layered terrain are drawn, so a peak or a slope in the same pit stays dry. If a kept basin is arid it is endorheic and flow stops in the lake. Wetter basins keep the lake and overflow toward the sea. Smaller pits are not drawn, but a river may still enter them.

Accumulation is rainfall times rainfall scale times cell area. Cells above the density threshold, and the coastal fan at a mouth, are the river network. Width and depth grow downstream. The valley is subtracted from the tectonic height before detail noise. Between bake cells the channel is the segment from a cell to its downstream neighbor, offset by seeded meander and a shorter octave, so the ribbon is not the cubemap grid. Where the glacier mask is high the cross-section is wider and flatter.

The ocean mesh is unchanged and owns sea level. Rivers and lakes are a second mesh on the same water shader. The bake stores the tectonic thalweg and the lake spill. Detail noise and feature stamps are applied after that bake. A river is a skin of at most 4 m on the rendered bed. A lake is the same kind of shallow layer, and only on the accepted floor, so it does not follow a mountainside up to the spill. A mouth below sea level is left to the ocean. A water quad is emitted only when all four corners are under that surface. A river or a lake is a shallow layer on the ground, so the depth stays in a thin band while the level follows the bed. A quad that jumps in both depth and level is dropped, so a coarse cell cannot bridge a lake and a channel. The lit terrain shader also tints `riverMask` and draws material `ice` (index 8) where the glacier mask is high. Ice is temperature, altitude, and moisture. The airless moon and lava presets turn the hydrology sliders off.

## Weather

`sampleWeather(params, direction, timeSeconds)` returns a `WeatherState`, or `null` when `atmosphereDensity` is 0. The state is precipitation type and intensity, separate rain and snow amounts, cloud cover, fog, wind speed and direction, dust, heat haze, storm, lightning, and aurora. It is a pure function of `(params, seed, direction, time)`. `weatherFrozen` at or above 0.5 samples time 0.

Temperature gates the type. At or below 0°C the rain amount is 0. At or above 2°C the snow amount is 0, which includes every tropical bin (20°C and warmer). Between those edges the two crossfade. Moisture and the climate rainfall, which already carries the orographic shadow, set the intensity. Hot dry land gets dust and haze instead of rain. Cold storms add blizzard snow. Coasts, on a band wide enough for the climate grid, get fog. Deserts, ice, and the open ocean do not get the weather their climate cannot support.

Storm cells are low-frequency noise advected by the prevailing wind at `STORM_DRIFT_PER_SECOND`. The cloud shell samples a cached equirectangular field of mean cover, moisture, and rainfall (`weatherCloudField`) and drifts its own storm noise with the same wind belts, so wet latitudes stay cloudy and dry horse latitudes stay clear. Aurora sits near a seeded magnetic pole when the atmosphere and `magneticField` are both above zero. The renderer fades it on the day side.

The explorer samples weather once per frame at the camera and passes it to the renderer. Rain, snow, and dust are camera-space particles. Fog is exponential and fades with altitude. The terrain shader darkens for rain and tints for snow. Lightning is a short deterministic flash. None of this runs for an airless body.

## Exploration

`queryGround(planet, direction)` is the collision sample. It is `surfaceFrame` at full detail, so the height matches `Planet.sample`, and the water surface is sea level when the terrain is below it and `sample.waterLevel` for a lake or river. That is the same absolute height the water meshes draw. `queryGroundHeight(planet, direction, gridStepMeters)` is the height a chunk vertex stores when the chunk was built at that step, including feature fade. Walking calls `queryGround` directly, so a chunk that has not uploaded yet cannot open a hole.

The body is a float64 planet-centered eye position. Gravity is radial. Mouse look yaws around local up and pitches around local right. Walk, sprint, and jump stay on the tangent plane. A slope steeper than `MAX_WALK_SLOPE` rejects uphill input and slides. Water deeper than `WADE_DEPTH` (1.15 m) is a swim: speed drops and the eye is pinned to the water surface plus `SWIM_EYE`. Shallower water is a wade on the bed at a reduced speed. The eye is never integrated below the terrain or below the water surface.

Orbit is the drag-and-scroll camera. Its closest approach is the terrain or the water, whichever is higher, plus clearance. Fly uses the same ground query. `flySpeed` grows with altitude and is capped, and the camera stops `FLY_CLEARANCE` meters above the blocking surface. G lands from orbit or fly when the eye is within `LAND_ALTITUDE` (120 m). F enters fly from orbit, returns to orbit from fly, and takes off from a walk.

The three.js camera stays at the scene origin. Chunk meshes use `floatingOriginOffset`, the float64 subtraction of the camera from the chunk origin. Grain and salt cracks add `wrapCamera` of that same camera: the 90 m grain and the 13 m salt grid would otherwise step by the float32 ulp of a planet-scale position. Daylight still uses the full camera, because only the direction matters there.

The HUD shows mode (`orbit`, `fly`, `walk`, `wade`, `swim`), altitude above the blocking surface, speed, the biome id, local solar time, and the weather under the camera. Time stays outside the engine. There is no name or label system.

## Surface scatter

Instances are a pure function of the chunk and the scatter parameters. `scatterFromChunk` hashes `(seed, face, cellU, cellV, kind)` on a fixed lattice of the cube face, so a parent chunk and the child that contains a plant carry the same yaw, scale, and kind. The same cell samples a clump field at its world position — the spherified cube point times the planet radius — so the wavelength is meters and a split does not reshuffle the grove. Trees and shrubs stay where that field is high, in patches about 70 m across, and drop out of the openings, so one biome still has a clump beside open grass. Grass is denser in the openings and thins out in the grove centers. Rocks follow a shorter field: clusters on the order of tens of meters, sparse on flats, and still thicker on slopes. It does not read the camera. A chunk whose grid step is coarser than 13 m returns an empty list. On the default planet that is LOD 7 and coarser, which splits outside the scatter draw distance. The terrain shader then darkens forest, grassland, wetland, savanna, and tundra, both on those coarse meshes and on any ground past the draw radius, so the canopy is a color until the instances are on screen. The worker fills the buffers while it builds the chunk and transfers them with the mesh. The renderer keeps those buffers and submits instances only inside `scatterRadius` (scaled by the quality preset). Three LODs overlap. Near the camera the instance is the authored mesh. Through the middle distance it is a crossed card. At the far distance it is one camera-facing billboard. Tree cards fade out by about a kilometer, and grass cards stop a few hundred meters out. Past that, the ground color carries the canopy. Instances are not scaled up from zero when a chunk arrives. A finer LOD does not add a new set.

Each candidate is rejected when any corner is under sea level, in a lake, on a glacier, or under inland water, and when the slope is past that kind's limit. Rivers suppress trees and rocks and leave grass on the bank. Biome, moisture, and altitude pick the mix: temperate forest is broadleaf, boreal is conifer, savanna is palm, desert is cactus, tundra is a low plant, grassland is grass. Four CC0 models per family (Quaternius Ultimate Nature). Rock meshes are scaled wider than they are tall, so a pillar in the source file is placed as a boulder or a slab. Their albedo is the glTF material color, written into vertices. The instance color is only a brightness for plants, and the ground tint for rocks, so it does not multiply the model down to black. The mid and far LODs share one baked albedo of that mesh; the GPU mip chain is the texture LOD. Wind bends the crown in the shader from `windSway` and a render clock, not from `timeSeconds`.

Close to the camera the terrain shader adds a triplanar detail height. Frequency follows the biome and the material (sand, salt, ice, rock, grass). It fades out by about 155 m so an orbit view does not alias. `surfaceDetail` is that fade's strength.

A safety cap (14,000 instances, with per-kind limits above a density-2 tile) stops a runaway chunk. Density itself is the world-cell hash, not that cap. Quality keeps a rank prefix of the list. Scatter radius, detail strength, and wind sway are omitted from the terrain cache key. Vegetation density and rock density stay in it, because they change the transferred buffers.

## Not a contract yet

Feature layers through dunes, salt, and islands, and `sampleWeather`, are specified above. Do not add the next phase's contracts, and do not change an existing one, without a note in `docs/PROGRESS.md`.

`ChunkMeshSource.buildChunk` may return a payload or a promise of one. Workers are constructed as `new Worker(new URL("./chunk.worker.ts", import.meta.url), { type: "module" })` so Vite bundles them. Do not use `SharedArrayBuffer` unless a later phase needs it. If it is added, COOP/COEP headers go in `vercel.json` at that point.

Collision samples `queryGround`. Rivers and lakes come from the global bake; the walker reads `waterLevel` and sea level, and does not invent a second water surface.

## Deployment

Static SPA. No backend and no server functions.

`pnpm build` typechecks every package and writes the explorer to `apps/explorer/dist`. Vercel project settings:

- Root directory: `apps/explorer`
- Include source files outside the root directory: on (so `packages/*` are visible)
- Install from the repo root with pnpm
- Framework: Vite, output directory `dist`

There is no `vercel.json`. The app has no client router, so query-string settings need no rewrites, and nothing sets COOP/COEP.

Pushing `main` deploys to production. Do not push `main` directly. CI runs `pnpm check` on pull requests (`.github/workflows/ci.yml`).

## Commands

- `pnpm install`
- `pnpm dev` — explorer
- `pnpm test` — vitest in engine, renderer, and explorer
- `pnpm typecheck` — `tsc --noEmit` in each package
- `pnpm lint` — eslint and prettier
- `pnpm check` — typecheck, then lint, then test
- `pnpm build` — typecheck packages and emit `apps/explorer/dist`
- `pnpm perf` — build the explorer, then fly from orbit to the ground in headless Chromium and print average frame time, worst frame time, and the longest main-thread task

TypeScript is strict in `tsconfig.base.json`. Vitest is configured in each package.
