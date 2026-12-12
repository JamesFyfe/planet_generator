/**
 * Close views of grassland groves, forest, desert, and rocks.
 * Serves the dev app and writes PNGs under docs/screenshots/scatter-variety.
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const port = 5214;
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = fileURLToPath(
  new URL("../../../docs/screenshots/scatter-variety/", import.meta.url),
);

const biomes = [
  { id: 5, name: "grassland", kind: "grove", pitch: 0.34 },
  { id: 4, name: "forest", kind: "canopy", pitch: 0.32 },
  { id: 7, name: "desert", kind: "desert", pitch: 0.7 },
];

function startDev() {
  const child = spawn(
    "pnpm",
    [
      "exec",
      "vite",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
      "--bypass-lock",
    ],
    { cwd: appRoot, stdio: ["ignore", "pipe", "pipe"] },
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

async function altitude(page) {
  const hud = await page.locator("[data-testid='explore-hud']").innerText();
  const match = hud.match(/altitude\s+(-?[\d.]+)/);
  return match ? Number(match[1]) : Number.NaN;
}

const dev = await startDev();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
});
try {
  await mkdir(screenshotDir, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(120_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
  await page.waitForFunction(
    () => {
      const stats = document.querySelector("[data-testid='chunk-stats']");
      const snap = window.__planetExplore?.snapshot?.();
      return Boolean(snap) && Boolean(stats?.textContent?.match(/Chunks\s+[1-9]/));
    },
    { timeout: 60_000 },
  );
  await page.selectOption("[data-testid='scatter-quality']", "high");
  await page.evaluate(() => {
    window.__planetShot.hideClouds();
    window.__planetShot.clearWeather();
  });
  for (const biome of biomes) {
    const landed = await page.evaluate(({ id, kind, pitch }) => {
      const ok = window.__planetExplore.landOnScatter(id, kind);
      if (!ok) return false;
      window.__planetExplore.lightHere();
      window.__planetExplore.pitchLook(pitch);
      return true;
    }, biome);
    if (!landed) throw new Error(`No ${biome.name} landing`);
    await page.waitForFunction(() => (window.__planetPerf?.scatterInstances ?? 0) > 4, {
      timeout: 40_000,
    });
    await page.waitForTimeout(1_400);
    await page.screenshot({ path: `${screenshotDir}/seed-1-${biome.name}.png` });
    const hud = await page.locator("[data-testid='explore-hud']").innerText();
    const perf = await page.evaluate(() => window.__planetPerf ?? null);
    console.log(biome.name, hud.replaceAll("\n", " | "), JSON.stringify(perf));
  }

  const slope = await page.evaluate(() => {
    const found = window.__planetExplore.dropOnSlope(0.12, 0.4);
    if (found == null) return false;
    window.__planetExplore.aimHorizon();
    window.__planetExplore.lightHere();
    window.__planetExplore.pitchLook(0.55);
    return true;
  });
  if (!slope) throw new Error("No rocky slope");
  await page.waitForFunction(() => (window.__planetPerf?.scatterInstances ?? 0) > 2, {
    timeout: 40_000,
  });
  await page.waitForTimeout(1_400);
  await page.screenshot({ path: `${screenshotDir}/seed-1-rocks.png` });
  console.log(
    "rocks",
    (await page.locator("[data-testid='explore-hud']").innerText()).replaceAll("\n", " | "),
  );

  const lifted = await page.evaluate(() => {
    const ok = window.__planetExplore.landOnScatter(5, "grove");
    if (!ok) return false;
    window.__planetExplore.lightHere();
    return true;
  });
  if (!lifted) throw new Error("No grassland for the overhead frame");
  await page.keyboard.press("f");
  await page.keyboard.down("Space");
  const riseStart = Date.now();
  let risen = false;
  while (Date.now() - riseStart < 20_000) {
    const meters = await altitude(page);
    if (meters >= 40 && meters <= 85) {
      risen = true;
      break;
    }
    if (meters > 85) break;
    await page.waitForTimeout(150);
  }
  await page.keyboard.up("Space");
  if (!risen) throw new Error(`Did not reach a grove altitude (now ${await altitude(page)} m)`);
  await page.evaluate(() => {
    window.__planetExplore.aimHorizon();
    window.__planetExplore.pitchLook(0.92);
  });
  await page.waitForTimeout(1_600);
  await page.screenshot({ path: `${screenshotDir}/seed-1-grassland-grove.png` });
  console.log(
    "grove",
    (await page.locator("[data-testid='explore-hud']").innerText()).replaceAll("\n", " | "),
  );
  if (errors.length > 0) throw new Error(errors.join("\n"));
} finally {
  await browser.close();
  dev.kill();
}
