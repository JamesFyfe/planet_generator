/**
 * Ground frames for rain, snow, dust, and fog.
 * Serves the dev app and writes PNGs under docs/screenshots/phase-11.
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const port = 5202;
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = fileURLToPath(
  new URL("../../../docs/screenshots/phase-11/", import.meta.url),
);

function startDev() {
  const child = spawn(
    "pnpm",
    ["exec", "vite", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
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

async function ready(page) {
  await page.waitForFunction(() => typeof window.__planetShot?.frameWeather === "function", null, {
    timeout: 120_000,
  });
  await page.waitForFunction(() => {
    const snap = window.__planetExplore?.snapshot();
    return snap && Number.isFinite(snap.altitude) && snap.mode === "orbit";
  });
}

async function settle(page) {
  await page.waitForTimeout(12_000);
}

const kinds = ["rain", "snow", "dust", "fog"];

const child = await startDev();
const browser = await chromium.launch({ headless: true });
try {
  await mkdir(screenshotDir, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(120_000);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
  await ready(page);
  for (const kind of kinds) {
    const view = await page.evaluate((name) => {
      window.__planetShot.frameWeather(name);
      return window.__planetCamera.getView();
    }, kind);
    console.log(kind, "pitch", view.pitchOverride, "phi", view.phi?.toFixed?.(3));
    await settle(page);
    await page.screenshot({ path: `${screenshotDir}/seed-1-${kind}.png` });
    const hud = await page.locator("pre").allTextContents();
    console.log(kind, hud.join(" | ").replaceAll("\n", " "));
  }
} finally {
  await browser.close();
  child.kill();
}
