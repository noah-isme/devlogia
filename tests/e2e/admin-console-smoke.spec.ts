import { expect, test } from "@playwright/test";

import { createPostViaApi, loginAsSuperadmin, uniquePostName } from "./helpers";

// Complements visual-smoke.spec.ts (dashboard, posts, pages, users, media,
// analytics) with the admin surfaces it does not cover.
test.describe("admin console smoke", () => {
  test("posts bulk bar, SEO overrides, comments, audit and settings render", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsSuperadmin(page);

    const title = uniquePostName("Console Smoke Post");
    await createPostViaApi(page, {
      title,
      slug: `console-smoke-post-${Date.now()}`,
      summary: "Fixture for admin console smoke coverage.",
      contentMdx: `# ${title}\n\nBody.`,
    });

    await page.goto("/admin/posts");
    await expect(page.getByRole("heading", { name: "Posts" })).toBeVisible();
    await expect(page.getByText(title)).toBeVisible();
    const checkboxes = page.locator('input[type="checkbox"]');
    await expect(checkboxes.nth(1)).toBeVisible();
    await checkboxes.nth(1).check();
    await expect(page.getByText(/\d+ post\(s\) selected/)).toBeVisible();

    await page.goto("/admin/posts/new");
    await expect(
      page.getByRole("heading", { name: /create a new post/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /SEO & Meta Overrides/i }),
    ).toBeVisible();
    await expect(page.getByLabel("Custom SEO Title")).toBeVisible();

    await page.goto("/admin/comments");
    await expect(
      page.getByRole("heading", { name: /comments moderation/i }),
    ).toBeVisible();
    for (const status of ["all", "pending", "approved", "spam"]) {
      await expect(
        page.getByRole("button", { name: new RegExp(`^${status}\\s*\\d*$`, "i") }),
      ).toBeVisible();
    }

    await page.goto("/admin/audit");
    await expect(
      page.getByRole("heading", { name: /audit trail/i }),
    ).toBeVisible();

    await page.goto("/admin/settings");
    await expect(
      page.getByRole("heading", { name: "AI Privacy", exact: true }),
    ).toBeVisible();
  });
});
