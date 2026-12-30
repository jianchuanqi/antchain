import { assertEquals, assertThrows } from "@std/assert";
import { canonicalJson, sha256 } from "./hash.ts";

Deno.test("canonical JSON matches wire values and keeps sorted keys", async () => {
  const data = { z: undefined, b: [undefined, , { y: undefined }], a: 1 };
  assertEquals(canonicalJson(data), '{"a":1,"b":[null,null,{}]}');
  assertEquals(
    await sha256(data),
    await sha256(JSON.parse(JSON.stringify(data))),
  );
  assertThrows(() => canonicalJson(undefined), TypeError);
});
