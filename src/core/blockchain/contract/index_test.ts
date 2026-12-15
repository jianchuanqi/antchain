import { assertEquals, assertNotStrictEquals } from "@std/assert";
import { BlockchainContract } from "./index.ts";

const methods = {
  callMethod: (c: BlockchainContract, token?: string) =>
    c.callMethod({ contractName: "mock", methodSignature: "read()" }, token),
  deployContract: (c: BlockchainContract, token?: string) =>
    c.deployContract({ contractName: "mock", contractCode: "mock" }, token),
  callWasmContract: (c: BlockchainContract, token?: string) =>
    c.callWasmContract(token),
  setContractName: (c: BlockchainContract, token?: string) =>
    c.setContractName(token ?? "", "mock"),
};

for (const [name, invoke] of Object.entries(methods)) {
  Deno.test(name + " preserves authentication order and failures", async () => {
    const client = new BlockchainContract({ restUrl: "https://mock.invalid" });
    const events: string[] = [];
    let issued: string | null = "issued";
    client["auth"].getToken = () => {
      events.push("auth");
      if (issued === "throw") return Promise.reject(new Error("synthetic"));
      return Promise.resolve(issued);
    };
    const original = globalThis.fetch;
    globalThis.fetch = (_url, options) => {
      const body = JSON.parse(String(options?.body));
      events.push(
        name === "deployContract"
          ? new Headers(options?.headers).get("Authorization")!
          : body.token,
      );
      return Promise.resolve(Response.json({ success: true }));
    };
    try {
      const direct = invoke(client, "provided");
      const sent = (value: string) =>
        name === "deployContract" ? "Bearer " + value : value;
      assertEquals(events, [sent("provided")]);
      assertEquals(await direct, { success: true });
      events.length = 0;
      const fallback = invoke(client);
      assertEquals(events, ["auth"]);
      await Promise.resolve();
      assertEquals(events, ["auth", sent("issued")]);
      assertEquals(await fallback, { success: true });
      assertEquals(events, ["auth", sent("issued")]);

      events.length = 0;
      issued = null;
      const first = await invoke(client, "");
      issued = "";
      const second = await invoke(client, "");
      assertNotStrictEquals(first, second);
      for (const result of [first, second]) {
        assertEquals(result, {
          success: false,
          message: "Authentication failed",
          code: "AUTH_ERROR",
        });
      }
      issued = "throw";
      assertEquals((await invoke(client, "")).code, "REQUEST_ERROR");
      assertEquals(events, ["auth", "auth", "auth"]);
    } finally {
      globalThis.fetch = original;
    }
  });
}
