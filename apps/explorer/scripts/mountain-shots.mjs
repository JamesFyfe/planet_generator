/**
 * Orbit and close frames for tectonic mountain ranges.
 * Serves the dev app and writes PNGs under docs/screenshots/mountains.
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const port = 5212;
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = fileURLToPath(
  new URL("../../../docs/screenshots/mountains/", import.meta.url),
);

function startDev() {
  const child = spawn(
    "pnpm",
    ["exec", "vite", "--host", "127.0.0.1", "--port", String(port), "--bypass-lock"],
    {
      cwd: appRoot,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("vite did not start"));
    }, 30_000);
    let log = "";
    const onData = (chunk) => {
      log += chunk.toString();
      if (log.includes("Local:") || log.includes(`127.0.0.1:${port}`)) {
        clearTimeout(timer);
        resolve(child);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`vite exited ${code}\n${log}`));
    });
  });
}

async function ready(page) {
  await page.waitForFunction(() => {
    const host = window;
    return typeof host.__planetShot?.frameAt === "function" && host.__planetCamera;
  });
}

async function stats(page) {
  const text = await page.locator('[data-testid="chunk-stats"]').innerText();
  return {
    count: Number(text.match(/Chunks (\d+)/)?.[1] ?? 0),
    visible: Number(text.match(/Visible (\d+)/)?.[1] ?? 0),
  };
}

async function settled(page) {
  let last = -1;
  let calm = 0;
  const start = Date.now();
  while (Date.now() - start < 90_000) {
    const now = await stats(page);
    const idle = now.count > 24 && now.visible > 12 && now.count === last;
    calm = idle ? calm + 1 : 0;
    last = now.count;
    if (calm >= 3) return;
    await page.waitForTimeout(700);
  }
}

async function shot(page, name) {
  await page.screenshot({ path: `${screenshotDir}/${name}` });
}

async function openPlanet(page, query) {
  await page.goto(`http://127.0.0.1:${port}/?${query}`, { waitUntil: "networkidle" });
  await ready(page);
  await page.evaluate(() => {
    window.__planetShot.hideClouds();
  });
  await settled(page);
}

/** BoundaryKind.collision from the engine registry. */
const COLLISION = 4;

async function collisionCrest(page) {
  return page.evaluate((collision) => {
    const shot = window.__planetShot;
    let best = null;
    const count = 2400;
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < count; i++) {
      const y = 1 - ((i + 0.5) / count) * 2;
      const ring = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = golden * i;
      const dir = { x: ring * Math.cos(theta), y, z: ring * Math.sin(theta) };
      const hit = shot.bakeSample(dir.x, dir.y, dir.z);
      if (!hit || hit.boundary !== collision || hit.boundaryDistance > 0.03) continue;
      if (!best || hit.uplift > best.uplift) best = { ...dir, ...hit };
    }
    if (!best) return null;
    const len = Math.hypot(best.x, best.y, best.z) || 1;
    let origin = { x: best.x / len, y: best.y / len, z: best.z / len };
    const pole = Math.abs(origin.y) < 0.85 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const east = {
      x: pole.y * origin.z - pole.z * origin.y,
      y: pole.z * origin.x - pole.x * origin.z,
      z: pole.x * origin.y - pole.y * origin.x,
    };
    const eastLen = Math.hypot(east.x, east.y, east.z) || 1;
    east.x /= eastLen;
    east.y /= eastLen;
    east.z /= eastLen;
    const north = {
      x: origin.y * east.z - origin.z * east.y,
      y: origin.z * east.x - origin.x * east.z,
      z: origin.x * east.y - origin.y * east.x,
    };
    let bestUplift = best.uplift;
    for (let ring = 1; ring <= 8; ring++) {
      const ang = ring * 0.006;
      for (let i = 0; i < 12; i++) {
        const yaw = (i / 12) * Math.PI * 2;
        const axis = {
          x: east.x * Math.cos(yaw) + north.x * Math.sin(yaw),
          y: east.y * Math.cos(yaw) + north.y * Math.sin(yaw),
          z: east.z * Math.cos(yaw) + north.z * Math.sin(yaw),
        };
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const dir = {
          x: origin.x * c + axis.x * s,
          y: origin.y * c + axis.y * s,
          z: origin.z * c + axis.z * s,
        };
        const hit = shot.bakeSample(dir.x, dir.y, dir.z);
        if (!hit || hit.boundary !== collision || hit.boundaryDistance > 0.04) continue;
        if (hit.uplift > bestUplift) {
          bestUplift = hit.uplift;
          origin = dir;
          best = { ...dir, ...hit };
        }
      }
    }
    let glance = { x: north.x, y: north.y, z: north.z };
    let along = -1;
    for (let i = 0; i < 16; i++) {
      const yaw = (i / 16) * Math.PI * 2;
      const axis = {
        x: east.x * Math.cos(yaw) + north.x * Math.sin(yaw),
        y: east.y * Math.cos(yaw) + north.y * Math.sin(yaw),
        z: east.z * Math.cos(yaw) + north.z * Math.sin(yaw),
      };
      const c = Math.cos(0.04);
      const s = Math.sin(0.04);
      const dir = {
        x: origin.x * c + axis.x * s,
        y: origin.y * c + axis.y * s,
        z: origin.z * c + axis.z * s,
      };
      const hit = shot.bakeSample(dir.x, dir.y, dir.z);
      if (!hit || hit.boundary !== collision) continue;
      const score = hit.uplift - hit.boundaryDistance * 800;
      if (score > along) {
        along = score;
        glance = axis;
      }
    }
    return { ...best, glance };
  }, COLLISION);
}

async function frameCrest(page, crest, distance, pitch) {
  await page.evaluate(
    ({ crest: aim, distance: orbitDistance, pitch: orbitPitch }) => {
      window.__planetShot.frameAt(
        aim.x,
        aim.y,
        aim.z,
        orbitDistance,
        orbitPitch,
        orbitPitch > 0 ? aim.glance : null,
      );
    },
    { crest, distance, pitch },
  );
  await settled(page);
}

const server = await startDev();
try {
  await mkdir(screenshotDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

  await openPlanet(page, "v=12&seed=1");
  const crest = await collisionCrest(page);
  if (!crest) throw new Error("no collision crest on seed 1");
  const radius = await page.evaluate(() => window.__planetShot.planetRadius());
  await frameCrest(page, crest, radius * 3.2, 0);
  await shot(page, "seed-1-orbit-terrain.png");
  await page.selectOption('[data-testid="debug-view"]', "boundary");
  await settled(page);
  await shot(page, "seed-1-orbit-boundaries.png");
  await page.selectOption('[data-testid="debug-view"]', "terrain");
  await frameCrest(page, crest, radius + crest.height + 18_000, 0.32);
  await page.waitForTimeout(1200);
  await shot(page, "seed-1-collision-range.png");

  await openPlanet(page, "v=12&seed=42");
  const other = await collisionCrest(page);
  if (!other) throw new Error("no collision crest on seed 42");
  const otherRadius = await page.evaluate(() => window.__planetShot.planetRadius());
  await frameCrest(page, other, otherRadius * 3.2, 0);
  await page.selectOption('[data-testid="debug-view"]', "boundary");
  await settled(page);
  await shot(page, "seed-42-orbit-boundaries.png");

  await browser.close();
} finally {
  server.kill();
}
