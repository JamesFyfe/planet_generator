import { climateCellCount } from "../climate/grid";
import { HYDRO_NEIGHBOR_SLOTS, hydroNeighbors } from "./neighbors";

/** Pits shallower than this stay part of the hillslope. Deeper ones can route flow. */
const DEPRESSION_M = 0.2;

/**
 * A closed dent shallower than this is the flood epsilon or a noise nick,
 * not a body of standing water.
 */
const MIN_LAKE_DEPTH_M = 40;

/**
 * Rise/run of the bed. About six degrees. A hollow steeper than this is a
 * mountainside, and the water would run off instead of ponding.
 */
const MAX_BED_SLOPE = 0.11;

/**
 * How far above the lowest visible ground a cell can sit and still be the
 * floor. Slopes and summits inside the same shelf pit are higher than this.
 */
const VISIBLE_FLOOR_M = 120;

/**
 * Outer shell, in cells, past the flooded basin. The cells against a crater
 * rim are still the summit; the mountain falls away a few cells further out.
 * A valley's surroundings stay above the floor at this distance.
 */
const PERCH_RING = 6;
const PERCH_SHELL = 5;

/**
 * Share of the surrounding land that sits well below the floor. One outlet
 * gorge stays under this. A peak or a bench on a mountainside does not.
 */
const MAX_PERCHED_FRACTION = 0.4;

/**
 * Added each flood step so a flat spill still has a unique downhill.
 * Small enough that a lake surface stays visually level.
 */
const FILL_EPSILON_M = 0.02;

/** Mean rainfall below this, after the rainfall scale, keeps a closed lake. */
const ARID_RAIN = 0.055;

export interface HydroInput {
  resolution: number;
  /** Absolute elevation, meters, one value per cubemap cell. Flow uses this. */
  height: Float32Array;
  /**
   * Elevation the mesh actually draws, before river carve and feature stamps.
   * Lakes are accepted on this so a pit in the shelf is not water on a peak.
   * Omit it to test lakes on `height`.
   */
  surface?: Float32Array;
  /** Climate rainfall in the bake's 0–1 units. */
  rainfall: Float32Array;
  /** Surface temperature, °C. Used for the ice mask. */
  temperature: Float32Array;
  /** 0 dry, 1 saturated. */
  moisture: Float32Array;
  seaLevel: number;
  radius: number;
  /** 0 removes rivers. 1 extracts every creek the accumulation can support. */
  riverDensity: number;
  rainfallScale: number;
  /** Minimum lake area, square meters. Smaller pits still route flow. */
  lakeSizeThreshold: number;
  /** Valley depth of a large river, meters. */
  carvingStrength: number;
  /** 0 disables ice. Above 1 lowers the snow line. */
  glacierExtent: number;
}

export interface HydroGrid {
  readonly resolution: number;
  readonly count: number;
  readonly neighbors: Int32Array;
  readonly ocean: Uint8Array;
  /** Downstream cell, or -1 at the ocean and at an endorheic sink. */
  readonly flow: Int32Array;
  readonly filled: Float32Array;
  readonly accumulation: Float32Array;
  readonly river: Uint8Array;
  /** -1 outside a depression. Every depression cell has an id, rendered or not. */
  readonly lake: Int32Array;
  /** Flat water surface, absolute meters. 0 when the lake is not drawn. */
  readonly lakeLevel: Float32Array;
  readonly renderLake: Uint8Array;
  readonly terminal: Uint8Array;
  /** Channel width, meters. 0 off the network. */
  readonly width: Float32Array;
  /** Thalweg depth, meters. */
  readonly depth: Float32Array;
  readonly delta: Uint8Array;
  readonly glacier: Float32Array;
  readonly cellSize: number;
  readonly threshold: number;
}

/**
 * Catchment, in cell-areas of unit rain, required before a cell is a river.
 * Density 0 is no rivers. Density 1 is a short catchment.
 */
export function riverThreshold(density: number, cellArea: number): number {
  if (!(density > 0) || !(cellArea > 0)) return Number.POSITIVE_INFINITY;
  const clamped = Math.min(density, 1);
  return (cellArea * 4) / (clamped * clamped);
}

export function cellAreaMeters(radius: number, resolution: number): number {
  const step = (Math.max(radius, 1) * Math.PI) / 2 / resolution;
  return step * step;
}

/**
 * Flow, lakes, accumulation, and river channels on one cubemap.
 * The graph is the D8 neighbor table, so a river can step onto the next face
 * without a special case in the flood.
 */
