import { Hono, Status } from "../deps.ts";
import {
  EcoLabelService,
  LocalDeterministicSandbox,
  MemoryLedgerAdapter,
  ProductData,
  ViewerContext,
  ViewerResolver,
  ViewerRole,
} from "../eco/index.ts";

export interface EcoLabelRouterOptions {
  /** Required for every non-public operation in production. */
  viewerResolver?: ViewerResolver;
}

export function createEcoLabelRouter(
  service = new EcoLabelService(
    new LocalDeterministicSandbox(),
    new MemoryLedgerAdapter(),
  ),
  options: EcoLabelRouterOptions = {},
) {
  const router = new Hono();
  const viewer = async (
    request: Request,
    requireTrustedIdentity = false,
  ): Promise<ViewerContext> => {
    const context = options.viewerResolver
      ? await options.viewerResolver.resolve(request)
      : null;
    if (context) return context;
    if (requireTrustedIdentity) {
      throw new Error("Trusted identity is required for this operation");
    }
    return { role: "public" };
  };
  const requireRole = (context: ViewerContext, allowed: ViewerRole[]) => {
    if (!allowed.includes(context.role)) {
      throw new Error("Viewer does not have permission for this operation");
    }
  };
  const fail = (
    c: { json: (body: unknown, status?: number) => Response },
    error: unknown,
    status: number = Status.BadRequest,
  ) =>
    c.json({
      success: false,
      code: "ECO_LABEL_ERROR",
      message: error instanceof Error ? error.message : "Unknown error",
    }, status);

  router.post("/algorithms", async (c) => {
    try {
      requireRole(await viewer(c.req.raw, true), ["admin", "evaluator"]);
      return c.json({
        success: true,
        data: await service.registerAlgorithm(await c.req.json()),
      }, Status.Created);
    } catch (error) {
      return fail(c, error);
    }
  });
  router.patch("/algorithms/:id/status", async (c) => {
    try {
      requireRole(await viewer(c.req.raw, true), ["admin", "evaluator"]);
      const body = await c.req.json<
        { status: "DRAFT" | "ACTIVE" | "SUSPENDED" | "RETIRED" }
      >();
      return c.json({
        success: true,
        data: await service.setAlgorithmStatus(c.req.param("id"), body.status),
      });
    } catch (error) {
      return fail(c, error);
    }
  });
  router.get("/algorithms", async (c) => {
    try {
      return c.json({
        success: true,
        data: service.listAlgorithms(await viewer(c.req.raw, true)),
      });
    } catch (error) {
      return fail(c, error, Status.Forbidden);
    }
  });
  router.post("/evaluations", async (c) => {
    try {
      const context = await viewer(c.req.raw, true);
      requireRole(context, ["enterprise", "evaluator", "admin"]);
      const body = await c.req.json<{
        algorithmId: string;
        product: Omit<ProductData, "submittedAt">;
      }>();
      if (
        context.role === "enterprise" &&
        context.enterpriseId !== body.product.enterpriseId
      ) throw new Error("An enterprise may only submit its own product data");
      return c.json({
        success: true,
        data: await service.submitEvaluation(body.product, body.algorithmId),
      }, Status.Created);
    } catch (error) {
      return fail(c, error);
    }
  });
  router.post("/evaluations/:taskId/execute", async (c) => {
    try {
      requireRole(await viewer(c.req.raw, true), ["evaluator", "admin"]);
      return c.json({
        success: true,
        data: await service.executeTask(c.req.param("taskId")),
      });
    } catch (error) {
      return fail(c, error);
    }
  });
  router.get("/evaluations/:taskId", async (c) => {
    try {
      return c.json({
        success: true,
        data: service.getTask(
          c.req.param("taskId"),
          await viewer(c.req.raw, true),
        ),
      });
    } catch (error) {
      return fail(c, error, Status.Forbidden);
    }
  });
  router.get("/evaluations", async (c) => {
    try {
      return c.json({
        success: true,
        data: service.listTasks(await viewer(c.req.raw, true)),
      });
    } catch (error) {
      return fail(c, error, Status.Forbidden);
    }
  });
  router.post("/evaluations/:taskId/issue", async (c) => {
    try {
      requireRole(await viewer(c.req.raw, true), ["evaluator", "admin"]);
      const body = await c.req.json<{ expiresAt?: string }>().catch(() =>
        ({}) as { expiresAt?: string }
      );
      return c.json({
        success: true,
        data: await service.issueLabel(c.req.param("taskId"), body.expiresAt),
      }, Status.Created);
    } catch (error) {
      return fail(c, error);
    }
  });
  router.post("/labels/:labelId/revoke", async (c) => {
    try {
      requireRole(await viewer(c.req.raw, true), ["evaluator", "admin"]);
      const body = await c.req.json<{ reason: string }>();
      return c.json({
        success: true,
        data: await service.revokeLabel(c.req.param("labelId"), body.reason),
      });
    } catch (error) {
      return fail(c, error);
    }
  });
  router.post("/labels/:labelId/reconcile", async (c) => {
    try {
      requireRole(await viewer(c.req.raw, true), ["evaluator", "admin"]);
      return c.json({
        success: true,
        data: await service.reconcileLabelLedger(c.req.param("labelId")),
      });
    } catch (error) {
      return fail(c, error);
    }
  });
  router.get("/labels/:labelId", async (c) => {
    try {
      return c.json({
        success: true,
        data: await service.getLabel(
          c.req.param("labelId"),
          await viewer(c.req.raw),
        ),
      });
    } catch (error) {
      return fail(c, error, Status.Forbidden);
    }
  });
  router.get("/labels", async (c) => {
    try {
      return c.json({
        success: true,
        data: await service.listLabels(await viewer(c.req.raw, true)),
      });
    } catch (error) {
      return fail(c, error, Status.Forbidden);
    }
  });
  router.get("/verify/:labelId", async (c) => {
    try {
      return c.json({
        success: true,
        data: await service.verify(c.req.param("labelId")),
      });
    } catch (error) {
      return fail(c, error, Status.NotFound);
    }
  });
  return router;
}

