import { describe, expect, it } from "vitest";

import { GET } from "../route";

describe("GET /api/og", () => {
  it("renders a png image for a title", async () => {
    const response = await GET(new Request("http://localhost/api/og?title=test"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
  });
});
