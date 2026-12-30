import { assert, assertEquals, assertRejects } from "@std/assert";
import { createLegacyAntChainReceiptNormalizer } from "./adapters/antchain-legacy-receipt.ts";
import { AntChainLedgerAdapter } from "./adapters/antchain.ts";
import { issuanceStatus } from "./time.ts";
import { createApp } from "../server.ts";
import {
  DevHeaderViewerResolver,
  EcoLabelService,
  LedgerAnchor,
  LocalDeterministicSandbox,
  MemoryLedgerAdapter,
} from "./index.ts";

class ConfirmingLedger extends MemoryLedgerAdapter {
  override reconcile(anchor: LedgerAnchor): Promise<LedgerAnchor> {
    return Promise.resolve({
      ...anchor,
      transactionId: "f".repeat(64),
      network: "AntChain-test",
      status: "CONFIRMED",
      blockHeight: 99,
      finalizedAt: anchor.anchoredAt,
    });
  }
}

const algorithm = {
  id: "eco-v1",
  version: "1.0.0",
  name: "产品生态设计",
  metrics: [
    {
      id: "recycled",
      name: "再生材料占比",
      inputKey: "recycledRate",
      weight: 0.6,
      min: 0,
      max: 100,
      direction: "HIGHER_IS_BETTER" as const,
    },
    {
      id: "energy",
      name: "单位能耗",
      inputKey: "energy",
      weight: 0.4,
      min: 0,
      max: 100,
      direction: "LOWER_IS_BETTER" as const,
    },
  ],
};
const product = {
  productId: "P-01",
  productName: "可循环水杯",
  enterpriseId: "enterprise-a",
  attributes: { recycledRate: 90, energy: 20 },
  sensitiveFields: ["energy"],
};

async function issuedService(ledger = new MemoryLedgerAdapter()): Promise<
  { service: EcoLabelService; labelId: string }
> {
  const service = new EcoLabelService(
    new LocalDeterministicSandbox(),
    ledger,
    "https://verify.example",
  );
  await service.registerAlgorithm(algorithm);
  await service.setAlgorithmStatus(algorithm.id, "ACTIVE");
  const task = await service.submitEvaluation(product, algorithm.id);
  await service.executeTask(task.id);
  const label = await service.issueLabel(task.id);
  return { service, labelId: label.id };
}

Deno.test("weighted calculation creates reproducible commitments and no raw data in public view", async () => {
  const { service, labelId } = await issuedService();
  const publicView = await service.verify(labelId);
  assert(!("level" in publicView));
  assert(!("score" in publicView));
  assertEquals(publicView.status, "PENDING_CHAIN");
  assert(publicView.verification.inputCommitment);
  assert(publicView.verification.evidenceHashConsistent);
  assertEquals(publicView.verification.ledgerConfirmed, false);
  assertEquals(publicView.ledger.status, "PENDING");
  assert(!JSON.stringify(publicView).includes("recycledRate"));
  assert(!JSON.stringify(publicView).includes('energy":20'));
  assert(publicView.qrPayload.includes(publicView.verifyUrl));
});

Deno.test("each local execution has its own instance ID, independent of the task", async () => {
  const sandbox = new LocalDeterministicSandbox();
  const service = new EcoLabelService(sandbox, new MemoryLedgerAdapter());
  await service.registerAlgorithm(algorithm);
  const active = await service.setAlgorithmStatus(algorithm.id, "ACTIVE");
  const task = await service.submitEvaluation(product, algorithm.id);
  const request = { taskId: task.id, product: task.product, algorithm: active };
  const first = await sandbox.execute(request);
  const second = await sandbox.execute(request);
  assertEquals(first.result, second.result);
  for (const { evidence } of [first, second]) {
    assertEquals(evidence.taskId, task.id);
    assert(
      /^local-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        .test(evidence.sandboxInstanceId),
    );
    assert(!evidence.sandboxInstanceId.includes(task.id));
  }
  assert(
    first.evidence.sandboxInstanceId !== second.evidence.sandboxInstanceId,
  );
});

Deno.test("public checks and retries reuse evidence without exposing the local task ID", async () => {
  const { service, complete } = await issuanceFixture(
    new ConfirmingLedger(),
  );
  const id = await complete();
  const task = await service.executeTask(id);
  assert(task.evidence);
  const saved = structuredClone(task.evidence);
  const label = await service.issueLabel(id);
  assertEquals((await service.issueLabel(id)).id, label.id);
  const app = createApp(service);
  for (const state of ["PENDING_CHAIN", "ACTIVE"]) {
    if (state === "ACTIVE") await service.reconcileLabelLedger(label.id);
    for (const route of ["verify", "labels"]) {
      const response = await app.request(`/api/eco/${route}/${label.id}`);
      assertEquals(response.status, 200);
      const { data } = await response.json();
      assertEquals(data.status, state);
      assertEquals(data.sandbox.sandboxInstanceId, saved.sandboxInstanceId);
      assertEquals(data.sandbox.evidenceHash, saved.evidenceHash);
      assert(data.verification.evidenceHashConsistent);
      assert(!JSON.stringify(data).includes(id));
    }
  }
  assertEquals((await service.executeTask(id)).evidence, saved);
  assertEquals((await app.request(`/api/eco/evaluations/${id}`)).status, 403);
});