export function simulateHydrology(input: HydroInput): HydroGrid {
  const { resolution } = input;
  const count = climateCellCount(resolution);
  if (input.height.length < count) throw new Error("hydrology height is short");
  if (input.surface && input.surface.length < count) throw new Error("hydrology surface is short");
  const neighbors = hydroNeighbors(resolution);
  const cellSize = (Math.max(input.radius, 1) * Math.PI) / 2 / resolution;
  const area = cellSize * cellSize;
  const ocean = new Uint8Array(count);
  for (let index = 0; index < count; index++) {
    ocean[index] = (input.height[index] ?? 0) < input.seaLevel ? 1 : 0;
  }

  const filled = new Float32Array(count);
  const parent = new Int32Array(count);
  parent.fill(-1);
  priorityFlood(input.height, ocean, neighbors, filled, parent);

  const flow = new Int32Array(count);
  flow.fill(-1);
  assignFlow(input.height, ocean, neighbors, filled, parent, flow);
  breakCycles(flow, parent);

  const lake = new Int32Array(count);
  lake.fill(-1);
  const lakeLevel = new Float32Array(count);
  const renderLake = new Uint8Array(count);
  const terminal = new Uint8Array(count);
  const pit = new Uint8Array(count);
  for (let index = 0; index < count; index++) {
    if (ocean[index]) continue;
    if ((filled[index] ?? 0) > (input.height[index] ?? 0) + DEPRESSION_M) pit[index] = 1;
  }
  labelLakes(input, pit, neighbors, filled, area, lake, lakeLevel, renderLake, terminal, flow);

  const scale = Math.max(input.rainfallScale, 0);
  const accumulation = new Float32Array(count);
  for (let index = 0; index < count; index++) {
    accumulation[index] = Math.max(0, input.rainfall[index] ?? 0) * scale * area;
  }
  accumulate(flow, accumulation);

  const threshold = riverThreshold(input.riverDensity, area);
  const river = new Uint8Array(count);
  for (let index = 0; index < count; index++) {
    if (ocean[index] || (lake[index] ?? -1) >= 0) continue;
    if ((flow[index] ?? -1) < 0) continue;
    if ((accumulation[index] ?? 0) >= threshold) river[index] = 1;
  }

  const width = new Float32Array(count);
  const depth = new Float32Array(count);
  const delta = new Uint8Array(count);
  writeChannels(
    input,
    ocean,
    lake,
    renderLake,
    river,
    flow,
    accumulation,
    threshold,
    cellSize,
    neighbors,
    width,
    depth,
    delta,
  );

  const glacier = new Float32Array(count);
  writeGlaciers(input, ocean, glacier);

  return {
    resolution,
    count,
    neighbors,
    ocean,
    flow,
    filled,
    accumulation,
    river,
    lake,
    lakeLevel,
    renderLake,
    terminal,
    width,
    depth,
    delta,
    glacier,
    cellSize,
    threshold,
  };
}

