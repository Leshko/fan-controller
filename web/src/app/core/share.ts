/** The address that opens one fan's controls on any device on the network. */
export function fanUrl(id: string): string {
  return `${location.origin}/fan/${id}`;
}

/**
 * Copies text to the clipboard. The Clipboard API only exists on HTTPS and
 * localhost, and this app is normally opened as http://<the Pi>, so there is
 * an older fallback. Returns false when neither worked.
 */
export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the selection-based copy.
    }
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
  }
}
