/**
 * Biome frames for the sub-biome pass.
 * Serves the dev app and writes PNGs under docs/screenshots/biomes.
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const port = 5213;
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = fileURLToPath(new URL("../../../docs/screenshots/biomes/", import.meta.url));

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
    return typeof host.__planetShot?.frameOrbit === "function" && host.__planetCamera;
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
  while (Date.now() - start < 120_000) {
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
    window.__planetShot.frameOrbit();
  });
  await settled(page);
}

const server = await startDev();
try {
  await mkdir(screenshotDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(180_000);

  await openPlanet(page, "v=12&seed=1&weatherIntensity=0");
  await page.selectOption('[data-testid="debug-view"]', "biome");
  await settled(page);
  await shot(page, "seed-1-orbit-biome.png");

  const framed = await page.evaluate(() => window.__planetShot.frameBiomePair());
  if (!framed) throw new Error("No biome pair in frame");
  console.log("biome pair", JSON.stringify(framed));
  await settled(page);
  await page.waitForTimeout(800);
  await shot(page, "seed-1-low-biome.png");

  await page.selectOption('[data-testid="debug-view"]', "terrain");
  await settled(page);
  await page.waitForTimeout(800);
  await shot(page, "seed-1-low-terrain.png");

  await openPlanet(page, "v=12&seed=42&weatherIntensity=0");
  await page.selectOption('[data-testid="debug-view"]', "biome");
  await settled(page);
  await shot(page, "seed-42-orbit-biome.png");

  await browser.close();
} finally {
  server.kill();
}