function priorityFlood(
  height: Float32Array,
  ocean: Uint8Array,
  neighbors: Int32Array,
  filled: Float32Array,
  parent: Int32Array,
): void {
  const count = ocean.length;
  filled.fill(Number.POSITIVE_INFINITY);
  const heap: number[] = [];
  const heapPriority: number[] = [];
  const push = (index: number, priority: number) => {
    let cursor = heap.length;
    heap.push(index);
    heapPriority.push(priority);
    while (cursor > 0) {
      const up = (cursor - 1) >> 1;
      if ((heapPriority[up] ?? 0) <= priority) break;
      heap[cursor] = heap[up] ?? 0;
      heapPriority[cursor] = heapPriority[up] ?? 0;
      cursor = up;
    }
    heap[cursor] = index;
    heapPriority[cursor] = priority;
  };
  const pop = (): number => {
    const top = heap[0] ?? -1;
    const last = heap.pop();
    const lastPriority = heapPriority.pop();
    if (last === undefined || lastPriority === undefined || heap.length === 0) return top;
    heap[0] = last;
    heapPriority[0] = lastPriority;
    let cursor = 0;
    while (true) {
      const left = cursor * 2 + 1;
      const right = left + 1;
      let smallest = cursor;
      if (left < heap.length && (heapPriority[left] ?? 0) < (heapPriority[smallest] ?? 0)) {
        smallest = left;
      }
      if (right < heap.length && (heapPriority[right] ?? 0) < (heapPriority[smallest] ?? 0)) {
        smallest = right;
      }
      if (smallest === cursor) break;
      const swapIndex = heap[smallest] ?? 0;
      const swapPriority = heapPriority[smallest] ?? 0;
      heap[smallest] = heap[cursor] ?? 0;
      heapPriority[smallest] = heapPriority[cursor] ?? 0;
      heap[cursor] = swapIndex;
      heapPriority[cursor] = swapPriority;
      cursor = smallest;
    }
    return top;
  };

  let seeds = 0;
  for (let index = 0; index < count; index++) {
    if (!ocean[index]) continue;
    const elevation = height[index] ?? 0;
    filled[index] = elevation;
    push(index, elevation);
    seeds += 1;
  }
  if (seeds === 0) {
    let lowest = 0;
    for (let index = 1; index < count; index++) {
      if ((height[index] ?? 0) < (height[lowest] ?? 0)) lowest = index;
    }
    const elevation = height[lowest] ?? 0;
    filled[lowest] = elevation;
    ocean[lowest] = 1;
    push(lowest, elevation);
  }

  const closed = new Uint8Array(count);
  while (heap.length > 0) {
    const index = pop();
    if (index < 0 || closed[index]) continue;
    closed[index] = 1;
    const level = filled[index] ?? 0;
    const base = index * HYDRO_NEIGHBOR_SLOTS;
    for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
      const next = neighbors[base + slot] ?? -1;
      if (next < 0 || closed[next]) continue;
      const proposed = Math.max(height[next] ?? 0, level + FILL_EPSILON_M);
      if (proposed < (filled[next] ?? Number.POSITIVE_INFINITY)) {
        filled[next] = proposed;
        parent[next] = index;
        push(next, proposed);
      }
    }
  }
}

function assignFlow(
  height: Float32Array,
  ocean: Uint8Array,
  neighbors: Int32Array,
  filled: Float32Array,
  parent: Int32Array,
  flow: Int32Array,
): void {
  const count = ocean.length;
  for (let index = 0; index < count; index++) {
    if (ocean[index]) continue;
    let best = -1;
    let bestFilled = filled[index] ?? 0;
    let bestHeight = height[index] ?? 0;
    const base = index * HYDRO_NEIGHBOR_SLOTS;
    for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
      const next = neighbors[base + slot] ?? -1;
      if (next < 0) continue;
      const nextFilled = filled[next] ?? 0;
      const nextHeight = height[next] ?? 0;
      const lowerFilled = nextFilled < bestFilled - 1e-4;
      const tiedFilled =
        Math.abs(nextFilled - bestFilled) <= 1e-4 && nextHeight < bestHeight - 1e-4;
      if (!lowerFilled && !tiedFilled) continue;
      best = next;
      bestFilled = nextFilled;
      bestHeight = nextHeight;
    }
    if (best >= 0) flow[index] = best;
    else if ((parent[index] ?? -1) >= 0) flow[index] = parent[index] ?? -1;
  }
}

/** The flood parent is a tree into the ocean. A steepest-descent cycle is replaced with it. */
function breakCycles(flow: Int32Array, parent: Int32Array): void {
  const count = flow.length;
  const state = new Uint8Array(count);
  const trail: number[] = [];
  for (let start = 0; start < count; start++) {
    if (state[start] !== 0) continue;
    trail.length = 0;
    let index = start;
    while (index >= 0 && state[index] === 0) {
      state[index] = 1;
      trail.push(index);
      index = flow[index] ?? -1;
    }
    if (index >= 0 && state[index] === 1) {
      const at = trail.indexOf(index);
      for (let cursor = Math.max(0, at); cursor < trail.length; cursor++) {
        const cell = trail[cursor] ?? -1;
        const fallback = parent[cell] ?? -1;
        flow[cell] = fallback >= 0 && fallback !== cell ? fallback : -1;
      }
    }
    for (const cell of trail) state[cell] = 2;
  }
}

