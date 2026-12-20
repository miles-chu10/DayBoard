import * as path from "node:path";

import { app, ipcMain } from "../platform/index.js";
import { isAppStoreBuild } from "../../shared/app-store-build.js";
import type { FoundViaStatus } from "../../shared/found-via.js";
import type { UsageCheckInStatus } from "../../shared/usage-checkin.js";
import { isDemoMode } from "../services/demo-data.js";
import { createFoundVia } from "../services/found-via.js";
import { configuredLicenseProduct, isLicenseGatingDisabled } from "../services/license/config.js";
import { getLicenseStatus } from "../services/license/index.js";
import { getSettings } from "../services/settings-store.js";
import { createUsageCheckIn } from "../services/usage-checkin.js";

/**
 * Only official releases that carry the license service check in. Previews, test, QA, demo and
 * App Store builds never do, so our own testing doesn't inflate the counts.
 */
export function registerUsageCheckIn(): { start: () => () => void } {
  const product = configuredLicenseProduct();
  const checkIn =
    !isAppStoreBuild &&
    process.env.DAYBOARD_RELEASE === "1" &&
    !isLicenseGatingDisabled() &&
    product
      ? createUsageCheckIn({
          apiUrl: product.apiUrl,
          appVersion: app.getVersion(),
          statePath: path.join(app.getPath("userData"), "usage-checkin.json"),
          isEnabled: async () => !isDemoMode() && (await getSettings()).privacy.usageCheckIn,
          licenseState: async () => (await getLicenseStatus()).status.state,
        })
      : null;

  ipcMain.handle("usage:checkInStatus", async (): Promise<UsageCheckInStatus> => ({
    available: checkIn !== null && !isDemoMode(),
    lastSentDay: checkIn ? await checkIn.lastSentDay() : null,
  }));
  return { start: () => checkIn?.start() ?? (() => undefined) };
}

/**
 * The one-time "How did you find DayBoard?" question on Home. Like the check-in, only official
 * releases that carry the license service ask it, and never in demo mode. Nothing is sent unless
 * the person presses Send.
 */
export function registerFoundVia(): void {
  const product = configuredLicenseProduct();
  const foundVia =
    !isAppStoreBuild &&
    process.env.DAYBOARD_RELEASE === "1" &&
    !isLicenseGatingDisabled() &&
    product
      ? createFoundVia({
          apiUrl: product.apiUrl,
          appVersion: app.getVersion(),
          statePath: path.join(app.getPath("userData"), "found-via.json"),
          licenseState: async () => (await getLicenseStatus()).status.state,
        })
      : null;
  const active = () => (foundVia && !isDemoMode() ? foundVia : null);

  ipcMain.handle("foundVia:status", async (): Promise<FoundViaStatus> => ({
    show: (await active()?.shouldAsk()) ?? false,
  }));
  ipcMain.handle("foundVia:submit", async (_event, payload: unknown): Promise<boolean> => {
    if (typeof payload !== "object" || payload === null || Array.isArray(payload))
      throw new Error("Invalid answer");
    const { choice, detail } = payload as Record<string, unknown>;
    if (detail !== undefined && typeof detail !== "string") throw new Error("Invalid answer");
    return (await active()?.submit(choice, detail)) ?? false;
  });
  ipcMain.handle("foundVia:dismiss", async (): Promise<void> => {
    await active()?.dismiss();
  });
}
