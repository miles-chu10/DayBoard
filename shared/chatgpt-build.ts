/** Test builds require a validated isolated profile before the main process can serve IPC. */
export function enableChatGPTPreview(env: Record<string, string | undefined>): boolean {
  return (
    env.DAYBOARD_CHATGPT_PREVIEW === "1" &&
    env.DAYBOARD_TEST === "1" &&
    env.DAYBOARD_MAS !== "1" &&
    env.DAYBOARD_QA !== "1" &&
    env.DAYBOARD_RELEASE !== "1" &&
    env.DAYBOARD_DEMO !== "1" &&
    env.DAYBOARD_REQUIRE_GOOGLE !== "1" &&
    (env.DAYBOARD_LICENSE === undefined || env.DAYBOARD_LICENSE === "off") &&
    !env.DAYBOARD_LICENSE_API_URL &&
    !env.DAYBOARD_STRIPE_PRODUCT_ID &&
    !env.DAYBOARD_LICENSE_ENVIRONMENT
  );
}
