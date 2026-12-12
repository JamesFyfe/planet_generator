/**
 * Plains and detail frames.
 * Serves the dev app and writes PNGs under docs/screenshots/terrain-plains.
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const port = 5211;
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = fileURLToPath(
  new URL("../../../docs/screenshots/terrain-plains/", import.meta.url),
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
  await page.waitForFunction(
    () => {
      const host = window;
      return typeof host.__planetShot?.frameOrbit === "function" && host.__planetCamera;
    },
    undefined,
    { timeout: 120_000 },
  );
}

async function stats(page) {
  const text = await page.locator('[data-testid="chunk-stats"]').innerText();
  return {
    count: Number(text.match(/Chunks (\d+)/)?.[1] ?? 0),
    visible: Number(text.match(/Visible (\d+)/)?.[1] ?? 0),
    maxLod: Number(text.match(/Max LOD (\d+)/)?.[1] ?? 0),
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
    if (calm >= 3) return now;
    await page.waitForTimeout(700);
  }
  return stats(page);
}

async function shot(page, name) {
  await page.screenshot({ path: `${screenshotDir}/${name}` });
}

async function openPlanet(page, query) {
  await page.goto(`http://127.0.0.1:${port}/?${query}`, { waitUntil: "networkidle" });
  await ready(page);
  await page.evaluate(() => {
    window.__planetShot.hideClouds();
    window.__planetShot.frameOrbit();
  });
  await settled(page);
}

async function setChannel(page, channel) {
  await page.selectOption('[data-testid="debug-view"]', channel);
  await settled(page);
}

/**
 * Stand on the flattest inland site, then pull back along that radial so the
 * frame looks across the shelf instead of at open ocean. The explore snapshot
 * is the last rendered frame, so the landing has to paint before we read it.
 */
async function frameLand(page, altitude, pitch) {
  const biomeId = await page.evaluate(() => {
    const ids = [5, 4, 6, 7, 3, 11, 2];
    for (const id of ids) {
      if (window.__planetExplore.landOnBiome(id)) return id;
    }
    return null;
  });
  if (biomeId == null) throw new Error("no land for the approach");
  await page.waitForFunction(
    (id) => {
      const snap = window.__planetExplore.snapshot();
      return snap && (snap.mode === "walk" || snap.mode === "wade") && snap.biomeId === id;
    },
    biomeId,
    { timeout: 10_000 },
  );
  await page.evaluate(() => window.__planetExplore.aimInland());
  await page.waitForTimeout(400);
  const placed = await page.evaluate(
    ({ altitude: alt, pitch: lookPitch }) => {
      const snap = window.__planetExplore.snapshot();
      const pos = snap.cameraWorld;
      const radius = Math.hypot(pos.x, pos.y, pos.z);
      const phi = Math.acos(Math.min(1, Math.max(-1, pos.y / radius)));
      const theta = Math.atan2(pos.z, pos.x);
      window.__planetExplore.lightHere();
      window.__planetCamera.setView({
        theta,
        phi,
        distance: snap.groundRadius + alt,
        pitchOverride: lookPitch,
        glance: snap.look,
      });
      window.__planetShot.hideClouds();
      return {
        biomeId: snap.biomeId,
        slope: snap.slope,
        altitude: snap.altitude,
        groundRadius: snap.groundRadius,
      };
    },
    { altitude, pitch },
  );
  const chunks = await settled(page);
  const pose = await page.evaluate(() => window.__planetExplore.snapshot());
  if (!pose || pose.biomeId === 0) {
    throw new Error(`approach is still over ocean: ${JSON.stringify(pose)}`);
  }
  return { biomeId, placed, pose, chunks };
}

const notes = {};
const server = await startDev();
try {
  await mkdir(screenshotDir, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on("pageerror", (error) => console.error("PAGE", error));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error("CONSOLE", msg.text());
  });

  await openPlanet(page, "v=12&seed=1");
  notes.seed1 = await page.evaluate(() => {
    const inputs = [...document.querySelectorAll("input")].map((el) => el.value);
    return {
      preset: document.querySelector("[data-testid='preset-select']")?.value ?? "",
      inputs,
    };
  });
  await shot(page, "seed-1-orbit-terrain.png");
  await setChannel(page, "slope");
  await shot(page, "seed-1-orbit-slope.png");

  await setChannel(page, "terrain");
  notes.approach = await frameLand(page, 6_500, 0.58);
  await shot(page, "seed-1-approach-terrain.png");
  notes.near = await frameLand(page, 120, 0.82);
  await shot(page, "seed-1-near-terrain.png");

  await openPlanet(page, "v=12&seed=42");
  await shot(page, "seed-42-orbit-terrain.png");
  await setChannel(page, "slope");
  await shot(page, "seed-42-orbit-slope.png");

  await writeFile(`${screenshotDir}/notes.json`, JSON.stringify(notes, null, 2));
  await browser.close();
} finally {
  server.kill();
}
