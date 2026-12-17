// Capture the bundled demo in a new browser context with all network access blocked.
const path = require("node:path")
const { chromium } = require("playwright-core")

const dist = path.resolve(__dirname, "../packages/dashboard/dist")

async function capture(browser) {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 804 },
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
  })
  await page.clock.setFixedTime(new Date("2026-12-16T10:00:00Z"))
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (url.origin !== "https://engram.test") return route.abort()
    if (url.pathname === "/app/") return route.fulfill({ path: path.join(dist, "index.html") })
    if (/^\/app\/assets\/[\w.-]+$/.test(url.pathname)) {
      return route.fulfill({ path: path.join(dist, url.pathname.slice(5)) })
    }
    // The dashboard automatically loads its demo store when the API is offline.
    return route.abort()
  })
  const click = name => page.getByRole("button", { name, exact: true }).first().click()
  async function shot(name, ready) {
    await page.locator(ready).first().waitFor()
    await page.getByText("Demo data", { exact: true }).first().waitFor()
    await page.mouse.move(0, 0)
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.allSettled(document.getAnimations()
        .filter(a => a.effect.getComputedTiming().iterations !== Infinity)
        .map(a => a.finished))
    })
    await page.screenshot({ path: path.join(__dirname, "dashboard-" + name + ".png"), animations: "disabled" })
  }
  await page.goto("https://engram.test/app/")
  await page.locator(".history-list").waitFor()
  await click("Switch theme")
  await shot("overview", "html:not(.dark) .history-list")
  await click("Switch theme")
  await click("Memories")
  await page.getByRole("searchbox", { name: "Search memories" }).fill("Nexus")
  await click("Filters")
  await page.getByText("5 memories", { exact: true }).first().waitFor()
  await shot("memories", ".memory-row")
  await click("Knowledge graph")
  await shot("graph", "[data-graph-node]")
  const gateway = page.locator('[data-graph-node][aria-label^="Nexus Gateway"]')
  await page.setViewportSize({ width: 1200, height: 765 })
  await gateway.click()
  await gateway.blur()
  await shot("entity", ".entity-detail .source-note small")
}

async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ["--disable-background-networking"],
  })
  try {
    await capture(browser)
  } finally {
    await browser.close()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
