import type { MiddlewareHandler } from "../deps.ts";

export type AuthorizeCaller = (
  request: Request,
  scope: "admin" | "node",
) => boolean | Promise<boolean>;

export function authMiddleware(
  scope: "admin" | "node",
  authorize?: AuthorizeCaller,
): MiddlewareHandler {
  return async (c, next) => {
    let allowed = false;
    try {
      allowed = (await authorize?.(c.req.raw, scope)) === true;
    } catch {
      // A failed identity check cannot authorize a service operation.
    }
    if (!allowed) {
      return c.json({
        success: false,
        code: "UNAUTHORIZED",
        message: "调用方未获授权",
      }, 401);
    }
    await next();
  };
}
