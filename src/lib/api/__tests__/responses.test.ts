import { describe, expect, it } from "vitest";

import { forbidden, notFound, unauthorized } from "@/lib/api/responses";

describe("api responses", () => {
  it("unauthorized returns 401 with the Unauthorized error body", async () => {
    const response = unauthorized();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });

  it("forbidden returns 403 with the Forbidden error body", async () => {
    const response = forbidden();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Forbidden" });
  });

  it("notFound returns 404 with the default message", async () => {
    const response = notFound();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Not found" });
  });

  it("notFound accepts a custom message", async () => {
    const response = notFound("Workspace not found");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Workspace not found" });
  });
});
