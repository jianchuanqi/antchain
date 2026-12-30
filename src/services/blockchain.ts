import { blockchain } from "../core/blockchain/index.ts";
import { TcsPrivacy } from "../core/tcs/index.ts";
import { tcsConfig } from "../config/tcs.ts";
import { ApiResponse } from "../deps.ts";
import {
  ContractDeployParams,
  ContractMethodParams,
  DataQueryParams,
  PrivacyComputeParams,
} from "../core/blockchain/index.ts";

/**
 * 区块链业务服务
 * 提供基于core功能的高级业务接口
 */
export class BlockchainService {
  private static tcsPrivacy = new TcsPrivacy();
  /**
   * 获取认证token
   * @param refresh 是否强制刷新token
   * @returns token字符串
   */
  static async getAuthToken(refresh = false): Promise<string | null> {
    return await blockchain.auth.getToken(refresh);
  }

  /**
   * 存储数据到区块链
   * @param data 要存储的数据
   * @param token 认证token（可选）
   * @returns 存储结果
   */
  static async storeData(data: string, token?: string): Promise<ApiResponse> {
    try {
      const result = await blockchain.data.depositData({ data: data }, token);
      return result;
    } catch (error) {
      console.error("Data storage error:");
      return {
        success: false,
        message: "Failed to store data",
        code: "STORAGE_ERROR",
      };
    }
  }

  /**
   * 查询区块链数据
   * @param params 查询参数
   * @param token 认证token（可选）
   * @returns 查询结果
   */
  static async queryData(
    params: DataQueryParams,
    token?: string,
  ): Promise<ApiResponse> {
    try {
      const result = await blockchain.data.queryData(params, token);
      return result;
    } catch (error) {
      console.error("Data query error:");
      return {
        success: false,
        message: "Failed to query data",
        code: "QUERY_ERROR",
      };
    }
  }

  /**
   * 查询交易状态
   * @param txHash 交易哈希
   * @param token 认证token（可选）
   * @returns 交易状态
   */
  static async getTransactionStatus(
    txHash: string,
    token?: string,
  ): Promise<ApiResponse> {
    try {
      const result = await blockchain.data.queryReceipt(txHash, token);
      return result;
    } catch (error) {
      console.error("Transaction query error:");
      return {
        success: false,
        message: "Failed to query transaction",
        code: "TX_QUERY_ERROR",
      };
    }
  }

  /**
   * 调用智能合约方法
   * @param params 合约调用参数
   * @param token 认证token（可选）
   * @returns 调用结果
   */
  static async callContract(
    params: ContractMethodParams,
    token?: string,
  ): Promise<ApiResponse> {
    try {
      const result = await blockchain.contract.callMethod(params, token);
      return result;
    } catch (error) {
      console.error("Contract call error:");
      return {
        success: false,
        message: "Failed to call contract",
        code: "CONTRACT_ERROR",
      };
    }
  }

  /**
   * 部署智能合约
   * @param params 合约部署参数
   * @param token 认证token（可选）
   * @returns 部署结果
   */
  static async deployContract(
    params: ContractDeployParams,
    token?: string,
  ): Promise<ApiResponse> {
    try {
      const result = await blockchain.contract.deployContract(params, token);
      return result;
    } catch (error) {
      console.error("Contract deployment error:");
      return {
        success: false,
        message: "Failed to deploy contract",
        code: "DEPLOY_ERROR",
      };
    }
  }

  /**
   * 创建隐私计算任务
   * @param params 隐私计算参数
   * @param token 认证token（可选）
   * @returns 创建结果
   */
  static async createPrivacyTask(
    params: PrivacyComputeParams & {
      projectId?: string;
      envId?: string;
      appId?: string;
      tenantId?: string;
    },
    _token?: string,
  ): Promise<ApiResponse> {
    try {
      return await BlockchainService.tcsPrivacy.createPrivacyInstance({
        projectId: params.projectId,
        envId: params.envId,
        appId: params.appId,
        tenantId: params.tenantId,
      });
    } catch (error) {
      console.error("Privacy task creation error:");
      return {
        success: false,
        message: "Failed to create TCS privacy instance",
        code: "TCS_PRIVACY_ERROR",
      };
    }
  }

