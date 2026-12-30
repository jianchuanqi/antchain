import { assertEquals, assertRejects } from "@std/assert";
import { parseResponse, sendRequest } from "./base.ts";

Deno.test("blockchain debug output contains only method and status", async () => {
  const marker = "SYNTHETIC_33";
  const url = "https://example.invalid/" + marker + "?id=" + marker;
  const headers = { Authorization: marker };
  const body = { data: marker };
  const result = { success: true, message: marker };
  const originalFetch = globalThis.fetch;
  const originalDebug = console.debug;
  const logs: unknown[][] = [];
  console.debug = (...args) => logs.push(args);
  try {
    globalThis.fetch = (input, options) => {
      assertEquals(input, url);
      assertEquals(options?.signal instanceof AbortSignal, true);
      assertEquals(options, {
        signal: options?.signal,
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      return Promise.resolve(Response.json(result));
    };
    assertEquals(
      await parseResponse(await sendRequest(url, "POST", headers, body)),
      result,
    );
    assertEquals(await parseResponse(new Response(marker, { status: 403 })), {
      success: false,
      message: marker,
      code: "ERROR",
    });
    await assertRejects(() =>
      parseResponse(
        new Response(marker, {
          headers: { "content-type": "application/json" },
        }),
      ), SyntaxError);
    globalThis.fetch = () => Promise.reject(new TypeError(marker));
    await assertRejects(() => sendRequest(url), TypeError, marker);
    await assertRejects(() => sendRequest(url, marker), TypeError, marker);
    assertEquals(logs, [
      ["🚀 Request: POST"],
      ["📬 Response: 200"],
      ["📬 Response: 403"],
      ["🚀 Request: GET"],
      ["🚀 Request: OTHER"],
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    console.debug = originalDebug;
  }
});
