import type { SebProof } from "../protocol";

/**
 * Safe Exam Browser (SEB) on the page side. SEB injects `window.SafeExamBrowser`;
 * its `security` hashes prove to the server which settings SEB is running with.
 * https://safeexambrowser.org/developer/seb-js-api.html
 */

interface SebSecurity {
  configKey?: string;
  browserExamKey?: string;
  appVersion?: string;
  updateKeys?: (callback: () => void) => void;
}

interface SebApi {
  version?: string;
  security?: SebSecurity;
}

function api(): SebApi | null {
  if (typeof window === "undefined") return null;
  const seb = (window as Window & { SafeExamBrowser?: SebApi }).SafeExamBrowser;
  return seb && typeof seb === "object" ? seb : null;
}

/** True when this page appears to run inside SEB. The server still verifies it before the exam starts. */
export function insideSeb(): boolean {
  if (typeof navigator === "undefined") return false;
  return api() !== null || /\bSEB\/\d/.test(navigator.userAgent);
}

const pendingKeyUpdates = new Set<() => void>();
const CALLBACK_NAME = "proctorSebKeysUpdated";

/**
 * SEB's modern WebView calls the updateKeys callback by evaluating `<callback.name>()` in the
 * page, so it must be a named global function: an anonymous arrow becomes `()` and throws
 * "SyntaxError: Unexpected token ')'", leaving us to wait for the timeout.
 */
function keysUpdatedCallback(): () => void {
  const w = window as unknown as Record<string, unknown>;
  if (typeof w[CALLBACK_NAME] !== "function") {
    w[CALLBACK_NAME] = function proctorSebKeysUpdated() {
      for (const done of [...pendingKeyUpdates]) done();
    };
  }
  return w[CALLBACK_NAME] as () => void;
}

/** Reads fresh key hashes for the current URL. Null outside SEB. */
export async function sebProof(): Promise<SebProof | null> {
  const seb = api();
  const security = seb?.security;
  if (!security) return null;
  if (typeof security.updateKeys === "function") {
    // Hashes cover the page URL, which changes as the app navigates.
    await new Promise<void>((resolve) => {
      const done = () => {
        window.clearTimeout(timer);
        pendingKeyUpdates.delete(done);
        resolve();
      };
      const timer = window.setTimeout(done, 2_000);
      pendingKeyUpdates.add(done);
      try {
        security.updateKeys!(keysUpdatedCallback());
      } catch {
        done();
      }
    });
  }
  return {
    url: location.href.split("#")[0]!,
    configKeyHash: typeof security.configKey === "string" ? security.configKey : null,
    browserExamKeyHash: typeof security.browserExamKey === "string" ? security.browserExamKey : null,
    version: (seb?.version ?? security.appVersion ?? null)?.slice(0, 120) ?? null,
  };
}

/** Link that starts SEB with this portal's settings: sebs:// for https, seb:// for http. */
export function sebLaunchUrl(): string {
  if (typeof location === "undefined") return "";
  return `${location.origin.replace(/^http/, "seb")}/exam.seb`;
}

export const SEB_DOWNLOAD_URL = "https://safeexambrowser.org/download_en.html";
