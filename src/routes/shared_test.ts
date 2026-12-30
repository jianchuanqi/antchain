import { assertEquals } from "@std/assert";
import { type ApiResponse, Hono } from "../deps.ts";
import { authMiddleware } from "../middlewares/auth.ts";
import { BlockchainService as service } from "../services/blockchain.ts";
import { adminRouter } from "./admin.ts";
import { nodeRouter } from "./node.ts";

for (
  const [role, router] of Object.entries({
    admin: adminRouter,
    node: nodeRouter,
  })
) {
  Deno.test(role + " task status and contract requests", async () => {
    const caller = crypto.randomUUID();
    const app = new Hono();
    const prefix = "/api/" + role;
    app.use(
      prefix + "/*",
      authMiddleware(
        role === "admin" ? "admin" : "node",
        (request, scope) =>
          scope === role && request.headers.get("authorization") === caller,
      ),
    );
    app.route(prefix, router);
    const admin = role === "admin";
    const original = {
      getPrivacyTaskStatus: service.getPrivacyTaskStatus,
      callContract: service.callContract,
    };
    const log = console.error;
    const calls: unknown[][] = [];
    const logs: unknown[][] = [];
    const success = { success: true, data: { value: 42 } };
    const failure = (code: string, message: string) => ({
      success: false,
      code,
      message,
    });
    const serverError = failure("SERVER_ERROR", "服务器处理请求时发生错误");
    let result: ApiResponse | null = success;
    function reply(...args: unknown[]) {
      calls.push(args);
      if (!result) throw new Error("synthetic");
      return Promise.resolve(result);
    }

    async function check(
      path: string,
      body: string | undefined,
      status: number,
      expected: ApiResponse,
      args?: unknown[],
      token: string = caller,
      error?: string,
    ) {
      const res = await app.request(prefix + path, {
        method: body === undefined ? "GET" : "POST",
        body,
        headers: {
          "authorization": token,
          "content-type": "application/json",
        },
      });
      assertEquals(res.status, status);
      assertEquals(await res.json(), expected);
      assertEquals(calls.splice(0), args ? [args] : []);
      assertEquals(
        logs.splice(0).map(([label, e]) => [label, e instanceof Error]),
        error ? [[error, false]] : [],
      );
    }

    try {
      console.error = (...args) => logs.push(args);
      service.getPrivacyTaskStatus = (...args) => reply("status", ...args);
      service.callContract = (...args) => reply("call", ...args);
      const missing = await app.request(prefix + "/privacy/tasks//status", {
        headers: { "authorization": caller },
      });
      assertEquals(missing.status, 404);
      assertEquals(calls, []);
      const task = "/privacy/tasks/t/status";
      const contract = "/contracts/call";
      const fields = { contractName: "sample", methodSignature: "read()" };
      const body = JSON.stringify(fields);
      const scope = {
        projectId: undefined,
        envId: undefined,
        appId: undefined,
        tenantId: undefined,
      };
      const defaults = {
        ...fields,
        inputParamListStr: "[]",
        outputTypes: ["string"],
        isLocalTransaction: true,
      };
      const taskArgs = ["status", "t", undefined, scope];
      const callArgs = ["call", defaults];
      await check(
        contract,
        JSON.stringify({
          ...fields,
          inputParams: null,
          outputTypes: null,
          isLocalTransaction: 0,
        }),
        200,
        success,
        callArgs,
      );
      const callLog = admin ? "Call contract error:" : "Contract call error:";
      await check(
        task + "?projectId=p&envId=e&appId=a&tenantId=n",
        undefined,
        200,
        success,
        ["status", "t", undefined, {
          projectId: "p",
          envId: "e",
          appId: "a",
          tenantId: "n",
        }],
      );
      await check(
        contract,
        JSON.stringify({
          ...fields,
          inputParams: [0, false],
          outputTypes: [],
          isLocalTransaction: false,
        }),
        200,
        success,
        ["call", {
          ...fields,
          inputParamListStr: "[0,false]",
          outputTypes: [],
          isLocalTransaction: false,
        }],
      );
      for (
        const invalid of [{ contractName: "sample" }, {
          methodSignature: "read()",
        }]
      ) {
        await check(
          contract,
          JSON.stringify(invalid),
          400,
          failure("MISSING_FIELDS", "合约名称和方法签名是必填字段"),
        );
      }
      await check(contract, "{", 500, serverError, undefined, caller, callLog);
      for (const isTask of [true, false]) {
        const path = isTask ? task : contract;
        const payload = isTask ? undefined : body;
        const args = isTask ? taskArgs : callArgs;
        await check(
          path,
          payload,
          401,
          failure("UNAUTHORIZED", "调用方未获授权"),
          undefined,
          "",
        );
        await check(
          path,
          payload,
          401,
          failure("UNAUTHORIZED", "调用方未获授权"),
          undefined,
          "invalid",
        );
        result = failure("CUSTOM", "synthetic");
        await check(path, payload, 500, result, args);
        result = { success: false };
        await check(
          path,
          payload,
          500,
          isTask
            ? admin
              ? failure("STATUS_QUERY_FAILED", "查询任务状态失败")
              : failure("TASK_STATUS_QUERY_FAILED", "任务状态查询失败")
            : failure(
              admin ? "CALL_FAILED" : "CONTRACT_CALL_FAILED",
              "智能合约调用失败",
            ),
          args,
        );
        result = null;
        await check(
          path,
          payload,
          500,
          serverError,
          args,
          caller,
          isTask
            ? admin
              ? "Get task status error:"
              : "Privacy task status query error:"
            : callLog,
        );
      }
    } finally {
      Object.assign(service, original);
      console.error = log;
    }
  });
}

Deno.test("server requires platform approval and reports only local health", async () => {
  const { createApp } = await import("../server.ts");
  const path = "/api/node/health";
  assertEquals((await createApp().request(path)).status, 401);
  const app = createApp(undefined, {
    authorizeCaller: (_, role) => role === "node",
  });
  const response = await app.request(path);
  assertEquals(response.status, 200);
  assertEquals((await response.json()).data.blockchain.connected, null);
  assertEquals(
    (await app.request("/api/admin/privacy/tasks/t/status")).status,
    401,
  );
  assertEquals(
    (await app.request("/api/auth/token", { method: "POST" })).status,
    404,
  );
});