  /**
   * 创建并等待TCS隐私计算实例产出结果
   */
  static async runPrivacyTask(params: {
    projectId?: string;
    envId?: string;
    appId?: string;
    tenantId?: string;
  }): Promise<ApiResponse> {
    return await BlockchainService.tcsPrivacy.runPrivacyInstanceToResult(
      params,
    );
  }

  /**
   * 推送数据到隐私计算任务
   * @param taskId 任务ID
   * @param data 要推送的数据
   * @param token 认证token（可选）
   * @returns 推送结果
   */
  static pushPrivacyData(
    _taskId: string,
    _data: unknown,
    _token?: string,
  ): Promise<ApiResponse> {
    try {
      return Promise.resolve({
        success: false,
        code: "TCS_PRIVACY_DATA_PUSH_UNSUPPORTED",
        message:
          "TCS privacy instances use authorized platform datasets; direct data push is a legacy /privacy/task operation and is not supported.",
      });
    } catch (error) {
      console.error("Privacy data push error:");
      return Promise.resolve({
        success: false,
        message: "Failed to push privacy data",
        code: "PRIVACY_PUSH_ERROR",
      });
    }
  }

  /**
   * 查询隐私计算任务状态
   * @param taskId 任务ID
   * @param token 认证token（可选）
   * @returns 任务状态
   */
  static async getPrivacyTaskStatus(taskId: string, _token?: string, scope: {
    projectId?: string;
    envId?: string;
    appId?: string;
    tenantId?: string;
  } = {}): Promise<ApiResponse> {
    try {
      return await BlockchainService.tcsPrivacy.queryPrivacyInstance({
        projectId: scope.projectId || tcsConfig.defaultProjectId,
        envId: scope.envId || tcsConfig.defaultEnvId,
        appId: scope.appId || tcsConfig.defaultAppId,
        instanceId: taskId,
      }, scope.tenantId);
    } catch (error) {
      console.error("Privacy task status query error:");
      return {
        success: false,
        message: "Failed to query task status",
        code: "PRIVACY_STATUS_ERROR",
      };
    }
  }

  /**
   * 获取隐私计算结果
   * @param taskId 任务ID
   * @param token 认证token（可选）
   * @returns 计算结果
   */
  static async getPrivacyResult(taskId: string, _token?: string, scope: {
    projectId?: string;
    envId?: string;
    appId?: string;
    tenantId?: string;
  } = {}): Promise<ApiResponse> {
    try {
      return await BlockchainService.tcsPrivacy.queryPrivacyResults({
        projectId: scope.projectId || tcsConfig.defaultProjectId,
        envId: scope.envId || tcsConfig.defaultEnvId,
        appId: scope.appId || tcsConfig.defaultAppId,
        instanceId: taskId,
      }, scope.tenantId);
    } catch (error) {
      console.error("Privacy result query error:");
      return {
        success: false,
        message: "Failed to get privacy result",
        code: "PRIVACY_RESULT_ERROR",
      };
    }
  }

  /**
   * 取消隐私计算任务
   * @param taskId 任务ID
   * @param reason 取消原因
   * @param token 认证token（可选）
   * @returns 取消结果
   */
  static cancelPrivacyTask(
    _taskId: string,
    _reason: string,
    _token?: string,
  ): Promise<ApiResponse> {
    try {
      return Promise.resolve({
        success: false,
        code: "TCS_PRIVACY_CANCEL_UNIMPLEMENTED",
        message:
          "TCS cancel must call the platform instance stop workflow; legacy /privacy/task cancel is not used.",
      });
    } catch (error) {
      console.error("Privacy task cancellation error:");
      return Promise.resolve({
        success: false,
        message: "Failed to cancel privacy task",
        code: "PRIVACY_CANCEL_ERROR",
      });
    }
  }
}
