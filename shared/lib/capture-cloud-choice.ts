export const CAPTURE_CLOUD_CHOICE_EVENT = "capture:cloud-choice";
export const CAPTURE_CLOUD_CHOICE_PREFIX = "v2note:text-cloud:";

interface CaptureCloudChoice {
  mode: "local" | "cloud";
  grant: string | null;
}

export function readCaptureCloudChoice(userId: string | null): CaptureCloudChoice | null {
  if (!userId) return null;
  try {
    const value = localStorage.getItem(CAPTURE_CLOUD_CHOICE_PREFIX + userId);
    if (value === "local") return { mode: "local", grant: null };
    if (value?.startsWith("cloud:") && value.length > 6) {
      return { mode: "cloud", grant: value.slice(6) };
    }
  } catch {
    // If access to preferences fails, no capture is authorized for upload.
  }
  return null;
}

export function saveCaptureCloudChoice(userId: string, mode: "local" | "cloud"): string | null {
  const previous = readCaptureCloudChoice(userId);
  if (previous?.mode === mode) return previous.grant;

  const grant = mode === "cloud"
    ? globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    : null;
  localStorage.setItem(CAPTURE_CLOUD_CHOICE_PREFIX + userId, grant ? `cloud:${grant}` : "local");
  window.dispatchEvent(new Event(CAPTURE_CLOUD_CHOICE_EVENT));
  return grant;
}

export function canProcessCaptureInCloud(userId: string | null, grant: string | null): boolean {
  return !!grant && readCaptureCloudChoice(userId)?.grant === grant;
}