function labelLakes(
  input: HydroInput,
  pit: Uint8Array,
  neighbors: Int32Array,
  filled: Float32Array,
  area: number,
  lake: Int32Array,
  lakeLevel: Float32Array,
  renderLake: Uint8Array,
  terminal: Uint8Array,
  flow: Int32Array,
): void {
  const count = pit.length;
  const seen = new Uint8Array(count);
  const member = new Uint8Array(count);
  const dist = new Int16Array(count);
  dist.fill(-1);
  const queue: number[] = [];
  const component: number[] = [];
  let lakeId = 0;
  const scale = Math.max(input.rainfallScale, 0);
  for (let start = 0; start < count; start++) {
    if (!pit[start] || seen[start]) continue;
    queue.length = 0;
    component.length = 0;
    queue.push(start);
    seen[start] = 1;
    let head = 0;
    let rain = 0;
    let deepest = start;
    let spill = filled[start] ?? 0;
    while (head < queue.length) {
      const index = queue[head] ?? 0;
      head += 1;
      component.push(index);
      rain += input.rainfall[index] ?? 0;
      if ((input.height[index] ?? 0) < (input.height[deepest] ?? 0)) deepest = index;
      const level = filled[index] ?? spill;
      if (level < spill) spill = level;
      const base = index * HYDRO_NEIGHBOR_SLOTS;
      for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
        const next = neighbors[base + slot] ?? -1;
        if (next < 0 || seen[next] || !pit[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    const id = lakeId;
    lakeId += 1;
    for (const index of component) member[index] = 1;
    const outlet = basinOutlet(component, member, neighbors, input.height, spill);
    const cellSize = Math.sqrt(area);
    const holds = basinHoldsWater(
      input,
      component,
      member,
      neighbors,
      input.height,
      outlet.floor,
      outlet.depth,
      cellSize,
      dist,
    );
    const keep = holds && component.length * area >= Math.max(input.lakeSizeThreshold, 0);
    const meanRain = rain / component.length;
    const closed = keep && meanRain * scale < ARID_RAIN;
    const visibleFloor = lowest(component, input.surface ?? input.height);
    for (const index of component) {
      lake[index] = id;
      if (
        keep &&
        (input.height[index] ?? 0) < outlet.spill - 0.2 &&
        onVisibleFloor(input, index, neighbors, visibleFloor, cellSize)
      ) {
        renderLake[index] = 1;
        lakeLevel[index] = outlet.spill;
      }
      if (closed) terminal[index] = 1;
    }
    if (closed) directToSink(component, deepest, neighbors, member, flow);
    for (const index of component) member[index] = 0;
  }
}

/**
 * Water sits at the lowest cell on the rim. That is the outlet. The flood
 * spill is only a fallback when the pit has no neighbor, which a cubemap
 * pit does not.
 */
function basinOutlet(
  component: readonly number[],
  member: Uint8Array,
  neighbors: Int32Array,
  elevation: Float32Array,
  filledSpill: number,
): { floor: number; spill: number; depth: number } {
  let floor = Number.POSITIVE_INFINITY;
  let spill = Number.POSITIVE_INFINITY;
  for (const index of component) {
    const here = elevation[index] ?? 0;
    if (here < floor) floor = here;
    const base = index * HYDRO_NEIGHBOR_SLOTS;
    for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
      const next = neighbors[base + slot] ?? -1;
      if (next < 0 || member[next]) continue;
      const rim = elevation[next] ?? 0;
      if (rim < spill) spill = rim;
    }
  }
  if (!Number.isFinite(floor)) floor = 0;
  if (!Number.isFinite(spill)) spill = filledSpill;
  return { floor, spill, depth: spill - floor };
}

/**
 * A lake needs a flat bed in a hole. Steep beds are slope hollows. A ring of
 * land below the floor means the hole sits on a peak or a ledge, and the
 * water would have spilled down the mountain.
 */
function basinHoldsWater(
  input: HydroInput,
  component: readonly number[],
  member: Uint8Array,
  neighbors: Int32Array,
  elevation: Float32Array,
  floor: number,
  depth: number,
  cellSize: number,
  dist: Int16Array,
): boolean {
  if (!(depth >= MIN_LAKE_DEPTH_M) || !(cellSize > 0)) return false;
  const bedLimit = floor + Math.max(12, depth * 0.35);
  const bed: number[] = [];
  for (const index of component) {
    if ((elevation[index] ?? 0) <= bedLimit) bed.push(index);
  }
  if (bed.length < 3) return false;
  const slopes: number[] = [];
  for (const index of bed) {
    const here = elevation[index] ?? 0;
    const base = index * HYDRO_NEIGHBOR_SLOTS;
    for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
      const next = neighbors[base + slot] ?? -1;
      if (next < index || !member[next]) continue;
      if ((elevation[next] ?? 0) > bedLimit) continue;
      const step = slot < 4 ? cellSize : cellSize * Math.SQRT2;
      slopes.push(Math.abs(here - (elevation[next] ?? 0)) / step);
    }
  }
  if (median(slopes) > MAX_BED_SLOPE) return false;
  return !perched(component, neighbors, elevation, input.seaLevel, floor, depth, dist);
}

function perched(
  component: readonly number[],
  neighbors: Int32Array,
  elevation: Float32Array,
  seaLevel: number,
  floor: number,
  depth: number,
  dist: Int16Array,
): boolean {
  const queue: number[] = [];
  const touched: number[] = [];
  for (const index of component) {
    dist[index] = 0;
    touched.push(index);
    queue.push(index);
  }
  const drop = Math.max(40, depth * 0.25);
  let outside = 0;
  let below = 0;
  let head = 0;
  while (head < queue.length) {
    const index = queue[head] ?? 0;
    head += 1;
    const here = dist[index] ?? 0;
    if (here >= PERCH_RING) continue;
    const base = index * HYDRO_NEIGHBOR_SLOTS;
    for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
      const next = neighbors[base + slot] ?? -1;
      if (next < 0 || dist[next] >= 0) continue;
      const step = here + 1;
      dist[next] = step;
      touched.push(next);
      queue.push(next);
      if (step < PERCH_SHELL || (elevation[next] ?? 0) < seaLevel) continue;
      outside += 1;
      if ((elevation[next] ?? 0) < floor - drop) below += 1;
    }
  }
  for (const index of touched) dist[index] = -1;
  if (outside < 6) return false;
  return below / outside > MAX_PERCHED_FRACTION;
}

