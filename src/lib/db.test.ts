import { afterEach, describe, expect, it, vi } from "vitest";
import { query } from "./db";

function respondWith(response: Response): void {
  vi.stubGlobal("fetch", vi.fn(async () => response));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// A failed query has to tell the reader whose failure it is. The server
// rejecting SQL and no server answering at all look the same from a status
// code, and only one of them is fixed by starting the server.
describe("query", () => {
  it("returns the rows on success", async () => {
    respondWith(Response.json([{ genes: 24644 }]));
    await expect(query("SELECT 1")).resolves.toEqual([{ genes: 24644 }]);
  });

  it("passes on the server's own reason when it rejects the SQL", async () => {
    respondWith(Response.json({ error: 'Table "nope" does not exist' }, { status: 500 }));
    await expect(query("SELECT * FROM nope")).rejects.toThrow('Table "nope" does not exist');
  });

  it("says the server is not answering when the reply carries no reason", async () => {
    // What the Vite dev proxy sends when nothing listens on the API port.
    respondWith(new Response("Internal Server Error", { status: 500, statusText: "Internal Server Error" }));
    await expect(query("SELECT 1")).rejects.toThrow(/query server is not answering.*npm start/);
  });

  it("says the server is not answering when the request never connects", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(query("SELECT 1")).rejects.toThrow(/query server is not answering/);
  });
});
