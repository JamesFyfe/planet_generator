# Vegetation models

Quaternius, Ultimate Nature Pack.
Source page: https://quaternius.com/packs/ultimatenature.html
License: CC0 1.0 Universal (https://creativecommons.org/publicdomain/zero/1.0/).

The files in this folder are the original glTF binaries from the public mirror
https://github.com/trebeljahr/quaternius-showcase (`public/glb/nature_pack`).
Geometry and materials are unchanged.

| File                | Used as                     |
| ------------------- | --------------------------- |
| `CommonTree_1.glb`  | Temperate and tropical tree |
| `Willow_1.glb`      | Second broadleaf tree       |
| `PineTree_1.glb`    | Boreal and alpine tree      |
| `PineTree_2.glb`    | Second conifer              |
| `PalmTree_1.glb`    | Savanna tree                |
| `PalmTree_2.glb`    | Second palm                 |
| `Cactus_1.glb`      | Desert scrub                |
| `Cactus_2.glb`      | Second cactus               |
| `Bush_1.glb`        | Shrub                       |
| `BushBerries_1.glb` | Second shrub                |
| `Plant_1.glb`       | Tundra cushion              |
| `Plant_5.glb`       | Second tundra plant         |
| `Grass.glb`         | Grass clump                 |
| `Grass_2.glb`       | Second grass clump          |
| `Rock_1.glb`        | Rock                        |
| `Rock_Moss_1.glb`   | Mossy rock                  |

Mid and far LODs are not extra downloads. The renderer bakes each model's albedo
into a texture: a crossed card at middle distance, and a camera-facing billboard
at the far distance. The GPU mip chain is that texture's distance LOD.