/**
 * The shelf pit can cover a whole valley, including the peaks noise builds
 * inside it. Water stays on the low, gentle ground.
 */
function onVisibleFloor(
  input: HydroInput,
  index: number,
  neighbors: Int32Array,
  floor: number,
  cellSize: number,
): boolean {
  const surface = input.surface;
  if (!surface) return true;
  if ((surface[index] ?? 0) > floor + VISIBLE_FLOOR_M) return false;
  return cellSlope(index, surface, neighbors, cellSize) <= MAX_BED_SLOPE;
}

function lowest(component: readonly number[], elevation: Float32Array): number {
  let floor = Number.POSITIVE_INFINITY;
  for (const index of component) {
    const here = elevation[index] ?? 0;
    if (here < floor) floor = here;
  }
  return Number.isFinite(floor) ? floor : 0;
}

function cellSlope(
  index: number,
  elevation: Float32Array,
  neighbors: Int32Array,
  cellSize: number,
): number {
  const here = elevation[index] ?? 0;
  const slopes: number[] = [];
  const base = index * HYDRO_NEIGHBOR_SLOTS;
  for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
    const next = neighbors[base + slot] ?? -1;
    if (next < 0) continue;
    const step = slot < 4 ? cellSize : cellSize * Math.SQRT2;
    slopes.push(Math.abs(here - (elevation[next] ?? 0)) / step);
  }
  return median(slopes);
}

function median(values: number[]): number {
  if (values.length === 0) return Number.POSITIVE_INFINITY;
  values.sort((a, b) => a - b);
  const mid = values.length >> 1;
  if (values.length % 2 === 1) return values[mid] ?? Number.POSITIVE_INFINITY;
  return ((values[mid - 1] ?? 0) + (values[mid] ?? 0)) / 2;
}

function directToSink(
  component: readonly number[],
  sink: number,
  neighbors: Int32Array,
  member: Uint8Array,
  flow: Int32Array,
): void {
  flow[sink] = -1;
  const seen = new Uint8Array(flow.length);
  const queue: number[] = [sink];
  seen[sink] = 1;
  let head = 0;
  while (head < queue.length) {
    const index = queue[head] ?? 0;
    head += 1;
    const base = index * HYDRO_NEIGHBOR_SLOTS;
    for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
      const next = neighbors[base + slot] ?? -1;
      if (next < 0 || seen[next] || !member[next]) continue;
      seen[next] = 1;
      flow[next] = index;
      queue.push(next);
    }
  }
  for (const index of component) {
    if (!seen[index]) flow[index] = sink;
  }
}

function accumulate(flow: Int32Array, accumulation: Float32Array): void {
  const count = flow.length;
  const indegree = new Int32Array(count);
  for (let index = 0; index < count; index++) {
    const next = flow[index] ?? -1;
    if (next >= 0) indegree[next] = (indegree[next] ?? 0) + 1;
  }
  const queue: number[] = [];
  for (let index = 0; index < count; index++) {
    if ((indegree[index] ?? 0) === 0) queue.push(index);
  }
  let head = 0;
  while (head < queue.length) {
    const index = queue[head] ?? 0;
    head += 1;
    const next = flow[index] ?? -1;
    if (next < 0) continue;
    accumulation[next] = (accumulation[next] ?? 0) + (accumulation[index] ?? 0);
    indegree[next] = (indegree[next] ?? 1) - 1;
    if ((indegree[next] ?? 0) === 0) queue.push(next);
  }
}

