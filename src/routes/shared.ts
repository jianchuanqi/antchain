import {
  type ApiResponse,
  type Context,
  type Handler,
  Status,
} from "../deps.ts";
import { BlockchainService } from "../services/blockchain.ts";

function serviceResponse(
  c: Context,
  result: ApiResponse,
  code: string,
  message: string,
) {
  if (result.success) {
    return c.json({ success: true, data: result.data });
  }
  return c.json({
    success: false,
    code: result.code || code,
    message: result.message || message,
  }, Status.InternalServerError);
}

export function taskStatus(
  code: string,
  message: string,
  log: string,
): Handler {
  return async (c) => {
    try {
      const taskId = c.req.param("taskId");
      const token = c.req.header("x-antchain-token") || "";

      if (!taskId) {
        return c.json({
          success: false,
          code: "MISSING_TASK_ID",
          message: "缺少任务ID",
        }, Status.BadRequest);
      }

      // 未提供查询范围时，由 TCS 服务使用默认配置。
      const result = await BlockchainService.getPrivacyTaskStatus(
        taskId,
        token,
        {
          projectId: c.req.query("projectId"),
          envId: c.req.query("envId"),
          appId: c.req.query("appId"),
          tenantId: c.req.query("tenantId"),
        },
      );

      return serviceResponse(c, result, code, message);
    } catch (error) {
      console.error(log, error);
      return c.json({
        success: false,
        code: "SERVER_ERROR",
        message: "服务器处理请求时发生错误",
      }, Status.InternalServerError);
    }
  };
}

export function callContract(code: string, log: string): Handler {
  return async (c) => {
    try {
      const body = await c.req.json();
      const token = c.req.header("x-antchain-token") || "";

      // 验证必要字段
      if (!body.contractName || !body.methodSignature) {
        return c.json({
          success: false,
          code: "MISSING_FIELDS",
          message: "合约名称和方法签名是必填字段",
        }, Status.BadRequest);
      }

      const callParams = {
        contractName: body.contractName,
        methodSignature: body.methodSignature,
        inputParamListStr: body.inputParams
          ? JSON.stringify(body.inputParams)
          : "[]",
        outputTypes: body.outputTypes || ["string"],
        isLocalTransaction: body.isLocalTransaction !== false,
      };

      // 调用区块链服务执行合约方法
      const result = await BlockchainService.callContract(callParams, token);

      return serviceResponse(c, result, code, "智能合约调用失败");
    } catch (error) {
      console.error(log, error);
      return c.json({
        success: false,
        code: "SERVER_ERROR",
        message: "服务器处理请求时发生错误",
      }, Status.InternalServerError);
    }
  };
}
