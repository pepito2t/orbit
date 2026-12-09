/** Copies `text`; `false` when the system refused. Must run inside the click that asked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (failure) {
    console.warn("clipboard API refused, trying the legacy copy", failure);
  }
  // The web view can refuse the async API (no focus, no permission); the old command still works.
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch (failure) {
    console.warn("legacy copy failed", failure);
    return false;
  } finally {
    area.remove();
  }
}