function writeChannels(
  input: HydroInput,
  ocean: Uint8Array,
  lake: Int32Array,
  renderLake: Uint8Array,
  river: Uint8Array,
  flow: Int32Array,
  accumulation: Float32Array,
  threshold: number,
  cellSize: number,
  neighbors: Int32Array,
  width: Float32Array,
  depth: Float32Array,
  delta: Uint8Array,
): void {
  const strength = Math.max(input.carvingStrength, 0);
  const count = ocean.length;
  for (let index = 0; index < count; index++) {
    const submerged = (lake[index] ?? -1) >= 0 && !renderLake[index];
    if (!river[index] && !submerged) continue;
    if ((accumulation[index] ?? 0) < threshold && !river[index]) continue;
    const ratio = Math.max((accumulation[index] ?? 0) / Math.max(threshold, 1), 1);
    width[index] = Math.min(cellSize * 0.9, cellSize * 0.055 * Math.sqrt(ratio));
    depth[index] = strength * Math.min(1, Math.log2(1 + ratio) / 4.5);
  }

  for (let index = 0; index < count; index++) {
    if (!river[index]) continue;
    const next = flow[index] ?? -1;
    if (next < 0 || !ocean[next]) continue;
    delta[index] = 1;
    width[index] = Math.min(cellSize * 2.6, (width[index] ?? 0) * 2.4);
    depth[index] = (depth[index] ?? 0) * 0.4;
    const base = index * HYDRO_NEIGHBOR_SLOTS;
    for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
      const side = neighbors[base + slot] ?? -1;
      if (side < 0 || ocean[side] || (lake[side] ?? -1) >= 0) continue;
      if (!touchesOcean(side, neighbors, ocean)) continue;
      if (river[side] && (width[side] ?? 0) >= (width[index] ?? 0)) continue;
      river[side] = 1;
      delta[side] = 1;
      const fan = Math.min(cellSize * 2.6, (width[index] ?? 0) * 0.9);
      if (fan > (width[side] ?? 0)) {
        width[side] = fan;
        depth[side] = Math.max(depth[side] ?? 0, (depth[index] ?? 0) * 0.7);
      }
      const sideFlow = flow[side] ?? -1;
      if (sideFlow < 0 || !ocean[sideFlow]) {
        const mouth = oceanNeighbor(side, neighbors, ocean);
        if (mouth >= 0) flow[side] = mouth;
      }
    }
  }
}

function touchesOcean(index: number, neighbors: Int32Array, ocean: Uint8Array): boolean {
  const base = index * HYDRO_NEIGHBOR_SLOTS;
  for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
    const next = neighbors[base + slot] ?? -1;
    if (next >= 0 && ocean[next]) return true;
  }
  return false;
}

function oceanNeighbor(index: number, neighbors: Int32Array, ocean: Uint8Array): number {
  const base = index * HYDRO_NEIGHBOR_SLOTS;
  for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
    const next = neighbors[base + slot] ?? -1;
    if (next >= 0 && ocean[next]) return next;
  }
  return -1;
}

function writeGlaciers(input: HydroInput, ocean: Uint8Array, glacier: Float32Array): void {
  if (!(input.glacierExtent > 0)) return;
  const shift = (input.glacierExtent - 1) * 14;
  const count = ocean.length;
  for (let index = 0; index < count; index++) {
    if (ocean[index]) continue;
    glacier[index] = glacierFraction(
      input.temperature[index] ?? 0,
      input.moisture[index] ?? 0,
      shift,
    );
  }
}

/** Shared by the bake and by samples taken between cells. */
export function glacierFraction(temperature: number, moisture: number, shift: number): number {
  // Freezing, not merely cool. A plateau a few degrees above zero stays
  // vegetated; the ice sheet starts once the year is actually cold.
  const cold = smoothstep(-2 + shift, -18 + shift, temperature);
  const moist = 0.45 + 0.55 * smoothstep(0.02, 0.4, moisture);
  return clamp01(cold * moist);
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const span = edge1 - edge0;
  if (span === 0) return value >= edge1 ? 1 : 0;
  const t = clamp01((value - edge0) / span);
  return t * t * (3 - 2 * t);
}

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}
