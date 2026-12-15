import { deepStrictEqual, strictEqual } from "node:assert/strict";
import {
  asRecord,
  parseRecord,
  sha256Bytes,
  sha256Text,
} from "./eco-label-live.ts";

Deno.test("record inputs retain identity and JSON objects decode once", () => {
  const record = { data: [1, null] };
  strictEqual(asRecord(record), record);
  strictEqual(parseRecord(record), record);
  strictEqual(asRecord("{}"), undefined);
  deepStrictEqual(parseRecord(" {} "), {});
  deepStrictEqual(parseRecord(JSON.stringify(record)), record);
});

Deno.test("malformed JSON, arrays and scalars have no record", () => {
  for (
    const value of [
      null,
      undefined,
      [],
      1,
      true,
      "",
      "{",
      "[]",
      "null",
      "1",
      "false",
      '"{}"',
    ]
  ) {
    strictEqual(asRecord(value), undefined);
    strictEqual(parseRecord(value), undefined);
  }
});

Deno.test("SHA-256 uses just the selected bytes and UTF-8 text", async () => {
  const bytes = new Uint8Array([0, 97, 98, 99, 255]);
  strictEqual(
    await sha256Bytes(bytes.subarray(1, 4)),
    "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  strictEqual(
    await sha256Bytes(new Uint8Array()),
    "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  strictEqual(
    await sha256Text("链"),
    "sha256:9636327108593ed65a0cc483b75274937cc24ed459399b79849237592c2a8a66",
  );
});
