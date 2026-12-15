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
    const app = new Hono();
    const prefix = "/api/" + role;
    app.use(prefix + "/*", authMiddleware);
    app.route(prefix, router);
    const admin = role === "admin";
    const original = {
      getAuthToken: service.getAuthToken,
      validateToken: service.validateToken,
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
    let fallback: string | null = null;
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
      token = "fake",
      error?: string,
    ) {
      const res = await app.request(prefix + path, {
        method: body === undefined ? "GET" : "POST",
        body,
        headers: {
          "x-antchain-token": token,
          "content-type": "application/json",
        },
      });
      assertEquals(res.status, status);
      assertEquals(await res.json(), expected);
      assertEquals(calls.splice(0), args ? [args] : []);
      assertEquals(
        logs.splice(0).map(([label, e]) => [label, e instanceof Error]),
        error ? [[error, true]] : [],
      );
    }

    try {
      console.error = (...args) => logs.push(args);
      service.getAuthToken = () => Promise.resolve(fallback);
      service.validateToken = (token) => Promise.resolve(token !== "invalid");
      service.getPrivacyTaskStatus = (...args) => reply("status", ...args);
      service.callContract = (...args) => reply("call", ...args);
      const missing = await app.request(prefix + "/privacy/tasks//status", {
        headers: { "x-antchain-token": "fake" },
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
      const taskArgs = ["status", "t", "fake", scope];
      const callArgs = ["call", defaults, "fake"];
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
        ["status", "t", "fake", {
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
        }, "fake"],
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
      await check(contract, "{", 500, serverError, undefined, "fake", callLog);
      for (const isTask of [true, false]) {
        const path = isTask ? task : contract;
        const payload = isTask ? undefined : body;
        const args = isTask ? taskArgs : callArgs;
        fallback = null;
        await check(
          path,
          payload,
          401,
          failure("UNAUTHORIZED", "认证失败，无法获取访问令牌"),
          undefined,
          "",
        );
        await check(
          path,
          payload,
          401,
          failure("INVALID_TOKEN", "认证令牌无效或已过期"),
          undefined,
          "invalid",
        );
        fallback = "fake-fallback";
        result = success;
        await check(
          path,
          payload,
          200,
          success,
          isTask ? ["status", "t", "", scope] : ["call", defaults, ""],
          "",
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
          "fake",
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
