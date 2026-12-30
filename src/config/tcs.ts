import { load } from "std/dotenv/mod.ts";

const envConfig = await load();

const getConfig = (key: string, defaultValue = ""): string => {
  const envValue = Deno.env.get(key);
  if (envValue !== undefined) {
    return envValue;
  }
  return envConfig[key] !== undefined ? envConfig[key] : defaultValue;
};

export interface TcsConfig {
  restUrl: string;
  isvAk: string;
  isvSk: string;
  tenantId: string;
  authenticationType: "isv";
  authenticationVersion: "1.0";
  signatureMethod: "SHA256_HMAC";
  defaultProjectId: string;
  defaultEnvId: string;
  defaultAppId: string;
  pollIntervalMs: number;
  pollTimeoutMs: number;
}

const restUrl = getConfig("TCS_REST_URL");
export const tcsNode = restUrl ? [restUrl] : [];

export const tcsConfig: TcsConfig = {
  restUrl,
  isvAk: getConfig("ISV_APIAUTH_AK"),
  isvSk: getConfig("ISV_APIAUTH_SK"),
  tenantId: getConfig("TCS_TENANT_ID"),
  authenticationType: "isv",
  authenticationVersion: "1.0",
  signatureMethod: "SHA256_HMAC",
  defaultProjectId: getConfig("TCS_PROJECT_ID"),
  defaultEnvId: getConfig("TCS_ENV_ID"),
  defaultAppId: getConfig("TCS_APP_ID"),
  pollIntervalMs: Number(getConfig("TCS_POLL_INTERVAL_MS", "5000")),
  pollTimeoutMs: Number(getConfig("TCS_POLL_TIMEOUT_MS", "600000")),
};
