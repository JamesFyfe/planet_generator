import { climateCellCount } from "../climate/grid";
import { HYDRO_NEIGHBOR_SLOTS, hydroNeighbors } from "./neighbors";

/** Pits shallower than this stay part of the hillslope. Deeper ones become lakes. */
const DEPRESSION_M = 0.2;

/**
 * Added each flood step so a flat spill still has a unique downhill.
 * Small enough that a lake surface stays visually level.
 */
const FILL_EPSILON_M = 0.02;

/** Mean rainfall below this, after the rainfall scale, keeps a closed lake. */
const ARID_RAIN = 0.055;

export interface HydroInput {
  resolution: number;
  /** Absolute elevation, meters, one value per cubemap cell. */
  height: Float32Array;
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
    const keep = component.length * area >= Math.max(input.lakeSizeThreshold, 0);
    const meanRain = rain / component.length;
    const closed = keep && meanRain * scale < ARID_RAIN;
    for (const index of component) {
      lake[index] = id;
      member[index] = 1;
      if (keep) {
        renderLake[index] = 1;
        lakeLevel[index] = spill;
      }
      if (closed) terminal[index] = 1;
    }
    if (closed) directToSink(component, deepest, neighbors, member, flow);
    for (const index of component) member[index] = 0;
  }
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
  const cold = smoothstep(5 + shift, -12 + shift, temperature);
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
