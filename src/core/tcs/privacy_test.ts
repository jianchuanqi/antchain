import { assertEquals } from "@std/assert";
import { TcsClient } from "./client.ts";
import { TcsPrivacy } from "./privacy.ts";

const instance = { instanceId: "target", status: "SUCCESS" };
const result = { ...instance, coDatasetId: "wanted" };
const other = { ...result, instanceId: "other", coDatasetId: "wrong" };
const page = { dataList: [result] };
const sample = { data: [[1]] };

async function run(...responses: unknown[]) {
  const original = globalThis.fetch;
  const sampled: string[] = [];
  globalThis.fetch = (_url, options) => {
    const body = JSON.parse(String(options?.body || "{}"));
    if (body.coDatasetId) sampled.push(body.coDatasetId);
    const data = responses.shift();
    return Promise.resolve(
      data instanceof Response ? data : Response.json({ success: true, data }),
    );
  };
  try {
    const client = new TcsClient({
      restUrl: "https://tcs.invalid",
      isvAk: "fake",
      isvSk: "fake",
      tenantId: "test",
    });
    const response = await new TcsPrivacy(client).runPrivacyInstanceToResult({
      projectId: "p",
      envId: "e",
      appId: "a",
      includeDynamicParam: false,
    });
    return { response, sampled };
  } finally {
    globalThis.fetch = original;
  }
}

for (
  const [name, inputs] of Object.entries({
    "JSONP": [
      new Response(JSON.stringify({ success: true, data: instance }), {
        headers: { "content-type": "application/jsonp" },
      }),
      instance,
      page,
      sample,
    ],
    "non-JSON": [new Response("not JSON")],
    "HTTP error": [
      Response.json({ success: true, data: instance }, { status: 500 }),
      instance,
      page,
      sample,
    ],
    "invalid JSON": [
      new Response("{", { headers: { "content-type": "application/json" } }),
    ],
    "empty sample rows": [instance, instance, page, { data: [] }],
    "missing results": [instance, instance, undefined],
    "missing instance": [{}],
    "missing query": [instance, undefined],
    "wrong query": [instance, other, page, sample],
    "wrong result": [instance, instance, { dataList: [other] }, sample],
    "missing dataset": [instance, instance, { dataList: [instance] }],
    "missing sample": [instance, instance, page, undefined],
    "empty sample object": [instance, instance, page, {}],
  })
) {
  Deno.test("TCS rejects " + name, async () => {
    const { response, sampled } = await run(...inputs);
    assertEquals(response.success, false);
    if (name === "non-JSON" || name === "invalid JSON") {
      assertEquals(response.code, "TCS_INVALID_RESPONSE");
    }
    assertEquals(sampled, name.includes("sample") ? ["wanted"] : []);
    if (inputs[0] === instance) {
      assertEquals(response.data, { instanceId: "target" });
    }
  });
}

Deno.test("TCS samples only the requested instance from mixed results", async () => {
  const { response, sampled } = await run(
    Response.json({ success: true, data: instance }, {
      headers: { "content-type": "Application/JSON; charset=utf-8" },
    }),
    instance,
    {
      dataList: [other, result],
    },
    sample,
  );
  assertEquals(response.success, true);
  assertEquals(sampled, ["wanted"]);
});