function escapeHtml(value: unknown): string {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** Public QR landing page. It only consumes the public projection from the service. */
export function createEcoVerificationPage(service: EcoLabelService) {
  const router = new Hono();
  const page = (content: string, title = "生态设计数字标识验证") => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{margin:0;color:#202928;background:#fff;font:16px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:640px;margin:auto;padding:clamp(20px,5vw,48px) 20px}
header,small,footer,dt{color:#52605f;font-size:14px}
header{padding-bottom:12px;border-bottom:2px solid #1e6653}
h1{font-size:20px;margin:20px 0 12px}
h2{font-size:16px;margin:24px 0 4px}
p,dl,ul{margin:0}
small{display:block;font-variant-numeric:tabular-nums}
ul{list-style:none;padding:0}
li,.status{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:8px 0;border-bottom:1px solid #d7dfdd}
.status strong{text-align:right;min-width:0}
.status span{flex:none}
strong,summary{color:#1e6653}
.warn{color:#884900}
.bad{color:#a12b23}
details{margin:16px 0;border-block:1px solid #c7d2d0}
summary{cursor:pointer;padding:12px 0;font-weight:600}
summary:hover{background:#f1f6f4}
summary:focus-visible{outline:3px solid #1e6653;outline-offset:4px}
details dl{padding-top:16px}
dd{margin:0 0 12px;font:14px/1.6 ui-monospace,monospace}
</style></head><body><main>
<header>生态设计数字标识查验</header>
${content}
</main></body></html>`;
  router.get("/:labelId", async (c) => {
    try {
      const data = await service.verify(c.req.param("labelId"));
      const statusText = {
        PENDING_CHAIN: "等待上链确认",
        ACTIVE: "已启用",
        PENDING_REVOCATION: "撤销待确认",
        REVOKED: "已撤销",
        EXPIRED: "已过期",
        SUSPENDED: "已暂停",
        CHAIN_FAILED: "上链失败",
      }[data.status];
      const statusTone = data.status === "ACTIVE"
        ? ""
        : data.status.startsWith("PENDING") ? "warn" : "bad";
      const checkNames = {
        inputCommitment: "输入数据摘要",
        algorithmCommitment: "算法摘要",
        resultCommitment: "结果摘要",
        evidenceHashConsistent: "证据一致性",
        ledgerConfirmed: "链上确认",
      };
      const checks = Object.entries(data.verification).map(([name, valid]) => {
        const label = checkNames[name as keyof typeof checkNames] ?? name;
        const result = name === "ledgerConfirmed"
          ? valid ? "已确认" : "未确认"
          : valid ? "通过" : "未通过";
        const tone = valid ? "" : name === "ledgerConfirmed" ? "warn" : "bad";
        return `<li><span>${escapeHtml(label)}</span><strong class="${tone}">${result}</strong></li>`;
      }).join("");
      const ledgerExplanation = data.ledger.network === "local-memory-ledger"
        ? "本地演示记录（非真实上链）"
        : data.ledger.status === "PENDING"
        ? "链上提交待确认"
        : data.ledger.status === "FAILED"
        ? "链上执行失败"
        : "链上存证已确认";
      const ledgerTone = data.ledger.status === "FAILED"
        ? "bad"
        : data.verification.ledgerConfirmed ? "" : "warn";
      return c.html(page(`
<h1>${escapeHtml(data.productName)}</h1>
<div class="status"><span>标识状态</span><strong class="${statusTone}">${escapeHtml(statusText)}<small>${escapeHtml(data.status)}</small></strong></div>
<div class="status"><span>存证状态</span><strong class="${ledgerTone}">${escapeHtml(ledgerExplanation)}</strong></div>
<h2>完整性校验及链上确认</h2>
<small>算法版本 · ${escapeHtml(data.algorithm.name)} · ${escapeHtml(data.algorithm.version)}</small>
<ul>${checks}</ul>
<details><summary>核对沙箱证明与链上存证</summary>
<dl>
<dt>沙箱类型</dt><dd>${escapeHtml(data.sandbox.sandboxType)}</dd>
<dt>证据摘要</dt><dd>${escapeHtml(data.sandbox.evidenceHash)}</dd>
<dt>网络</dt><dd>${escapeHtml(data.ledger.network)}</dd>
<dt>合约</dt><dd>${escapeHtml(data.ledger.contract)}</dd>
<dt>交易编号</dt><dd>${escapeHtml(data.ledger.transactionId)}</dd>
<dt>存证状态码</dt><dd>${escapeHtml(data.ledger.status)}</dd>
</dl></details>
<footer>请核对产品名称和标识状态。链上确认仅涉及摘要存证，不代表标识当前有效。本页不展示企业原始数据。</footer>`));
    } catch (error) {
      return c.html(
        page(`<h1 class="bad">未找到标识</h1>
<p>${escapeHtml(error instanceof Error ? error.message : "Not found")}</p>
<p>请核对查验地址，或重新扫描产品上的二维码。</p>`, "未找到标识"),
        Status.NotFound,
      );
    }
  });
  return router;
}
