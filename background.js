// Service worker: opens the side panel on click, relays the inspector shortcut,
// and manages the "deep mode" hooks (registered per origin, injected at document_start).

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-inspector' || !tab?.id) return;
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch {}
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/inspector.js'] });
    await chrome.tabs.sendMessage(tab.id, { type: 'scraper:inspector-toggle' });
  } catch (e) {
    console.warn('XXCRA99R: no se pudo activar el inspector', e);
  }
});

const HOOK_ID = 'scraper-deep-hooks';

async function getDeepOrigins() {
  const { deepOrigins = [] } = await chrome.storage.local.get('deepOrigins');
  return deepOrigins;
}

async function syncDeepHooks(origins) {
  await chrome.storage.local.set({ deepOrigins: origins });
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [HOOK_ID] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [HOOK_ID] });
  if (!origins.length) return;
  await chrome.scripting.registerContentScripts([
    {
      id: HOOK_ID,
      js: ['content/hooks.js'],
      matches: origins.map((o) => `${o}/*`),
      runAt: 'document_start',
      world: 'MAIN',
      allFrames: true,
      persistAcrossSessions: true,
    },
  ]);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'scraper:deep-get') {
    getDeepOrigins().then(sendResponse);
    return true;
  }
  if (msg?.type === 'scraper:deep-set') {
    (async () => {
      let origins = await getDeepOrigins();
      origins = origins.filter((o) => o !== msg.origin);
      if (msg.enabled) origins.push(msg.origin);
      await syncDeepHooks(origins);
      sendResponse(origins);
    })().catch((e) => sendResponse({ error: String(e) }));
    return true;
  }
});
