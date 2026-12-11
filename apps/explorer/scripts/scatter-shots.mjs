/**
 * Close views of forest, grassland, desert, and tundra for the scatter pass.
 * Serves the dev app and writes PNGs under docs/screenshots/phase-11.
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const port = 5198;
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = fileURLToPath(
  new URL("../../../docs/screenshots/phase-11/", import.meta.url),
);

const biomes = [
  { id: 4, name: "forest" },
  { id: 5, name: "grassland" },
  { id: 7, name: "desert" },
  { id: 2, name: "tundra" },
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
      if (timer) clearTimeout(timer);
      reject(new Error(`vite exited ${code}\n${log}`));
    });
  });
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
  await page.evaluate(() => window.__planetShot.hideClouds());
  for (const biome of biomes) {
    const landed = await page.evaluate((id) => {
      const ok = window.__planetExplore.landOnBiome(id);
      if (!ok) return false;
      window.__planetExplore.aimInland();
      window.__planetExplore.lightHere();
      window.__planetExplore.pitchLook(0.48);
      return true;
    }, biome.id);
    if (!landed) throw new Error(`No ${biome.name} landing`);
    await page.waitForFunction(() => (window.__planetPerf?.scatterInstances ?? 0) > 4, {
      timeout: 40_000,
    });
    await page.waitForTimeout(1_200);
    await page.screenshot({ path: `${screenshotDir}/seed-1-${biome.name}.png` });
    const hud = await page.locator("[data-testid='explore-hud']").innerText();
    const perf = await page.evaluate(() => window.__planetPerf ?? null);
    console.log(biome.name, hud.replaceAll("\n", " | "), JSON.stringify(perf));
  }
  if (errors.length > 0) throw new Error(errors.join("\n"));
} finally {
  await browser.close();
  dev.kill();
}
