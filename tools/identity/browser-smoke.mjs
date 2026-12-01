import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const origin = new URL(process.env.SMOKE_SITE_ORIGIN ?? "").origin;
if (origin !== "https://emojizzle.com") throw new Error("Unexpected smoke site origin");
const headerPath = process.env.SMOKE_HEADER_FILE;
const executablePath = process.env.SMOKE_CHROME;
if (!headerPath || !executablePath) throw new Error("Smoke credentials and browser are required");
const header = (await readFile(headerPath, "utf8")).trim();
if (!/^Authorization: Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(header)) throw new Error("Invalid smoke authorization header");
const authorization = header.slice(header.indexOf(":") + 1).trim();
const protectedPaths = new Set(["/api/admin/identity", "/api/manage/puzzles"]);
const browser = await chromium.launch({ executablePath, headless: true });
const failures = [];
try {
  const context = await browser.newContext();
  await context.route(`${origin}/api/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && request.method() === "GET" && protectedPaths.has(url.pathname)) {
      return route.continue({ headers: { ...request.headers(), authorization } });
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", () => failures.push("browser script error"));
  page.on("requestfailed", (request) => { if (request.failure()?.errorText !== "net::ERR_ABORTED") failures.push(`request failed: ${new URL(request.url()).pathname}`); });
  page.on("response", (response) => { if (response.status() >= 400) failures.push(`HTTP ${response.status()}: ${new URL(response.url()).pathname}`); });
  await page.goto(`${origin}/admin/`, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.getByRole("heading", { name: "Shape the next “aha.”" }).waitFor({ timeout: 45000 });
  const count = await page.locator(".results-count").innerText();
  if (!/^Showing \d+ puzzles$/.test(count)) throw new Error("Puzzle catalog did not render");
  if (failures.length) throw new Error(failures.join("; "));
  console.log("Rendered admin identity and catalog smoke passed.");
  await context.close();
} finally {
  await browser.close();
}
