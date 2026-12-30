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
      const raw = await c.req.arrayBuffer();
      let body: unknown;
      try {
        body = raw.byteLength === 0 ? {} : JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(raw),
        );
      } catch {
        throw new Error("Invalid issuance request");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new Error("Invalid issuance request");
      }
      const expiresAt = "expiresAt" in body ? body.expiresAt : undefined;
      if (expiresAt !== undefined && typeof expiresAt !== "string") {
        throw new Error(
          "expiresAt must be a valid time later than the issuance time",
        );
      }
      return c.json({
        success: true,
        data: await service.issueLabel(c.req.param("taskId"), expiresAt),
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
body {
  margin:0; background:#fff; color:#1d1d1f; overflow-wrap:anywhere;
  font:1.0625rem/1.5 -apple-system,BlinkMacSystemFont,system-ui,"PingFang SC",sans-serif;
  font-variant-numeric:tabular-nums;
}
main {max-width:44rem; margin:auto; padding:clamp(24px,5vw,56px) 20px}
header,small,footer,dt,.note {color:#606067; font-size:.875rem}
h1,h2,strong,summary {font-weight:600}
h1 {font-size:clamp(1.625rem,4vw,2rem); line-height:1.25; margin:8px 0 24px}
h2 {font-size:1.25rem; margin:32px 0 4px}
p {margin:8px 0}
.overview {
  display:grid; grid-template-columns:1fr 1fr; gap:16px;
  padding:20px; background:#f5f5f7; border-radius:12px;
}
.status + .status {border-left:1px solid #d2d2d7; padding-left:20px}
.status span,small {display:block; color:#606067; font-size:.875rem}
.status strong {display:block; margin-top:4px; font-size:1.1875rem}
.note {grid-column:1/-1; margin:0}
strong {color:#18613c}
.warn {color:#864600}
.bad {color:#aa2424}
ul {list-style:none; margin:12px 0 20px; padding:0}
li {display:flex; justify-content:space-between; gap:16px; padding:10px 0}
li + li {border-top:1px solid #d2d2d7}
summary {padding:12px 16px; border-radius:10px; color:#660874; background:#f4edf6; cursor:pointer}
summary:hover {background:#eee0f1}
summary:focus-visible {outline:3px solid #660874; outline-offset:4px}
dl {margin:24px 0 0}
dd {margin:4px 0 16px; font:.9375rem/1.5 ui-monospace,monospace}
footer {margin-top:24px}
::selection {background:#660874; color:white}
@media (max-width:38rem) {
  .overview {grid-template-columns:1fr; padding:16px; gap:12px}
  .status + .status {border:0; border-top:1px solid #d2d2d7; padding:12px 0 0}
}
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
      const local = data.ledger.network === "local-memory-ledger";
      let ledgerExplanation: string;
      if (data.ledger.status === "FAILED") {
        // Only issuance and revocation write this service's label anchor.
        // A failed revocation preserves the original issuance time and status.
        if (local) {
          ledgerExplanation = "本地演示存证失败（非真实上链）";
        } else if (data.status === "CHAIN_FAILED" && !data.issuedAt) {
          ledgerExplanation = "签发失败";
        } else if (
          (data.status === "ACTIVE" || data.status === "EXPIRED") &&
          data.issuedAt && Number.isFinite(Date.parse(data.issuedAt))
        ) {
          ledgerExplanation = "撤销失败";
        } else {
          ledgerExplanation = "存证失败，操作类型不明";
        }
      } else {
        ledgerExplanation = local
          ? "本地演示记录（非真实上链）"
          : data.ledger.status === "PENDING"
          ? "链上提交待确认"
          : "链上存证已确认";
      }
      const ledgerTone = data.ledger.status === "FAILED"
        ? "bad"
        : data.verification.ledgerConfirmed ? "" : "warn";
      return c.html(page(`
<h1>${escapeHtml(data.productName)}</h1>
<div class="overview">
<div class="status"><span>当前标识状态</span><strong class="${statusTone}">${escapeHtml(statusText)}</strong><small>${escapeHtml(data.status)}</small></div>
<div class="status"><span>本次存证结果</span><strong class="${ledgerTone}">${escapeHtml(ledgerExplanation)}</strong></div>
<p class="note">请核对产品名称。摘要上链不代表标识当前有效。</p>
</div>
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
<footer>本页不展示企业原始数据。</footer>`));
    } catch (error) {
      return c.html(
        page(`<h1 class="bad">未找到标识</h1>
<p>请核对查验地址，或重新扫描产品上的二维码。</p>
<p class="note">${escapeHtml(error instanceof Error ? error.message : "Not found")}</p>`, "未找到标识"),
        Status.NotFound,
      );
    }
  });
  return router;
}
