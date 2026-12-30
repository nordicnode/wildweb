const statusEl = document.querySelector<HTMLElement>("[data-status]");
if (statusEl) {
  statusEl.textContent = `Wildweb ${chrome.runtime.getManifest().version} — shell ready.`;
}
