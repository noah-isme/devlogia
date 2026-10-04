import { expect, test } from "@playwright/test";

import { loginAsSuperadmin } from "./helpers";

test.describe("admin sticky sidebar", () => {
  test("sidebar stays pinned while the posts list scrolls", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsSuperadmin(page);
    await page.goto("/admin/posts");
    await expect(page.getByRole("heading", { name: "Posts" })).toBeVisible();

    const aside = page.locator("aside").first();
    const main = page.locator("main#main-content");

    const box = async () => {
      const b = await aside.boundingBox();
      if (!b) throw new Error("sidebar has no bounding box");
      return b;
    };

    const before = await box();
    const mainBefore = await main.boundingBox();

    // Ensure there is something to scroll even with few seeded posts. A late
    // hydration can discard injected nodes, so (re)inject inside the poll.
    await expect
      .poll(() =>
        main.evaluate((el) => {
          if (!el.querySelector("[data-testid=scroll-spacer]")) {
            const spacer = document.createElement("div");
            spacer.setAttribute("data-testid", "scroll-spacer");
            spacer.style.height = "3000px";
            el.appendChild(spacer);
          }
          el.scrollTo(0, 1200);
          window.scrollTo(0, 1200);
          return el.scrollTop;
        }),
      )
      .toBeGreaterThan(0);

    const after = await box();
    const mainAfter = await main.boundingBox();

    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.y).toBeCloseTo(before.y, 0);
    expect(after.height).toBeCloseTo(before.height, 0);
    expect(mainAfter?.y).toBeCloseTo(mainBefore?.y ?? 0, 0);

    // Sidebar is inside the viewport and not scrolled away with the page.
    expect(after.y).toBeGreaterThanOrEqual(0);
    expect(after.y + after.height).toBeLessThanOrEqual(900 + 1);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
});
