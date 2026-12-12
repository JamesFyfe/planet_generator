# Vegetation models

Quaternius, Ultimate Nature Pack.
Source page: https://quaternius.com/packs/ultimatenature.html
License: CC0 1.0 Universal (https://creativecommons.org/publicdomain/zero/1.0/).

The files in this folder are the original glTF binaries from the public mirror
https://github.com/trebeljahr/quaternius-showcase (`public/glb/nature_pack`).
Geometry and materials are unchanged. Rock meshes are scaled non-uniformly at
load time so the placed footprint is wider than the height.

| File                 | Used as                     |
| -------------------- | --------------------------- |
| `CommonTree_1.glb`   | Temperate and tropical tree |
| `Willow_1.glb`       | Second broadleaf tree       |
| `CommonTree_3.glb`   | Third broadleaf tree        |
| `BirchTree_2.glb`    | Fourth broadleaf tree       |
| `PineTree_1.glb`     | Boreal and alpine tree      |
| `PineTree_2.glb`     | Second conifer              |
| `PineTree_4.glb`     | Third conifer               |
| `PineTree_5.glb`     | Fourth conifer              |
| `PalmTree_1.glb`     | Savanna tree                |
| `PalmTree_2.glb`     | Second palm                 |
| `PalmTree_3.glb`     | Third palm                  |
| `PalmTree_4.glb`     | Fourth palm                 |
| `Cactus_1.glb`       | Desert scrub                |
| `Cactus_2.glb`       | Second cactus               |
| `Cactus_3.glb`       | Third cactus                |
| `CactusFlower_1.glb` | Low flowering cactus        |
| `Bush_1.glb`         | Shrub                       |
| `BushBerries_1.glb`  | Second shrub                |
| `Bush_2.glb`         | Third shrub                 |
| `BushBerries_2.glb`  | Fourth shrub                |
| `Plant_1.glb`        | Tundra cushion              |
| `Plant_5.glb`        | Second tundra plant         |
| `Plant_3.glb`        | Third tundra plant          |
| `Plant_4.glb`        | Fourth tundra plant         |
| `Grass.glb`          | Grass clump                 |
| `Grass_2.glb`        | Second grass clump          |
| `Grass_Short.glb`    | Short grass                 |
| `Flowers.glb`        | Meadow flowers              |
| `Rock_6.glb`         | Wide boulder                |
| `Rock_Moss_6.glb`    | Larger mossy boulder        |
| `Rock_4.glb`         | Low rock slab               |
| `Rock_Moss_3.glb`    | Low mossy boulder           |

Mid and far LODs are not extra downloads. The renderer bakes each model's albedo
into a texture: a crossed card at middle distance, and a camera-facing billboard
at the far distance. The GPU mip chain is that texture's distance LOD.
