/**
 * Orbit and ground frames for the hydrology debug views.
 * Serves the dev app, waits for the planet, and writes PNGs under docs/screenshots/phase-8.
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const port = 5198;
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = fileURLToPath(new URL("../../../docs/screenshots/phase-8/", import.meta.url));

function startDev() {
  const child = spawn("pnpm", ["exec", "vite", "--host", "127.0.0.1", "--port", String(port)], {
    cwd: appRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });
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
    return typeof host.__planetShot?.frameOrbit === "function";
  });
  await page.waitForTimeout(1500);
}

async function shot(page, name) {
  const canvas = page.locator("canvas");
  await canvas.screenshot({ path: `${screenshotDir}/${name}.png` });
}

async function stats(page) {
  const text = await page.locator('[data-testid="chunk-stats"]').innerText();
  return {
    count: Number(text.match(/Chunks (\d+)/)?.[1] ?? 0),
    visible: Number(text.match(/Visible (\d+)/)?.[1] ?? 0),
    generate: Number(text.match(/Generate ([\d.]+)/)?.[1] ?? 999),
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

async function view(page, channel) {
  await page.selectOption('[data-testid="debug-view"]', channel);
  await settled(page);
}

const server = await startDev();
try {
  await mkdir(screenshotDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
  await ready(page);
  await page.evaluate(() => window.__planetShot.hideClouds());

  const groundOnly = process.argv.includes("--ground");
  if (!groundOnly) {
    await page.evaluate(() => window.__planetShot.frameOrbit());
    await page.waitForTimeout(4000);
    await view(page, "terrain");
    await shot(page, "seed-1-orbit-terrain");
    await view(page, "rivers");
    await shot(page, "seed-1-orbit-rivers");
    await view(page, "lakes");
    await shot(page, "seed-1-orbit-lakes");
    await view(page, "glaciers");
    await shot(page, "seed-1-orbit-glaciers");
    await view(page, "flow");
    await shot(page, "seed-1-orbit-flow");
    await view(page, "accumulation");
    await shot(page, "seed-1-orbit-accumulation");
  }

  await page.evaluate(() => window.__planetShot.frameRiver());
  await view(page, "terrain");
  await page.waitForTimeout(5000);
  await shot(page, "seed-1-river-ground-terrain");
  await view(page, "rivers");
  await shot(page, "seed-1-river-ground-rivers");

  if (!process.argv.includes("--rivers")) {
    await page.evaluate(() => window.__planetShot.frameLake());
    await view(page, "terrain");
    await page.waitForTimeout(4000);
    await shot(page, "seed-1-lake-ground-terrain");
    await view(page, "lakes");
    await shot(page, "seed-1-lake-ground-lakes");

    await page.evaluate(() => window.__planetShot.frameGlacier());
    await view(page, "terrain");
    await page.waitForTimeout(4000);
    await shot(page, "seed-1-glacier-ground-terrain");
    await view(page, "glaciers");
    await shot(page, "seed-1-glacier-ground-glaciers");
  }

  await browser.close();
} finally {
  server.kill();
}
