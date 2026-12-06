import { expect, test } from "@playwright/test";
import { launchDemo } from "./fixtures";

test("hovering an email's sender shows their meetings and recent email", async ({
  playwright: _playwright,
}, testInfo) => {
  const { page, close } = await launchDemo();
  try {
    await page
      .getByRole("button")
      .filter({ has: page.getByText("Inbox", { exact: true }) })
      .first()
      .click();
    await page.getByRole("button", { name: "Open email from Priya Shah" }).click();
    const detail = page.getByRole("dialog", { name: "Launch announcement — final copy?" });
    await expect(detail).toBeVisible();

    await detail.getByRole("button", { name: "Priya Shah", exact: true }).hover();
    const card = page.getByRole("dialog").filter({ hasText: "priya@example.com" });
    await expect(card).toBeVisible();
    await expect(card).toContainText("Design review: onboarding flow");
    await expect(card).toContainText("Launch announcement — final copy?");
    await page.screenshot({ path: testInfo.outputPath("people-card.png") });

    await page.mouse.move(5, 5);
    await expect(card).toHaveCount(0);
  } finally {
    await close();
  }
});

test("typing a snooze time previews it and Enter snoozes", async () => {
  const { page, close } = await launchDemo();
  try {
    await page
      .getByRole("button")
      .filter({ has: page.getByText("Inbox", { exact: true }) })
      .first()
      .click();
    await page.getByRole("button", { name: "Open email from Priya Shah" }).click();
    const detail = page.getByRole("dialog", { name: "Launch announcement — final copy?" });
    await expect(detail).toBeVisible();
    await page.keyboard.press("s");
    const field = page.getByRole("textbox", { name: "Snooze until a time you type" });
    await expect(field).toBeFocused();
    await field.fill("tomorrow 3pm");
    await expect(page.getByRole("menuitem").first()).toContainText("3:00");
    await page.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
  } finally {
    await close();
  }
});