Deno.test("a label is not active until the ledger receipt is final", async () => {
  const service = new EcoLabelService(
    new LocalDeterministicSandbox(),
    new ConfirmingLedger(),
  );
  await service.registerAlgorithm(algorithm);
  await service.setAlgorithmStatus(algorithm.id, "ACTIVE");
  const task = await service.submitEvaluation(product, algorithm.id);
  await service.executeTask(task.id);
  const submitted = await service.issueLabel(task.id);
  assertEquals(submitted.status, "PENDING_CHAIN");
  assertEquals(submitted.issuedAt, undefined);
  const reconciled = await service.reconcileLabelLedger(submitted.id);
  assertEquals(reconciled.status, "ACTIVE");
  assertEquals(reconciled.issuedAt, submitted.ledgerAnchor.anchoredAt);
  assertEquals(reconciled.ledgerAnchor.status, "CONFIRMED");
});

Deno.test("enterprise data is isolated from other enterprises", async () => {
  const { service, labelId } = await issuedService();
  await assertRejects(
    () =>
      service.getLabel(labelId, {
        role: "enterprise",
        enterpriseId: "enterprise-b",
      }),
    Error,
    "not permitted",
  );
  const own = await service.getLabel(labelId, {
    role: "enterprise",
    enterpriseId: "enterprise-a",
  }) as { product: typeof product };
  assertEquals(own.product.attributes.energy, 20);
});

Deno.test("partner access requires an explicit enterprise scope", async () => {
  const { service, labelId } = await issuedService();
  await assertRejects(
    () => service.getLabel(labelId, { role: "partner" }),
    Error,
    "not permitted",
  );
  const partner = await service.getLabel(labelId, {
    role: "partner",
    authorizedEnterpriseIds: ["enterprise-a"],
  }) as { metricResults?: unknown[]; product?: unknown; score?: number };
  assertEquals(partner.metricResults, undefined);
  assertEquals(partner.product, undefined);
  assertEquals(partner.score, undefined);
});

Deno.test("label expiry must be a valid future time", async () => {
  const { service } = await issuedService();
  const secondTask = await service.submitEvaluation(
    { ...product, productId: "P-02" },
    algorithm.id,
  );
  await service.executeTask(secondTask.id);
  await assertRejects(
    () => service.issueLabel(secondTask.id, "not-a-date"),
    Error,
    "expiresAt",
  );
  await assertRejects(
    () => service.issueLabel(secondTask.id, "2000-01-01T00:00:00.000Z"),
    Error,
    "expiresAt",
  );
});

Deno.test("algorithm status and metric direction are validated at runtime", async () => {
  const service = new EcoLabelService(
    new LocalDeterministicSandbox(),
    new MemoryLedgerAdapter(),
  );
  await assertRejects(
    () =>
      service.registerAlgorithm({
        ...algorithm,
        id: "invalid-direction",
        metrics: [{ ...algorithm.metrics[0], direction: "SIDEWAYS" as never }],
      }),
    Error,
    "direction",
  );
  await service.registerAlgorithm({ ...algorithm, id: "runtime-status" });
  await assertRejects(
    () => service.setAlgorithmStatus("runtime-status", "ENABLED" as never),
    Error,
    "Invalid algorithm status",
  );
});

Deno.test("an algorithm suspended after execution cannot issue a label", async () => {
  const service = new EcoLabelService(
    new LocalDeterministicSandbox(),
    new MemoryLedgerAdapter(),
  );
  await service.registerAlgorithm({ ...algorithm, id: "pause-before-issue" });
  await service.setAlgorithmStatus("pause-before-issue", "ACTIVE");
  const task = await service.submitEvaluation(product, "pause-before-issue");
  await service.executeTask(task.id);
  await service.setAlgorithmStatus("pause-before-issue", "SUSPENDED");
  await assertRejects(
    () => service.issueLabel(task.id),
    Error,
    "not active",
  );
});

Deno.test("API rejects self-reported roles when no trusted resolver is installed", async () => {
  const app = createApp();
  const response = await app.fetch(
    new Request("http://test.local/api/eco/algorithms", {
      method: "POST",
      headers: { "content-type": "application/json", "x-viewer-role": "admin" },
      body: JSON.stringify(algorithm),
    }),
  );
  assertEquals(response.status, 400);
  assert((await response.text()).includes("Trusted identity"));
});

