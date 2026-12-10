/**
 * Orbit, descent, walk, coast, and a steep slope for the exploration pass.
 * Serves the dev app and writes PNGs under docs/screenshots/phase-10.
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const port = 5199;
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = fileURLToPath(
  new URL("../../../docs/screenshots/phase-10/", import.meta.url),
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
    return typeof host.__planetShot?.frameOrbit === "function" && host.__planetExplore;
  });
  await page.waitForFunction(() => {
    const snap = window.__planetExplore.snapshot();
    return snap && Number.isFinite(snap.altitude) && snap.mode === "orbit";
  });
}

async function shot(page, name) {
  await page.screenshot({ path: `${screenshotDir}/${name}.png` });
}

async function snapshot(page) {
  return page.evaluate(() => window.__planetExplore.snapshot());
}

async function aimHorizon(page) {
  await page.evaluate(() => window.__planetExplore.aimHorizon());
  await page.waitForTimeout(250);
}

async function flyDown(page) {
  const startPose = await snapshot(page);
  const radial = Math.hypot(
    startPose.cameraWorld.x,
    startPose.cameraWorld.y,
    startPose.cameraWorld.z,
  );
  const ground = radial - startPose.altitude;
  await page.evaluate((distance) => {
    window.__planetCamera.setView({ distance, pitchOverride: 0 });
  }, ground + 2_500);
  await page.waitForTimeout(400);
  await page.keyboard.press("f");
  await page.keyboard.down("Shift");
  await page.keyboard.down("w");
  const start = Date.now();
  let last = null;
  while (Date.now() - start < 120_000) {
    last = await snapshot(page);
    if (last && last.mode === "fly" && last.altitude < 100) break;
    await page.waitForTimeout(200);
  }
  await page.keyboard.up("w");
  await page.keyboard.up("Shift");
  return last;
}

async function landFromHere(page) {
  let snap = await snapshot(page);
  if (!snap) throw new Error("no pose");
  if ((snap.mode === "orbit" || snap.mode === "fly") && snap.altitude > 110) {
    const radial = Math.hypot(snap.cameraWorld.x, snap.cameraWorld.y, snap.cameraWorld.z);
    await page.evaluate(
      (distance) => {
        window.__planetCamera.setView({ distance });
      },
      radial - snap.altitude + 25,
    );
    await page.waitForTimeout(500);
  }
  snap = await snapshot(page);
  if (snap.mode === "orbit" || snap.mode === "fly") {
    await page.keyboard.press("g");
    await page.waitForTimeout(500);
  }
  return snapshot(page);
}

function travel(samples) {
  if (samples.length < 2) return 0;
  const first = samples[0].cameraWorld;
  const last = samples[samples.length - 1].cameraWorld;
  return Math.hypot(last.x - first.x, last.y - first.y, last.z - first.z);
}

async function settled(page) {
  let last = -1;
  let calm = 0;
  const start = Date.now();
  while (Date.now() - start < 30_000) {
    const count = await page.evaluate(() => {
      const text = document.querySelector("[data-testid='chunk-stats']")?.textContent ?? "";
      return Number(text.match(/Chunks (\d+)/)?.[1] ?? 0);
    });
    calm = count > 24 && count === last ? calm + 1 : 0;
    last = count;
    if (calm >= 3) return;
    await page.waitForTimeout(700);
  }
}

async function waitLod(page, minLod) {
  await page
    .waitForFunction(
      (lod) => {
        const text = document.querySelector("[data-testid='chunk-stats']")?.textContent ?? "";
        return Number(text.match(/Max LOD (\d+)/)?.[1] ?? 0) >= lod;
      },
      minLod,
      { timeout: 20_000 },
    )
    .catch(() => undefined);
  await page.waitForTimeout(1200);
}

async function walk(page, ms) {
  const samples = [];
  await page.keyboard.down("w");
  const start = Date.now();
  while (Date.now() - start < ms) {
    const snap = await snapshot(page);
    if (snap) samples.push(snap);
    await page.waitForTimeout(150);
  }
  await page.keyboard.up("w");
  return samples;
}

const server = await startDev();
try {
  await mkdir(screenshotDir, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const failures = [];
  page.on("pageerror", (error) => failures.push(String(error)));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
  await ready(page);
  await page.evaluate(() => window.__planetShot.hideClouds());
  await page.evaluate(() => window.__planetShot.frameOrbit());
  await settled(page);
  await shot(page, "seed-1-orbit");

  const approach = await flyDown(page);
  if (!approach || !(approach.altitude < 100)) {
    throw new Error(`fly did not reach the surface: ${JSON.stringify(approach)}`);
  }
  await aimHorizon(page);
  await shot(page, "seed-1-fly-low");
  await page.keyboard.press("g");
  await page.waitForTimeout(600);
  const landed = await snapshot(page);
  if (!landed || !["walk", "wade", "swim"].includes(landed.mode)) {
    throw new Error(`land failed: ${JSON.stringify(landed)}`);
  }
  if (!(landed.altitude > 0.05) || landed.altitude > 4) {
    throw new Error(`landed altitude ${landed.altitude}`);
  }
  await page.waitForTimeout(800);
  await shot(page, "seed-1-landed");

  const surface = await walk(page, 8_000);
  const surfaceMoved = travel(surface);
  const surfaceLow = Math.min(...surface.map((sample) => sample.altitude));
  if (!(surfaceMoved > 8)) throw new Error(`surface travel ${surfaceMoved.toFixed(1)} m`);
  if (surfaceLow < 0.05) throw new Error(`fell through at ${surfaceLow}`);
  await shot(page, "seed-1-surface");

  const slope = await page.evaluate(() => window.__planetExplore.dropOnSlope(0.42, 0.78));
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__planetExplore.aimDownhill());
  const hill = await snapshot(page);
  if (slope === null || !hill || hill.mode !== "walk") {
    throw new Error(`no walkable slope: ${slope} ${JSON.stringify(hill)}`);
  }
  if (hill.altitude < 1 || hill.altitude > 2.4) {
    throw new Error(`slope eye height ${hill.altitude}`);
  }
  await page.evaluate(() => window.__planetExplore.lightHere());
  await page.evaluate(() => window.__planetExplore.aimHorizon());
  await waitLod(page, 12);
  await shot(page, "seed-1-slope");
  await page.keyboard.down("Shift");
  const hiking = await walk(page, 12_000);
  await page.keyboard.up("Shift");
  const moved = travel(hiking);
  const low = Math.min(...hiking.map((sample) => sample.altitude));
  const modes = [...new Set(hiking.map((sample) => sample.mode))];
  console.log(
    JSON.stringify({
      surface: { mode: landed.mode, moved: surfaceMoved, low: surfaceLow },
      slope,
      moved,
      low,
      modes,
      endAltitude: hiking.at(-1)?.altitude,
    }),
  );
  if (!(moved > 30)) throw new Error(`land walk only moved ${moved.toFixed(1)} m`);
  if (low < 0.05) throw new Error(`land walk fell through at ${low}`);
  if (!modes.includes("walk")) throw new Error(`land walk modes ${modes.join(",")}`);
  await page.evaluate(() => window.__planetExplore.lightHere());
  await page.evaluate(() => window.__planetExplore.aimHorizon());
  await page.waitForTimeout(400);
  await shot(page, "seed-1-walk");

  await page.keyboard.press("f");
  await page.waitForTimeout(400);
  const airborne = await snapshot(page);
  if (!airborne || airborne.mode !== "fly" || airborne.altitude < 2) {
    throw new Error(`takeoff failed: ${JSON.stringify(airborne)}`);
  }

  await page.evaluate(() => window.__planetShot.frameShore());
  await page.waitForTimeout(800);
  const coast = await landFromHere(page);
  if (!coast || !["walk", "wade", "swim"].includes(coast.mode)) {
    throw new Error(`coast land failed: ${JSON.stringify(coast)}`);
  }
  if (coast.altitude < 0.05 || coast.altitude > 4) {
    throw new Error(`coast altitude ${coast.altitude}`);
  }
  await aimHorizon(page);
  await page.evaluate(() => window.__planetExplore.lightHere());
  const coastWalk = await walk(page, 4_000);
  const coastLow = Math.min(...coastWalk.map((sample) => sample.altitude));
  if (coastLow < 0.05) throw new Error(`coast fell through at ${coastLow}`);
  await shot(page, "seed-1-coast");
  console.log(
    JSON.stringify({
      coast: { mode: coast.mode, altitude: coast.altitude, after: coastLow },
      takeoff: airborne.altitude,
      hud: await page.locator("[data-testid='explore-hud']").innerText(),
      pageErrors: failures,
    }),
  );

  await browser.close();
} finally {
  server.kill();
}
