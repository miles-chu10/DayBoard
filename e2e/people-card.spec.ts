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

test("hovering a sender leaves the snooze shortcut available", async () => {
  const { page, close } = await launchDemo();
  try {
    await page
      .getByRole("button")
      .filter({ has: page.getByText("Inbox", { exact: true }) })
      .first()
      .click();
    await page.getByRole("button", { name: "Open email from Priya Shah" }).click();
    const detail = page.getByRole("dialog", { name: "Launch announcement — final copy?" });
    const sender = detail.getByRole("button", { name: "Priya Shah", exact: true });
    await detail.getByRole("button", { name: "Archive" }).focus();
    await sender.hover();
    await expect(sender).not.toBeFocused();
    await expect(page.getByRole("dialog").filter({ hasText: "priya@example.com" })).toBeVisible();

    await page.keyboard.press("s");
    await expect(page.getByRole("textbox", { name: "Snooze until a time you type" })).toBeFocused();
  } finally {
    await close();
  }
});

for (const input of ["click", "Enter"] as const) {
  test(`two quick ${input} activations do not leave a delayed hover open`, async () => {
    const { page, close } = await launchDemo();
    try {
      await page
        .getByRole("button")
        .filter({ has: page.getByText("Inbox", { exact: true }) })
        .first()
        .click();
      await page.getByRole("button", { name: "Open email from Priya Shah" }).click();
      const detail = page.getByRole("dialog", { name: "Launch announcement — final copy?" });
      const sender = detail.getByRole("button", { name: "Priya Shah", exact: true });
      await expect(sender).toBeVisible();
      const now = new Date();
      await page.clock.install({ time: now });
      await page.clock.pauseAt(new Date(now.getTime() + 1_000));
      const box = (await sender.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      if (input === "Enter") await sender.focus();
      const activate = () =>
        input === "click" ? page.mouse.click(x, y) : page.keyboard.press(input);
      await page.mouse.move(x, y);
      await expect(sender).toHaveAttribute("aria-expanded", "false");
      await activate();
      await expect(sender).toHaveAttribute("aria-expanded", "true");
      await page.clock.runFor(50);
      await activate();
      await expect(sender).toHaveAttribute("aria-expanded", "false");
      await page.clock.runFor(500);
      await expect(sender).toHaveAttribute("aria-expanded", "false");
    } finally {
      await close();
    }
  });
}