Deno.test("API workflow and public verification page work without AntChain or TCS", async () => {
  const service = new EcoLabelService(
    new LocalDeterministicSandbox(),
    new MemoryLedgerAdapter(),
    "http://test.local",
  );
  const app = createApp(service, {
    viewerResolver: new DevHeaderViewerResolver(),
  });
  const request = (
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.fetch(
      new Request(`http://test.local${path}`, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json", ...headers },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  const admin = { "x-viewer-role": "admin" };
  assertEquals(
    (await request("/api/eco/algorithms", algorithm, admin)).status,
    201,
  );
  const statusResponse = await app.fetch(
    new Request("http://test.local/api/eco/algorithms/eco-v1/status", {
      method: "PATCH",
      headers: { "content-type": "application/json", ...admin },
      body: JSON.stringify({ status: "ACTIVE" }),
    }),
  );
  assertEquals(statusResponse.status, 200);
  const submitted = await request("/api/eco/evaluations", {
    algorithmId: algorithm.id,
    product,
  }, { "x-viewer-role": "enterprise", "x-enterprise-id": "enterprise-a" });
  const taskId = (await submitted.json() as { data: { id: string } }).data.id;
  assertEquals(
    (await request(`/api/eco/evaluations/${taskId}/execute`, {}, admin)).status,
    200,
  );
  const issued = await request(
    `/api/eco/evaluations/${taskId}/issue`,
    {},
    admin,
  );
  const labelId = (await issued.json() as { data: { id: string } }).data.id;
  const verify = await request(`/api/eco/verify/${labelId}`);
  assertEquals(verify.status, 200);
  const html = await app.fetch(
    new Request(`http://test.local/verify/${labelId}`),
  );
  assertEquals(html.status, 200);
  const htmlText = await html.text();
  assert(htmlText.includes("本地演示记录"));
  assert(!htmlText.includes("等级 / 分数"));
});

Deno.test("list APIs are role filtered and never expose product attributes", async () => {
  const { service, labelId } = await issuedService();
  const app = createApp(service, {
    viewerResolver: new DevHeaderViewerResolver(),
  });
  const fetchList = (path: string, headers: Record<string, string>) =>
    app.fetch(new Request(`http://test.local${path}`, { headers }));
  const enterpriseHeaders = {
    "x-viewer-role": "enterprise",
    "x-enterprise-id": "enterprise-a",
  };
  const taskList = await fetchList("/api/eco/evaluations", enterpriseHeaders);
  assertEquals(taskList.status, 200);
  const taskText = await taskList.text();
  assert(!taskText.includes("recycledRate"));
  assert(!taskText.includes('"energy":20'));
  const partnerTaskList = await fetchList("/api/eco/evaluations", {
    "x-viewer-role": "partner",
    "x-authorized-enterprise-ids": "enterprise-a",
  });
  assertEquals(partnerTaskList.status, 200);
  const partnerTask = (await partnerTaskList.json() as {
    data: Array<{ score?: number; level?: string }>;
  }).data[0];
  assertEquals(partnerTask.score, undefined);
  assertEquals(partnerTask.level, undefined);
  const labelList = await fetchList("/api/eco/labels", enterpriseHeaders);
  assertEquals(labelList.status, 200);
  assert((await labelList.text()).includes(labelId));
  const foreign = await fetchList("/api/eco/labels", {
    "x-viewer-role": "enterprise",
    "x-enterprise-id": "enterprise-b",
  });
  assertEquals(foreign.status, 200);
  assertEquals((await foreign.json() as { data: unknown[] }).data.length, 0);
  const publicList = await app.fetch(
    new Request("http://test.local/api/eco/labels"),
  );
  assertEquals(publicList.status, 403);
});

Deno.test("revocation stays pending on mismatch and reconciles the same request", async () => {
  const ledger = new ConfirmingLedger();
  const { service, labelId } = await issuedService(ledger);
  await service.reconcileLabelLedger(labelId);
  let inputValues: string[] = [];
  let eventName = "WrongEvent";
  let requestId = "test-request";
  const requests: string[] = [];
  const adapter = new AntChainLedgerAdapter(
    {
      callMethod(params) {
        inputValues = JSON.parse(params.inputParamListStr!);
        return Promise.resolve({ success: true, data: "test-request" });
      },
    },
    "algorithm-test",
    "label-test",
    {
      queryReceipt(id) {
        requests.push(id);
        return Promise.resolve({
          success: true,
          data: {
            finality: "FINAL",
            executionStatus: "SUCCESS",
            requestId,
            transactionHash: "b".repeat(64),
            blockHeight: 42,
            finalizedAt: new Date().toISOString(),
            contractName: "label-test",
            methodSignature: "revokeLabel(string,string)",
            eventName,
            inputValues,
          },
        });
      },
    },
  );
  ledger.revokeLabel = adapter.revokeLabel.bind(adapter);
  ledger.reconcile = adapter.reconcile.bind(adapter);
  const pending = await service.revokeLabel(labelId, "test");
  const unresolved = await service.reconcileLabelLedger(labelId);
  assertEquals(unresolved.status, "PENDING_REVOCATION");
  assertEquals(unresolved.pendingLedgerAction, "REVOKE");
  assertEquals((await service.verify(labelId)).status, "PENDING_REVOCATION");
  eventName = pending.ledgerAnchor.receiptVerification!.expectedEvent;
  requestId = "other";
  assertEquals(
    (await service.reconcileLabelLedger(labelId)).status,
    "PENDING_REVOCATION",
  );
  requestId = "test-request";
  assertEquals((await service.reconcileLabelLedger(labelId)).status, "REVOKED");
  assertEquals(requests, ["test-request", "test-request", "test-request"]);
});

for (const legacy of [false, true]) {
  Deno.test(`revocation only accepts a matching failure (${legacy ? "legacy" : "strict"})`, async () => {
    const ledger = new ConfirmingLedger();
    const { service, labelId } = await issuedService(ledger);
    await service.reconcileLabelLedger(labelId);
    const failure = legacy
      ? {
        txFinish: true,
        txSuccess: false,
        hash: "c".repeat(64),
        blockNumber: 9001,
        result: 0,
        code: 0,
        logs: [],
      }
      : { finality: "FINAL", executionStatus: "REVERTED" };
    let data: unknown;
    const requests: string[] = [];
    const adapter = new AntChainLedgerAdapter(
      {
        callMethod: () =>
          Promise.resolve({ success: true, data: { requestId: "A" } }),
      },
      "algorithm-test",
      "label-test",
      {
        queryReceipt(id) {
          requests.push(id);
          return Promise.resolve({ success: true, data });
        },
      },
      legacy
        ? createLegacyAntChainReceiptNormalizer({
          algorithmRegistry: {
            name: "algorithm-test",
            identity: "a".repeat(64),
          },
          ecoLabelRegistry: { name: "label-test", identity: "b".repeat(64) },
          blockTimestampUnit: "milliseconds",
        })
        : undefined,
    );
    ledger.revokeLabel = adapter.revokeLabel.bind(adapter);
    ledger.reconcile = adapter.reconcile.bind(adapter);
    const pending = await service.revokeLabel(labelId, "test");
    const conflicts = [
      { ...failure, requestId: "B" },
      failure,
      { ...failure, requestId: "A", payloadHash: "other" },
      { ...failure, requestId: "A", eventName: "other" },
      JSON.stringify({ ...failure, requestId: "B", contractName: "other" }),
      { ...failure, requestId: "A", contractName: "other" },
      { ...failure, requestId: "A", methodSignature: "other" },
      { ...failure, requestId: "A", inputValues: ["other"] },
    ];
    for (data of conflicts) {
      const label = await service.reconcileLabelLedger(labelId);
      assertEquals(label.status, "PENDING_REVOCATION");
      assertEquals(label.pendingLedgerAction, "REVOKE");
      assertEquals(label.ledgerAnchor, pending.ledgerAnchor);
      assertEquals(
        (await service.verify(labelId)).status,
        "PENDING_REVOCATION",
      );
    }
    data = { ...failure, requestId: "A" };
    const label = await service.reconcileLabelLedger(labelId);
    assertEquals(label.status, "ACTIVE");
    assertEquals(label.ledgerAnchor.status, "FAILED");
    assertEquals(label.pendingLedgerAction, undefined);
    assertEquals(requests, Array(conflicts.length + 1).fill("A"));
  });
}

async function issuanceFixture(ledger = new MemoryLedgerAdapter()) {
  const service = new EcoLabelService(new LocalDeterministicSandbox(), ledger);
  await service.registerAlgorithm(algorithm);
  await service.setAlgorithmStatus(algorithm.id, "ACTIVE");
  const complete = async () => {
    const task = await service.submitEvaluation(product, algorithm.id);
    await service.executeTask(task.id);
    return task.id;
  };
  return { service, ledger, complete };
}

for (const count of [1, 10, 100]) {
  Deno.test(`same task with ${count} issuance requests creates one anchor`, async () => {
    const { service, ledger, complete } = await issuanceFixture();
    const id = await complete();
    const before = ledger.anchors.length;
    const labels = await Promise.all(
      Array.from({ length: count }, () => service.issueLabel(id)),
    );
    assertEquals(new Set(labels.map((label) => label.id)).size, 1);
    assertEquals(labels[0].status, "PENDING_CHAIN");
    assertEquals(await service.issueLabel(id), labels[0]);
    assertEquals(ledger.anchors.length - before, 1);
  });
}

Deno.test("issuance compares expiry instants and rejects conflicting retries", async () => {
  const { service, ledger, complete } = await issuanceFixture();
  const id = await complete();
  const before = ledger.anchors.length;
  const first = service.issueLabel(id, "2099-01-01T00:00:00Z");
  const same = service.issueLabel(id, "2099-01-01T08:00:00+08:00");
  await assertRejects(() => service.issueLabel(id), Error, "expiresAt");
  assertEquals(await same, await first);
  await assertRejects(
    () => service.issueLabel(id, "2099-02-01T00:00:00Z"),
    Error,
    "expiresAt",
  );
  assertEquals(ledger.anchors.length - before, 1);
});

Deno.test("failed issuance is shared, isolated by task and retryable", async () => {
  const ledger = new MemoryLedgerAdapter();
  const { service, complete } = await issuanceFixture(ledger);
  const a = await complete();
  const b = await complete();
  const before = ledger.anchors.length;
  const issue = ledger.issueLabel.bind(ledger);
  let attempts = 0;
  ledger.issueLabel = (command) => {
    if (command.taskId === a && ++attempts === 1) {
      return Promise.reject(new Error("synthetic failure"));
    }
    return issue(command);
  };
  const other = service.issueLabel(b);
  await Promise.all(
    Array.from({ length: 10 }, () =>
      assertRejects(
        () => service.issueLabel(a),
        Error,
        "synthetic failure",
      )),
  );
  assertEquals(attempts, 1);
  assertEquals((await other).taskId, b);
  const retry = await service.issueLabel(a);
  assertEquals(retry.taskId, a);
  assert(retry.id !== (await other).id);
  assertEquals(attempts, 2);
  assertEquals(ledger.anchors.length - before, 2);
});

for (const invalid of ["bad", "2000-01-01"]) {
  for (const invalidFirst of [true, false]) {
    Deno.test(`invalid expiry ${invalid} first=${invalidFirst} cannot block valid issuance`, async () => {
      const { service, ledger, complete } = await issuanceFixture();
      const a = await complete();
      const b = await complete();
      const before = ledger.anchors.length;
      const requests = invalidFirst
        ? [invalid, undefined]
        : [undefined, invalid];
      const results = await Promise.allSettled([
        ...requests.map((expiry) => service.issueLabel(a, expiry)),
        service.issueLabel(b),
        service.issueLabel(a),
      ]);
      const [bad, good] = invalidFirst ? results : [results[1], results[0]];
      assert(
        bad.status === "rejected" && bad.reason.message.includes("expiresAt"),
      );
      assert(good.status === "fulfilled");
      assertEquals(good.value.taskId, a);
      assert(results[2].status === "fulfilled");
      assertEquals(results[2].value.taskId, b);
      assert(results[3].status === "fulfilled");
      assertEquals(results[3].value.id, good.value.id);
      assertEquals((await service.issueLabel(a)).id, good.value.id);
      assertEquals(ledger.anchors.length - before, 2);
    });
  }
}

Deno.test("retry after a lost memory ledger response recovers the original issuance", async () => {
  const { service, ledger, complete } = await issuanceFixture();
  const id = await complete();
  const before = ledger.anchors.length;
  const issue = ledger.issueLabel.bind(ledger);
  let originalId = "";
  ledger.issueLabel = async (command) => {
    const anchor = await issue(command);
    if (!originalId) {
      originalId = command.labelId;
      throw new Error("lost response");
    }
    return anchor;
  };
  await assertRejects(() => service.issueLabel(id), Error, "lost response");
  assertEquals(ledger.anchors.length - before, 1);
  await assertRejects(
    () => service.issueLabel(id, "2099-01-01"),
    Error,
    "Conflicting",
  );
  const retries = await Promise.all(
    Array.from({ length: 10 }, () => service.issueLabel(id)),
  );
  for (const retry of retries) {
    assertEquals(retry.id, originalId);
    assertEquals(retry.ledgerAnchor, ledger.anchors[before]);
    assertEquals(retry.status, "PENDING_CHAIN");
  }
  assertEquals(ledger.anchors.length - before, 1);
});

Deno.test("failure before writing does not reserve the original expiry", async () => {
  const { service, ledger, complete } = await issuanceFixture();
  const id = await complete();
  const before = ledger.anchors.length;
  const issue = ledger.issueLabel.bind(ledger);
  ledger.issueLabel = () => Promise.reject(new Error("before write"));
  await assertRejects(
    () => service.issueLabel(id, "2099-01-01"),
    Error,
    "before write",
  );
  ledger.issueLabel = issue;
  const retry = await service.issueLabel(id);
  assertEquals(retry.expiresAt, undefined);
  assertEquals(ledger.anchors.length - before, 1);
});

for (const changedFirst of [true, false]) {
  Deno.test(`lost issuance response with competing expiries, changed first=${changedFirst}`, async () => {
    const { service, ledger, complete } = await issuanceFixture();
    const id = await complete();
    const before = ledger.anchors.length;
    const original = "2099-01-01T00:00:00Z";
    const changed = "2099-01-01T00:00:00.001Z";
    const issue = ledger.issueLabel.bind(ledger);
    let originalId = "";
    ledger.issueLabel = async (command) => {
      originalId = command.labelId;
      await issue(command);
      throw new Error("lost response");
    };
    await assertRejects(
      () => service.issueLabel(id, original),
      Error,
      "lost response",
    );
    ledger.issueLabel = issue;

    const order = changedFirst ? [changed, original] : [original, changed];
    const results = await Promise.allSettled(
      [...order, "2099-01-01T08:00:00+08:00"].map((expiry) =>
        service.issueLabel(id, expiry)
      ),
    );
    const conflict = results[changedFirst ? 0 : 1];
    assert(
      conflict.status === "rejected" &&
        conflict.reason.message.includes("Conflicting"),
    );
    for (const recovered of [results[changedFirst ? 1 : 0], results[2]]) {
      assert(recovered.status === "fulfilled");
      assertEquals(recovered.value.id, originalId);
      assertEquals(recovered.value.ledgerAnchor, ledger.anchors[before]);
      assertEquals(recovered.value.status, "PENDING_CHAIN");
    }
    await assertRejects(
      () => service.issueLabel(id, changed),
      Error,
      "Conflicting",
    );
    assertEquals((await service.issueLabel(id, original)).id, originalId);
    assertEquals(ledger.anchors.length - before, 1);
  });
}

Deno.test("an unknown retry failure cannot authorize a competing expiry", async () => {
  const { service, ledger, complete } = await issuanceFixture();
  const id = await complete();
  const before = ledger.anchors.length;
  const issue = ledger.issueLabel.bind(ledger);
  let calls = 0;
  ledger.issueLabel = () => {
    calls++;
    return Promise.reject(new Error("unknown outcome"));
  };
  await assertRejects(() => service.issueLabel(id), Error, "unknown outcome");
  await Promise.all([
    assertRejects(
      () => service.issueLabel(id, "2099-01-01"),
      Error,
      "unknown outcome",
    ),
    assertRejects(() => service.issueLabel(id), Error, "Conflicting"),
  ]);
  assertEquals(calls, 2);
  assertEquals(ledger.anchors.length, before);
  ledger.issueLabel = issue;
  await service.issueLabel(id);
  assertEquals(ledger.anchors.length - before, 1);
});

Deno.test("an invalid expiry cannot create a record or alias a valid retry", async () => {
  const { service, ledger, complete } = await issuanceFixture();
  const id = await complete();
  const before = ledger.anchors.length;
  const invalid = [
    "2099-02-29T00:00:00Z",
    "2099-02-30T00:00:00Z",
    "2099-04-31",
    "2099-02-28 12:00:00+24:00",
    "2099-02-28 12:00:00+0199",
    "2099-02-29T01:00:00+08:00",
    "not-a-time 2099",
    "",
  ];
  for (const value of invalid) {
    await assertRejects(
      () => service.issueLabel(id, value),
      Error,
      "expiresAt",
    );
  }
  assertEquals(ledger.anchors.length, before);
  const good = await service.issueLabel(id, "2099-03-02T00:00:00Z");
  await assertRejects(
    () => service.issueLabel(id, invalid[1]),
    Error,
    "expiresAt",
  );
  assertEquals(await service.issueLabel(id, "2099-03-01T19:00:00-05:00"), good);
  const leap = await complete();
  const label = await service.issueLabel(leap, "2096-02-29T23:30:00.123-03:30");
  assertEquals(
    await service.issueLabel(leap, "2096-03-01T03:00:00.123Z"),
    label,
  );
  assertEquals(ledger.anchors.length, before + 2);
});

Deno.test("only omission permits unbounded issuance over HTTP", async () => {
  const { service, ledger, complete } = await issuanceFixture();
  const app = createApp(service, {
    viewerResolver: new DevHeaderViewerResolver(),
  });
  const id = await complete();
  const before = ledger.anchors.length;
  const issue = (body?: string | Uint8Array<ArrayBuffer>, role = "evaluator") =>
    app.request(
      `/api/eco/evaluations/${id}/issue`,
      {
        method: "POST",
        headers: { "x-viewer-role": role, "content-type": "application/json" },
        body,
      },
    );
  for (
    const body of [
      '{"expiresAt":',
      " ",
      "[]",
      "null",
      "false",
      '""',
      ...["", null, false, 0, [], {}, "2099-02-30", "not-a-time"].map(
        (expiresAt) => JSON.stringify({ expiresAt }),
      ),
    ]
  ) assertEquals((await issue(body)).status, 400, body);
  const damaged = new TextEncoder().encode('{"expiresAt":"2099-01-01"}');
  damaged[2] = 0xff;
  assertEquals((await issue(damaged.slice())).status, 400);
  assertEquals((await issue("{}", "public")).status, 400);
  assertEquals(ledger.anchors.length, before);
  assertEquals((await issue()).status, 201);
  assertEquals((await issue("{}")).status, 201);
  assertEquals((await issue('{"expiresAt":""}')).status, 400);
  assertEquals(ledger.anchors.length, before + 1);
});

Deno.test("invalid confirmation times stay pending until a valid receipt arrives", async () => {
  const { service, ledger, complete } = await issuanceFixture();
  const app = createApp(service);
  const id = await complete();
  const label = await service.issueLabel(id);
  let finalizedAt: string | undefined;
  ledger.reconcile = (anchor) =>
    Promise.resolve({
      ...anchor,
      network: "test",
      status: "CONFIRMED",
      finalizedAt,
    });
  for (
    finalizedAt of [
      undefined,
      "",
      "0",
      "invalid",
      "2025-02-30T00:00:00Z",
      new Date(Date.now() + 60_000).toISOString(),
    ]
  ) {
    assertEquals(await service.reconcileLabelLedger(label.id), label);
    const response = await app.request(`/api/eco/verify/${label.id}`);
    const { data } = await response.json();
    assertEquals(data.status, "PENDING_CHAIN");
    assertEquals(data.issuedAt, undefined);
    assertEquals(data.verification.ledgerConfirmed, false);
  }
  finalizedAt = new Date().toISOString();
  assertEquals((await service.reconcileLabelLedger(label.id)).status, "ACTIVE");
  assertEquals((await service.verify(label.id)).issuedAt, finalizedAt);
});

Deno.test("old invalid dates cannot certify an active label or mutate historical evidence", async () => {
  const { service, ledger, complete } = await issuanceFixture(
    new ConfirmingLedger(),
  );
  const label = await service.issueLabel(await complete());
  const stored = await service.reconcileLabelLedger(label.id);
  const app = createApp(service);
  const before = ledger.anchors.length;
  const saved = structuredClone(stored);
  for (
    const fields of [
      { issuedAt: "0" },
      { issuedAt: "2025-02-30T00:00:00.000Z" },
      { issuedAt: new Date(Date.now() + 60_000).toISOString() },
      { expiresAt: "" },
      { expiresAt: "2099-02-29" },
      { expiresAt: stored.issuedAt },
      { expiresAt: "2026-08-11T07:59:59Z" },
      { ledgerAnchor: { ...stored.ledgerAnchor, finalizedAt: "0" } },
      { ledgerAnchor: { ...stored.ledgerAnchor, finalizedAt: undefined } },
      {
        issuedAt: stored.requestedAt,
        ledgerAnchor: { ...stored.ledgerAnchor, finalizedAt: undefined },
      },
      { issuedAt: "2000-01-01T00:00:00Z" },
      {
        ledgerAnchor: {
          ...stored.ledgerAnchor,
          finalizedAt: "2000-01-01T00:00:00Z",
        },
      },
    ]
  ) {
    // Simulate a previously persisted record in this isolated fixture only.
    Object.assign(stored, saved, fields);
    const snapshot = structuredClone(stored);
    for (const path of ["verify", "labels"]) {
      const response = await app.request(`/api/eco/${path}/${label.id}`);
      const { data } = await response.json();
      assertEquals(data.status, "PENDING_CHAIN");
      assertEquals(data.verification.ledgerConfirmed, false);
      assertEquals(data.verification.evidenceHashConsistent, true);
    }
    const page = await app.request(`/verify/${label.id}`);
    assertEquals(page.status, 200);
    const html = await page.text();
    assert(!html.includes("ACTIVE") && !html.includes("链上存证已确认"));
    assertEquals(stored, snapshot);
  }
  assertEquals(ledger.anchors.length, before);
});

Deno.test("the expiry instant is excluded, including when the offset crosses a date", () => {
  const start = "2024-02-29T11:00:00Z";
  const expiry = "2024-03-01T00:00:00+08:00";
  const due = Date.parse("2024-02-29T16:00:00Z");
  assertEquals(issuanceStatus(start, start, expiry, due - 1), "ACTIVE");
  assertEquals(issuanceStatus(start, start, expiry, due), "EXPIRED");
  assertEquals(issuanceStatus(start, start, expiry, due + 1), "EXPIRED");
  assertEquals(issuanceStatus(start, expiry, expiry, due + 1), "PENDING_CHAIN");
  assertEquals(
    issuanceStatus(start, expiry, undefined, due - 1),
    "PENDING_CHAIN",
  );
});

Deno.test("an immediate confirmation cannot bypass time checks", async () => {
  const { service, ledger, complete } = await issuanceFixture(
    new ConfirmingLedger(),
  );
  const submit = ledger.issueLabel.bind(ledger);
  let finalizedAt: string | undefined = "2025-02-30T00:00:00Z";
  ledger.issueLabel = async (command) => {
    const anchor = await submit(command);
    return {
      ...anchor,
      status: "CONFIRMED",
      finalizedAt: finalizedAt ?? anchor.anchoredAt,
    };
  };
  const label = await service.issueLabel(await complete());
  assertEquals(label.status, "PENDING_CHAIN");
  assertEquals(label.issuedAt, undefined);
  assertEquals((await service.reconcileLabelLedger(label.id)).status, "ACTIVE");
  finalizedAt = undefined;
  const second = await service.issueLabel(await complete());
  assertEquals(second.issuedAt, second.ledgerAnchor.anchoredAt);
  assertEquals((await service.verify(second.id)).status, "ACTIVE");
});

for (const immediate of [true, false]) {
  Deno.test(`confirmation cannot predate the first issuance request (immediate=${immediate})`, async () => {
    const { service, ledger, complete } = await issuanceFixture();
    const task = await complete();
    const submit = ledger.issueLabel.bind(ledger);
    let finalizedAt = "2000-01-01T00:00:00Z";
    const confirm = (anchor: LedgerAnchor): LedgerAnchor => ({
      ...anchor,
      network: "test",
      status: "CONFIRMED",
      finalizedAt,
    });
    if (immediate) {
      ledger.issueLabel = async (command) => confirm(await submit(command));
    }
    ledger.reconcile = (anchor) => Promise.resolve(confirm(anchor));
    const label = await service.issueLabel(task, "2099-01-01T00:00:00Z");
    assertEquals(label.status, "PENDING_CHAIN");
    finalizedAt = new Date(Date.parse(label.requestedAt) - 1).toISOString();
    assertEquals(await service.reconcileLabelLedger(label.id), label);
    const view = await service.verify(label.id);
    assertEquals(view.status, "PENDING_CHAIN");
    assertEquals(view.verification.ledgerConfirmed, false);
    const retry = await service.issueLabel(task, "2099-01-01T08:00:00+08:00");
    assertEquals(retry, label);
    finalizedAt = label.requestedAt;
    assertEquals(
      (await service.reconcileLabelLedger(label.id)).status,
      "ACTIVE",
    );
    assertEquals((await service.verify(label.id)).issuedAt, label.requestedAt);
  });
}

for (const delayed of [false, true]) {
  for (
    const history of [
      "missing on submission",
      "missing on reconciliation",
      "valid same instant",
    ]
  ) {
    Deno.test(`failed revocation preserves issuance evidence (${history}, delayed=${delayed})`, async () => {
      const { service, ledger, complete } = await issuanceFixture(
        new ConfirmingLedger(),
      );
      const issued = await service.issueLabel(await complete());
      const label = await service.reconcileLabelLedger(issued.id);
      // The former service filled issuedAt from requestedAt or its own clock
      // when the confirmed issuance anchor lacked a finalization time.
      const valid = history === "valid same instant";
      label.issuedAt = history === "missing on reconciliation"
        ? new Date().toISOString()
        : label.requestedAt;
      label.ledgerAnchor.finalizedAt = valid ? label.requestedAt : undefined;
      const saved = structuredClone(label);
      const app = createApp(service);
      const check = async () => {
        for (const path of ["labels", "verify"]) {
          const response = await app.request(`/api/eco/${path}/${label.id}`);
          const { data } = await response.json();
          assertEquals(data.status, valid ? "ACTIVE" : "PENDING_CHAIN");
          assertEquals(data.issuedAt, valid ? saved.issuedAt : undefined);
          assertEquals(data.ledger.status, "FAILED");
          assertEquals(data.verification.ledgerConfirmed, false);
          assertEquals(data.verification.evidenceHashConsistent, true);
        }
        const page = await app.request(`/verify/${label.id}`);
        assertEquals(page.status, 200);
        assert(
          (await page.text()).includes(valid ? "ACTIVE" : "PENDING_CHAIN"),
        );
      };
      assertEquals(
        (await service.verify(label.id)).status,
        valid ? "ACTIVE" : "PENDING_CHAIN",
      );
      const original = ledger.revokeLabel.bind(ledger);
      const fail = (anchor: LedgerAnchor): LedgerAnchor => ({
        ...anchor,
        network: "test",
        status: "FAILED",
        finalizedAt: new Date().toISOString(),
      });
      if (!delayed) {
        ledger.revokeLabel = async (id, reason) =>
          fail(await original(id, reason));
      }
      const confirm = ledger.reconcile.bind(ledger);
      ledger.reconcile = (anchor) => Promise.resolve(fail(anchor));
      for (let i = 0; i < 2; i++) {
        const attempt = await service.revokeLabel(label.id, "test");
        if (delayed) {
          assertEquals(attempt.status, "PENDING_REVOCATION");
          await service.reconcileLabelLedger(label.id);
        }
        await check();
      }
      ledger.revokeLabel = original;
      ledger.reconcile = confirm;
      await service.revokeLabel(label.id, "test");
      const revoked = await service.reconcileLabelLedger(label.id);
      assertEquals(revoked.status, "REVOKED");
      assertEquals(revoked.evidence, saved.evidence);
      assertEquals(label, saved);
    });
  }
}

Deno.test("pending and failed issuance never authorize a revocation retry", async () => {
  const { service, ledger, complete } = await issuanceFixture();
  const label = await service.issueLabel(await complete());
  const before = ledger.anchors.length;
  const reject = () =>
    assertRejects(
      () => service.revokeLabel(label.id, "test"),
      Error,
      "Only an issued label",
    );
  await reject();
  ledger.reconcile = (anchor) =>
    Promise.resolve({ ...anchor, status: "FAILED" });
  const failed = await service.reconcileLabelLedger(label.id);
  assertEquals(failed.status, "CHAIN_FAILED");
  assertEquals((await service.verify(label.id)).status, "CHAIN_FAILED");
  await reject();
  assertEquals(ledger.anchors.length, before);
});

Deno.test("label list reuses one rule digest per request and keeps order", async () => {
  const { service, labelId } = await issuedService();
  for (let i = 1; i < 18; i++) {
    const task = await service.submitEvaluation({
      ...product,
      productId: String(i),
    }, algorithm.id);
    await service.executeTask(task.id);
    await service.issueLabel(task.id);
  }
  const original = crypto.subtle.digest;
  let count = 0;
  crypto.subtle.digest = function (algorithm, data) {
    count++;
    return original.call(this, algorithm, data);
  };
  try {
    for (let i = 1; i <= 2; i++) {
      const rows = await service.listLabels({ role: "admin" });
      assertEquals(rows.length, 18);
      assertEquals(rows[0].labelId, labelId);
      assert(rows.every((row) => row.verification.algorithmCommitment));
      assertEquals(count, i * (18 * 3 + 1));
    }
  } finally {
    crypto.subtle.digest = original;
  }
});
