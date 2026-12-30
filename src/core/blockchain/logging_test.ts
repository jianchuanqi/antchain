import { assert, assertEquals } from "@std/assert";
import { BlockchainAuth } from "./auth/index.ts";
import { BlockchainData, parseData } from "./data/index.ts";

const marker = "SYNTHETIC_21";
const config = { restUrl: "https://example.invalid", accessId: marker };

async function checkLogs(run: () => Promise<void>) {
  const original = { fetch, console };
  const logs: unknown[][] = [];
  const record = (...args: unknown[]) => logs.push(args);
  Object.assign(globalThis, {
    console: {
      ...console,
      log: record,
      debug: record,
      info: record,
      warn: record,
      error: record,
    },
  });
  try {
    await run();
  } finally {
    Object.assign(globalThis, original);
  }
  assert(logs.length > 0);
  assert(
    logs.every((args) =>
      args.length === 1 && typeof args[0] === "string" &&
      !args[0].includes(marker)
    ),
    "Unexpected log content",
  );
}

Deno.test("authentication logs omit response, HTTP reason and thrown details", () =>
  checkLogs(async () => {
    const auth = new BlockchainAuth(config);
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const bytes = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
    auth.setPrivateKey(btoa(String.fromCharCode(...new Uint8Array(bytes))));
    let calls = 0;
    globalThis.fetch = () => {
      calls++;
      if (calls === 1) {
        return Promise.resolve(
          new Response(marker, { status: 403, statusText: marker }),
        );
      }
      if (calls === 3) return Promise.reject(new Error(marker));
      if (calls === 4) return Promise.resolve(new Response(marker));
      return Promise.resolve(Response.json({ success: true, data: marker }));
    };
    assertEquals(await auth.getToken(), null);
    assertEquals(await auth.getToken(), marker);
    assertEquals(await auth.getToken(), marker);
    assertEquals(calls, 2);
    assertEquals(await auth.getToken(true), null);
    assertEquals(await auth.getToken(), marker);
    auth.invalidateToken();
    assertEquals(await auth.getToken(), null);
    auth.setPrivateKey(marker);
    assertEquals(await auth.getToken(), null);
    assertEquals(calls, 4);
  }));

Deno.test("data logs omit requests, results, decoded data and errors", () =>
  checkLogs(async () => {
    const client = new BlockchainData(config);
    const params = { data: marker, txId: marker, metadata: { marker } };
    const original = BlockchainAuth.prototype.getToken;
    let calls = 0;
    globalThis.fetch = () => {
      return Promise.reject(new Error("unexpected fetch"));
    };
    try {
      BlockchainAuth.prototype.getToken = () =>
        Promise.resolve(++calls === 1 ? null : marker);
      assertEquals((await client.depositData(params)).code, "AUTH_ERROR");
      let body: { token?: string; content?: string } = {};
      let route = "";
      globalThis.fetch = (url, init) => {
        route = String(url);
        assert(init?.signal instanceof AbortSignal);
        body = JSON.parse(String(init?.body));
        return Promise.resolve(
          Response.json({ success: true, data: marker, message: marker }),
        );
      };
      assertEquals((await client.depositData(params)).data, marker);
      assertEquals(body?.token, marker);
      assertEquals(body.content, marker);
      assertEquals(
        (await client.queryData({ hash: marker }, marker)).data,
        marker,
      );
      assertEquals((await client.queryReceipt(marker, marker)).data, marker);
      assertEquals(route, config.restUrl + "/api/contract/chainCall");
      assertEquals(calls, 2);
    } finally {
      BlockchainAuth.prototype.getToken = original;
    }
    globalThis.fetch = () =>
      Promise.resolve(
        Response.json({ success: false, data: null, message: marker }),
      );
    assertEquals((await client.depositData(params, marker)).data, null);
    for (const data of [null, "", false, 0]) {
      globalThis.fetch = () => Promise.resolve(Response.json({ data }));
      assertEquals(
        (await client.depositData(params, marker)).data,
        data === "" ? "" : marker,
      );
    }
    globalThis.fetch = () => Promise.resolve(new Response(marker));
    assertEquals((await client.queryData({}, marker)).rawResponse, marker);
    globalThis.fetch = () => {
      return Promise.reject(new Error(marker));
    };
    assertEquals(
      (await client.depositData(params, marker)).code,
      "REQUEST_ERROR",
    );
    assertEquals((await client.queryData({}, marker)).code, "REQUEST_ERROR");
    assertEquals(
      parseData(
        JSON.stringify({
          transactionDO: { data: btoa(JSON.stringify(marker)) },
        }),
      ),
      marker,
    );
    assertEquals(parseData(marker), null);
  }));
