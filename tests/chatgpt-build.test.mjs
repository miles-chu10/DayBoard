import assert from "node:assert/strict";
import test from "node:test";
import { enableChatGPTPreview } from "../shared/chatgpt-build.ts";

test("only an explicitly enabled isolated test build can use ChatGPT", () => {
  const preview = { DAYBOARD_CHATGPT_PREVIEW: "1", DAYBOARD_TEST: "1" };
  assert.equal(enableChatGPTPreview(preview), true);
  assert.equal(enableChatGPTPreview({ ...preview, DAYBOARD_LICENSE: "off" }), true);
  for (const overrides of [
    { DAYBOARD_TEST: undefined },
    { DAYBOARD_CHATGPT_PREVIEW: undefined },
    { DAYBOARD_RELEASE: "1" },
    { DAYBOARD_QA: "1" },
    { DAYBOARD_MAS: "1" },
    { DAYBOARD_DEMO: "1" },
    { DAYBOARD_REQUIRE_GOOGLE: "1" },
    { DAYBOARD_LICENSE: "on" },
    { DAYBOARD_LICENSE_ENVIRONMENT: "test" },
    { DAYBOARD_LICENSE_ENVIRONMENT: "live" },
    { DAYBOARD_STRIPE_PRODUCT_ID: "prod_test" },
    { DAYBOARD_LICENSE_API_URL: "https://example.test" },
  ]) {
    assert.equal(
      enableChatGPTPreview({ ...preview, ...overrides }),
      false,
      JSON.stringify(overrides),
    );
  }
});
