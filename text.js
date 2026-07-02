background.js
const API_BASE_URL = "https://api.freelovable.com.br";
const API_PUBLIC_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR4cWt6Y3l6bHNuemhxbGZ5Ynd1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzczMTQ1MjEsImV4cCI6MjA5Mjg5MDUyMX0.amaNqE2XB3Pox-a5IMQmbhOB-EcGFdw2Nc9prxOpulc";
const DEFAULT_API_VALIDATE_URL = "https://deno-validate-license.freelovable.deno.net/";
const DEFAULT_API_PROXY_COMMAND_URL = "https://deno-proxy-command-pc1pheqn6ysq.freelovable.deno.net/";
const REMOTE_CONFIG_CACHE_KEY = "fl_remote_config_cache";

const API = {
  CONFIG: API_BASE_URL + "/functions/v1/extension-config",
  VALIDATE: DEFAULT_API_VALIDATE_URL,
  OPTIMIZE: API_BASE_URL + "/functions/v1/optimize-prompt",
  TRANSFER_DEVICE: API_BASE_URL + "/functions/v1/transfer-device",
  PROXY_CMD: DEFAULT_API_PROXY_COMMAND_URL
};

function applyRemoteApiConfig(remoteConfig) {
  const apiConfig = remoteConfig && remoteConfig.api;
  if (!apiConfig || typeof apiConfig !== "object") return;
  if (typeof apiConfig.validate_license_url === "string" && apiConfig.validate_license_url.trim()) {
    API.VALIDATE = apiConfig.validate_license_url.trim();
  }
  if (typeof apiConfig.proxy_command_url === "string" && apiConfig.proxy_command_url.trim()) {
    API.PROXY_CMD = apiConfig.proxy_command_url.trim();
  }
}

chrome.storage.local.get([REMOTE_CONFIG_CACHE_KEY], (res) => {
  const cached = res && res[REMOTE_CONFIG_CACHE_KEY];
  if (cached && typeof cached === "object") {
    applyRemoteApiConfig(cached);
  }
});

console.log("[Background] Motor FreeLovable Ativado");


chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
  } catch(err) {
    console.error("[Background] Falha ao abrir painel:", err);
  }
});

chrome.alarms.create('keepAlive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'keepAlive') {
    console.log("[Background] Pulso de vida...");
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg && msg.action === "lovableSync") {
    const updates = {};
    if (msg.token) updates.lovable_token = msg.token;
    if (msg.projectId) updates.lovable_projectId = msg.projectId;
    if (Object.keys(updates).length) {
      chrome.storage.local.set(updates, () => {
        console.log("[Background] Projeto Sincronizado:", Object.keys(updates));
      });
    }
    return false;
  }

  if (msg && msg.action === "OFFICIAL_PROMPT_CAPTURED") {
    handleBypassSilent(msg.prompt);
    return false;
  }

  if (msg && msg.action === "openSidePanel") {
    if (sender.tab?.id) {
      chrome.sidePanel.open({ tabId: sender.tab.id }).catch(e => console.warn(e));
    }
    return false;
  }

  if (msg && msg.action === "proxyFetch") {
    handleProxyFetch(msg, sendResponse);
    return true;
  }

  if (msg && msg.action === "downloadProject") {
    handleDownload(msg, sendResponse);
    return true;
  }

  if (msg && msg.action === "apiAction") {
    handleApiAction(msg, sendResponse);
    return true;
  }

  // H) Upload de Arquivo via API Proxy (CORS-Bypass)
  if (msg && msg.action === "uploadFileProxy") {
    handleUploadFileProxy(msg, sendResponse);
    return true;
  }
});

async function handleApiAction(msg, sendResponse) {
  try {
    const { subAction, payload, headers = {} } = msg;
    let url = "";
    let method = "POST";

    switch(subAction) {
      case "GET_CONFIG": url = API.CONFIG; break;
      case "VALIDATE_LICENSE": url = API.VALIDATE; break;
      case "OPTIMIZE_PROMPT": url = API.OPTIMIZE; break;
      case "TRANSFER_DEVICE": url = API.TRANSFER_DEVICE; break;
      default: throw new Error("Ação de API desconhecida");
    }

    const fetchHeaders = { 
      "Content-Type": "application/json", 
      "apikey": API_PUBLIC_KEY,
      "Authorization": "Bearer " + API_PUBLIC_KEY,
      ...headers 
    };

    const resp = await fetch(url, {
      method: method,
      headers: fetchHeaders,
      body: method === "POST" ? JSON.stringify(payload) : null
    });

    const data = await resp.json();
    if (resp.ok && subAction === "GET_CONFIG" && data && typeof data === "object") {
      const remoteConfig = data.config || data.data || data;
      applyRemoteApiConfig(remoteConfig);
      chrome.storage.local.set({ [REMOTE_CONFIG_CACHE_KEY]: remoteConfig }, () => {});
    }
    sendResponse({ ok: resp.ok, data });
  } catch(err) {
    sendResponse({ ok: false, error: err.message });
  }
}

async function handleBypassSilent(msg) {
  try {
    const sd = await chrome.storage.local.get([
      "lovable_projectId", "lovable_token", "fl_license_key", "fl_session_id", "fl_hw_fingerprint", "fl_plan_mode", "fl_chat_history"
    ]);

    if (!sd.lovable_projectId || !sd.lovable_token) {
      console.warn("[Background] Ignorado: Projeto não sincronizado.");
      return;
    }

    let token = sd.lovable_token.trim();
    if (token.toLowerCase().startsWith('bearer ')) token = token.substring(7).trim();

    const payload = {
      license_key: sd.fl_license_key || "",
      session_id: sd.fl_session_id || ('bg-' + Date.now()),
      device_id: sd.fl_hw_fingerprint || sd.fl_device_id || 'dv-unknown',
      projeto_id: sd.lovable_projectId,
      token_lovable: token,
      mensagem: msg,
      modo_pensar: !!sd.fl_plan_mode,
      files: []
    };

    const resp = await fetch(API.PROXY_CMD, {
      method: "POST",
      headers: { "Content-Type": "application/json", "apikey": API_PUBLIC_KEY },
      body: JSON.stringify(payload)
    });

    const respText = await resp.text();
    let result = { success: false };
    try {
      if (respText) result = JSON.parse(respText);
      else console.warn("[Background] Resposta do servidor vazia.");
    } catch (e) {
      console.error("[Background] Resposta não é um JSON válido:", respText);
    }
    
    const history = sd.fl_chat_history || [];
    history.unshift({ 
      text: msg, 
      timestamp: new Date().toISOString(), 
      status: (resp.ok && result.success !== false) ? 'ok' : 'error' 
    });
    if (history.length > 50) history.pop();
    
    await chrome.storage.local.set({ fl_chat_history: history });

    chrome.runtime.sendMessage({ action: "REFRESH_HISTORY" }).catch(() => {});

  } catch (err) {
    console.error("[Background] Falha no processamento silencioso:", err);
  }
}

async function handleProxyFetch(msg, sendResponse) {
  try {
    const resp = await fetch(msg.url, {
      method: msg.method || "POST",
      headers: msg.headers || {},
      body: msg.body
    });
    const text = await resp.text();
    let data;
    try { data = JSON.parse(text); } catch(e) { data = { raw: text }; }
    sendResponse({ ok: resp.ok, status: resp.status, data });
  } catch(err) {
    sendResponse({ ok: false, data: { error: err.message } });
  }
}

async function handleDownload(msg, sendResponse) {
  try {
    const url = `https://lovable-api.com/projects/${msg.projectId}/source-code`;
    const resp = await fetch(url, {
      headers: { "Authorization": "Bearer " + msg.token, "Accept": "application/json" }
    });
    const data = await resp.json();
    sendResponse({ success: resp.ok, files: data.files || [] });
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

async function handleUploadFileProxy(msg, sendResponse) {
  try {
    const { customDomain, bucketName, fileName, contentType, base64Data, anonKey } = msg;
    const uploadUrl = `https://${customDomain}/storage/v1/object/${bucketName}/${encodeURIComponent(fileName)}`;

    const bin = atob(base64Data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }

    const response = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'apikey': anonKey,
        'Authorization': 'Bearer ' + anonKey,
        'Content-Type': contentType
      },
      body: bytes
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      sendResponse({ success: false, error: 'API upload HTTP ' + response.status + ': ' + errText });
      return;
    }

    const downloadUrl = `https://${customDomain}/storage/v1/object/public/${bucketName}/${encodeURIComponent(fileName)}`;
    sendResponse({ success: true, downloadUrl });
  } catch (err) {
    console.error("[Background] uploadFileProxy error:", err);
    sendResponse({ success: false, error: err.message || "Falha no upload em segundo plano" });
  }
}





content.js


// content.js - Versao Minimalista (Apenas Ponte para Sidepanel)
console.log("[FreeLovable] Content Script carregado");

// Injeta o hook para capturar Tokens e Project IDs
(function injectHook(){
  try {
    const s = document.createElement("script");
    s.src = chrome.runtime.getURL("pageHook.js");
    s.onload = () => s.remove();
    (document.documentElement || document.head || document.body).appendChild(s);
  } catch (e) {
    console.warn("[FreeLovable] Falha ao injetar pageHook", e);
  }
})();

// Escuta mensagens do pageHook.js
window.addEventListener("message", (event) => {
  try {
    if (event.source !== window) return;
    if (event.data && event.data.type === "lovableTokenFound") {
      const { token, projectId, sourceHost } = event.data;
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
        flStorageSet({
          lovable_token: token,
          lovable_projectId: projectId,
          lovable_sourceHost: sourceHost || ""
        });
      }
    }
  } catch (e) {}
});

let flCreateProjectRunning = false;

function flStorageSet(values) {
  try {
    const result = chrome.storage.local.set(values);
    if (result && typeof result.then === 'function') return result;
  } catch (e) {}
  return new Promise((resolve) => {
    try {
      chrome.storage.local.set(values, () => resolve());
    } catch (e) {
      resolve();
    }
  });
}

function flStorageRemove(keys) {
  try {
    const result = chrome.storage.local.remove(keys);
    if (result && typeof result.then === 'function') return result;
  } catch (e) {}
  return new Promise((resolve) => {
    try {
      chrome.storage.local.remove(keys, () => resolve());
    } catch (e) {
      resolve();
    }
  });
}

function flSafeSendRuntimeMessage(message) {
  try {
    const result = chrome.runtime.sendMessage(message);
    if (result && typeof result.then === 'function') {
      result.catch(() => {});
    }
  } catch (e) {}
}

function flIsVisible(el) {
  if (!el) return false;
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
}

function flFindChatInput() {
  const selectors = [
    'form#chat-input div[contenteditable="true"][aria-label="Chat input"]',
    '#chatinput div[contenteditable="true"][aria-label="Chat input"]',
    'textarea[placeholder*="Ask Lovable"]',
    'textarea[placeholder*="build a web app"]',
    'div[aria-label="Chat input"]',
    'textarea',
    'div[role="textbox"]',
    '[contenteditable="true"]'
  ];
  for (const selector of selectors) {
    const nodes = Array.from(document.querySelectorAll(selector));
    const input = nodes.find((node) => {
      if (!flIsVisible(node)) return false;
      if (node.tagName === 'TEXTAREA') return true;
      if (node.isContentEditable) return true;
      return (
        (node.getAttribute('role') || '').toLowerCase() === 'textbox' ||
        (node.getAttribute('aria-label') || '').toLowerCase().includes('chat')
      );
    });
    if (input) return input;
  }
  return null;
}

function flFindSendButton(chatInput) {
  const selectors = [
    'button#chatinput-send-message-button',
    'form#chat-input button[type="submit"]',
    'button[type="submit"]',
    'button[aria-label*="Send"]',
    'button[aria-label*="send"]',
    'button[data-testid*="send"]',
    'button svg[data-testid*="arrow"]'
  ];
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    const btn = el?.closest ? el.closest('button') : el;
    if (btn && flIsVisible(btn) && !btn.disabled) return btn;
  }
  if (chatInput) {
    const containers = [
      chatInput.closest('form'),
      chatInput.closest('[role="group"]'),
      chatInput.parentElement,
      chatInput.closest('div')
    ].filter(Boolean);
    for (const container of containers) {
      const buttons = Array.from(container.querySelectorAll('button')).filter((btn) => flIsVisible(btn) && !btn.disabled);
      const preferred = buttons.find((btn) => {
        const aria = (btn.getAttribute('aria-label') || '').trim().toLowerCase();
        const title = (btn.getAttribute('title') || '').trim().toLowerCase();
        const testid = (btn.getAttribute('data-testid') || '').trim().toLowerCase();
        return aria.includes('send') || aria.includes('submit') || title.includes('send') || testid.includes('send');
      });
      if (preferred) return preferred;
      const candidates = buttons.filter((btn) => {
        const text = (btn.textContent || '').trim().toLowerCase();
        const aria = (btn.getAttribute('aria-label') || '').trim().toLowerCase();
        return !(
          text === '+' ||
          text.includes('build') ||
          text.includes('voice') ||
          text.includes('micro') ||
          aria.includes('build') ||
          aria.includes('voice') ||
          aria.includes('micro')
        );
      });
      if (candidates.length) return candidates[candidates.length - 1];
    }
  }
  const buttons = Array.from(document.querySelectorAll('button'));
  return buttons.find((btn) => {
    const text = (btn.textContent || '').trim().toLowerCase();
    const aria = (btn.getAttribute('aria-label') || '').trim().toLowerCase();
    if (!flIsVisible(btn) || btn.disabled) return false;
    if (
      text === '+' ||
      text.includes('build') ||
      text.includes('voice') ||
      text.includes('micro') ||
      aria.includes('build') ||
      aria.includes('voice') ||
      aria.includes('micro')
    ) return false;
    return (
      text === 'send' ||
      text === 'enviar' ||
      aria.includes('send') ||
      aria.includes('enviar')
    );
  }) || null;
}

function flFindCancelButton() {
  const buttons = Array.from(document.querySelectorAll('button'));
  return buttons.find((btn) => {
    const text = (btn.textContent || '').trim().toLowerCase();
    const aria = (btn.getAttribute('aria-label') || '').trim().toLowerCase();
    return flIsVisible(btn) && (
      text.includes('cancel') ||
      text.includes('stop') ||
      text.includes('parar') ||
      aria.includes('cancel') ||
      aria.includes('stop') ||
      aria.includes('parar')
    );
  }) || null;
}

function flFindCreateProjectControl() {
  const selectors = [
    'a[href*="/projects/new"]',
    'a[href*="/new"]',
    'button[data-testid*="new-project"]',
    'button[data-testid*="create-project"]',
    'button[aria-label*="New project"]',
    'button[aria-label*="Create project"]',
    'button[aria-label*="Novo projeto"]',
    'button[aria-label*="Criar projeto"]'
  ];
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el && flIsVisible(el) && !el.disabled) return el;
  }
  const controls = Array.from(document.querySelectorAll('button, a'));
  return controls.find((el) => {
    const text = (el.textContent || '').trim().toLowerCase();
    const aria = (el.getAttribute('aria-label') || '').trim().toLowerCase();
    const href = (el.getAttribute('href') || '').trim().toLowerCase();
    return flIsVisible(el) && (
      text.includes('new project') ||
      text.includes('create project') ||
      text.includes('novo projeto') ||
      text.includes('criar projeto') ||
      text.includes('start building') ||
      aria.includes('new project') ||
      aria.includes('create project') ||
      aria.includes('novo projeto') ||
      aria.includes('criar projeto') ||
      href.includes('/projects/new')
    );
  }) || null;
}

function flSetChatInputValue(chatInput, value) {
  chatInput.focus();
  if (chatInput instanceof HTMLTextAreaElement || chatInput instanceof HTMLInputElement) {
    const prototype = Object.getPrototypeOf(chatInput);
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(chatInput, value);
    } else {
      chatInput.value = value;
    }
  } else {
    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(chatInput);
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand('delete', false);
      document.execCommand('insertText', false, value);
    } catch (e) {
      chatInput.innerHTML = '<p>' + value + '</p>';
      chatInput.textContent = value;
    }
  }
  chatInput.dispatchEvent(new InputEvent('beforeinput', {
    bubbles: true,
    data: value,
    inputType: 'insertText'
  }));
  chatInput.dispatchEvent(new InputEvent('input', {
    bubbles: true,
    data: value,
    inputType: 'insertText'
  }));
  chatInput.dispatchEvent(new Event('change', { bubbles: true }));
}

function flSubmitChatInput(chatInput) {
  const enterKeydown = new KeyboardEvent('keydown', {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    which: 13,
    bubbles: true,
    cancelable: true
  });
  const enterKeyup = new KeyboardEvent('keyup', {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    which: 13,
    bubbles: true,
    cancelable: true
  });

  chatInput.focus();
  chatInput.dispatchEvent(enterKeydown);
  chatInput.dispatchEvent(enterKeyup);

  if (chatInput instanceof HTMLTextAreaElement || chatInput instanceof HTMLInputElement) {
    chatInput.dispatchEvent(new KeyboardEvent('keypress', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    }));
  }

  const form = chatInput.closest('form');
  if (form && typeof form.requestSubmit === 'function') {
    try {
      form.requestSubmit();
      return true;
    } catch (e) {}
  }

  const sendButton = flFindSendButton(chatInput);
  if (sendButton) {
    sendButton.click();
    return true;
  }

  return false;
}

function flClearCreateProjectPending() {
  flStorageRemove(['fl_create_project_pending']);
  flCreateProjectRunning = false;
}

function flStartCancelPolling(attempt) {
  const cancelBtn = flFindCancelButton();
  if (cancelBtn) {
    cancelBtn.click();
    flClearCreateProjectPending();
    return;
  }
  if (attempt >= 30) {
    flClearCreateProjectPending();
    return;
  }
  setTimeout(() => flStartCancelPolling(attempt + 1), 500);
}

function flWaitAndSubmit(chatInput, attempt) {
  const sendButton = flFindSendButton(chatInput);
  if (sendButton && !sendButton.disabled && sendButton.getAttribute('aria-disabled') !== 'true') {
    sendButton.click();
    setTimeout(() => flStartCancelPolling(0), 700);
    return;
  }
  if (attempt >= 20) {
    const submitted = flSubmitChatInput(chatInput);
    if (!submitted) flClearCreateProjectPending();
    else setTimeout(() => flStartCancelPolling(0), 700);
    return;
  }
  setTimeout(() => flWaitAndSubmit(chatInput, attempt + 1), 150);
}

function flMaybeCreateProject() {
  if (flCreateProjectRunning) return;
  chrome.storage.local.get(['fl_create_project_pending'], (res) => {
    const pending = res.fl_create_project_pending;
    if (!pending || !pending.enabled) return;
    if (pending.targetHost && pending.targetHost !== window.location.hostname) return;
    if (Date.now() - Number(pending.createdAt || 0) > 120000) {
      flClearCreateProjectPending();
      return;
    }

    const createControl = flFindCreateProjectControl();
    if (createControl && !pending.projectOpened) {
      flCreateProjectRunning = true;
      try {
        flStorageSet({
          fl_create_project_pending: {
            ...pending,
            projectOpened: true
          }
        });
        createControl.click();
      } finally {
        flCreateProjectRunning = false;
      }
      return;
    }

    const chatInput = flFindChatInput();
    if (!chatInput) return;

    flCreateProjectRunning = true;
    try {
      flSetChatInputValue(chatInput, pending.prompt || '.');
      setTimeout(() => {
        try {
          flWaitAndSubmit(chatInput, 0);
        } catch (e) {
          flClearCreateProjectPending();
        }
      }, 250);
    } catch (e) {
      flClearCreateProjectPending();
    }
  });
}

// Ativa a interceptação automaticamente
setInterval(() => {
  const chatInput = flFindChatInput();
  if (chatInput && !chatInput.dataset.flIntercepted) {
    chatInput.dataset.flIntercepted = "true";

    chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        const prompt = (typeof chatInput.value === 'string' ? chatInput.value : chatInput.innerText).trim();
        if (prompt) {
          try {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            if (typeof chatInput.value === 'string') {
              chatInput.value = '';
            } else {
              chatInput.innerHTML = '<p><br></p>';
            }

            if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
              flSafeSendRuntimeMessage({
                action: "OFFICIAL_PROMPT_CAPTURED",
                prompt: prompt
              });
            }

            showCaptureFeedback();
          } catch (err) {}
        }
      }
    }, true);
  }
  flMaybeCreateProject();
}, 2000);

function showCaptureFeedback() {
  document.getElementById('fl-capture-toast')?.remove();

  const feedback = document.createElement('div');
  feedback.id = 'fl-capture-toast';
  feedback.style.cssText = `
    position: fixed;
    top: 24px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(16, 185, 129, 0.95);
    backdrop-filter: blur(8px);
    color: white;
    padding: 12px 20px;
    border-radius: 16px;
    font-size: 14px;
    font-weight: 600;
    font-family: 'Outfit', sans-serif;
    box-shadow: 0 10px 30px rgba(16, 185, 129, 0.4);
    z-index: 2147483647;
    display: flex;
    align-items: center;
    gap: 12px;
    animation: fl-slide-down 0.5s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
    border: 1px solid rgba(255, 255, 255, 0.2);
  `;

  feedback.innerHTML = `
    <div style="display: flex; align-items: center; gap: 8px;">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="20 6 9 17 4 12"></polyline>
      </svg>
      <span>Enviado via FreeLovable</span>
    </div>
    <div id="fl-toast-close" style="cursor: pointer; padding: 4px; display: flex; align-items: center; border-left: 1px solid rgba(255,255,255,0.2); margin-left: 4px;">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <line x1="18" y1="6" x2="6" y2="18"></line>
        <line x1="6" y1="6" x2="18" y2="18"></line>
      </svg>
    </div>
  `;

  if (!document.getElementById('fl-toast-styles')) {
    const style = document.createElement('style');
    style.id = 'fl-toast-styles';
    style.textContent = `
      @keyframes fl-slide-down {
        from { opacity: 0; transform: translate(-50%, -20px); }
        to { opacity: 1; transform: translate(-50%, 0); }
      }
      @keyframes fl-slide-up {
        to { opacity: 0; transform: translate(-50%, -20px); }
      }
    `;
    document.head.appendChild(style);
  }

  document.body.appendChild(feedback);

  const closeToast = () => {
    feedback.style.animation = 'fl-slide-up 0.4s forwards';
    setTimeout(() => feedback.remove(), 400);
  };

  document.getElementById('fl-toast-close').onclick = closeToast;
  setTimeout(closeToast, 5000);
}












hwFingerprint.js


﻿
async function generateHardwareFingerprint() {
  const components = [];
  try {
    components.push(
      "screen:" + screen.width + "x" + screen.height,
      "depth:" + screen.colorDepth,
      "pixelRatio:" + window.devicePixelRatio
    );
  } catch(e) {}
  try {
    components.push("platform:" + navigator.platform);
    components.push("cores:" + (navigator.hardwareConcurrency || "unknown"));
    components.push("memory:" + (navigator.deviceMemory || "unknown"));
    components.push("maxTouchPoints:" + (navigator.maxTouchPoints || 0));
    components.push("langs:" + (navigator.languages || [navigator.language]).join(","));
  } catch(e) {}
  try {
    components.push("tz:" + Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch(e) {}
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (gl) {
      const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
      if (debugInfo) {
        components.push("gpu:" + gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL));
        components.push("gpuVendor:" + gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL));
      }
      components.push("glVersion:" + gl.getParameter(gl.VERSION));
      components.push("maxTexture:" + gl.getParameter(gl.MAX_TEXTURE_SIZE));
      components.push("maxViewport:" + gl.getParameter(gl.MAX_VIEWPORT_DIMS).join(","));
    }
  } catch(e) {}
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 50;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.textBaseline = "top";
      ctx.font = "14px 'Arial'";
      ctx.fillStyle = "#f60";
      ctx.fillRect(125, 1, 62, 20);
      ctx.fillStyle = "#069";
      ctx.fillText("FLFingerprint", 2, 15);
      ctx.fillStyle = "rgba(102, 204, 0, 0.7)";
      ctx.fillText("FLFingerprint", 4, 17);
      components.push("canvas:" + canvas.toDataURL().substring(0, 100));
    }
  } catch(e) {}
  try {
    const audioCtx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 44100, 44100);
    const oscillator = audioCtx.createOscillator();
    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(10000, audioCtx.currentTime);
    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-50, audioCtx.currentTime);
    compressor.knee.setValueAtTime(40, audioCtx.currentTime);
    compressor.ratio.setValueAtTime(12, audioCtx.currentTime);
    compressor.attack.setValueAtTime(0, audioCtx.currentTime);
    compressor.release.setValueAtTime(0.25, audioCtx.currentTime);
    oscillator.connect(compressor);
    compressor.connect(audioCtx.destination);
    oscillator.start(0);

    const audioBuffer = await new Promise((resolve, reject) => {
      audioCtx.startRendering().then(resolve).catch(reject);
      setTimeout(() => reject(new Error("timeout")), 1000);
    });

    const audioData = audioBuffer.getChannelData(0);
    let audioHash = 0;
    for (let i = 4500; i < 5000; i++) {
      audioHash += Math.abs(audioData[i]);
    }
    components.push("audio:" + audioHash.toFixed(6));
  } catch(e) {}
  try {
    const testFonts = [
      "monospace", "sans-serif", "serif",
      "Courier New", "Georgia", "Helvetica", "Times New Roman",
      "Trebuchet MS", "Verdana", "Impact", "Comic Sans MS",
      "Segoe UI", "Tahoma", "Calibri", "Consolas",
      "Lucida Console", "Palatino Linotype"
    ];
    const canvas = document.createElement("canvas");
    canvas.width = 500;
    canvas.height = 50;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const baseWidths = {};
      const baseFonts = ["monospace", "sans-serif", "serif"];
      const testStr = "mmmmmmmmmmlli";

      baseFonts.forEach(bf => {
        ctx.font = "72px " + bf;
        baseWidths[bf] = ctx.measureText(testStr).width;
      });

      const detected = [];
      testFonts.forEach(font => {
        let found = false;
        baseFonts.forEach(bf => {
          ctx.font = "72px '" + font + "'," + bf;
          if (ctx.measureText(testStr).width !== baseWidths[bf]) found = true;
        });
        if (found) detected.push(font);
      });
      components.push("fonts:" + detected.join("|"));
    }
  } catch(e) {}
  const raw = components.join("||");
  const encoder = new TextEncoder();
  const data = encoder.encode(raw);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, "0")).join("");

  return hashHex;
}
let _cachedFingerprint = null;

async function getHardwareFingerprint() {
  if (_cachedFingerprint) return _cachedFingerprint;
  return new Promise(async (resolve) => {
    chrome.storage.local.get(["fl_hw_fingerprint"], async (res) => {
      if (res.fl_hw_fingerprint) {
        _cachedFingerprint = res.fl_hw_fingerprint;
        resolve(_cachedFingerprint);
      } else {
        try {
          const fp = await generateHardwareFingerprint();
          _cachedFingerprint = fp;
          chrome.storage.local.set({ fl_hw_fingerprint: fp });
          resolve(fp);
        } catch(e) {
          const fallback = crypto.randomUUID();
          _cachedFingerprint = fallback;
          chrome.storage.local.set({ fl_hw_fingerprint: fallback });
          resolve(fallback);
        }
      }
    });
  });
}



js.zip.min.js

/*!

JSZip v3.10.1 - A JavaScript class for generating and reading zip files
<http://stuartk.com/jszip>

(c) 2009-2016 Stuart Knightley <stuart [at] stuartk.com>
Dual licenced under the MIT license or GPLv3. See https://raw.github.com/Stuk/jszip/main/LICENSE.markdown.

JSZip uses the library pako released under the MIT license :
https://github.com/nodeca/pako/blob/main/LICENSE
*/

!function(e){if("object"==typeof exports&&"undefined"!=typeof module)module.exports=e();else if("function"==typeof define&&define.amd)define([],e);else{("undefined"!=typeof window?window:"undefined"!=typeof global?global:"undefined"!=typeof self?self:this).JSZip=e()}}(function(){return function s(a,o,h){function u(r,e){if(!o[r]){if(!a[r]){var t="function"==typeof require&&require;if(!e&&t)return t(r,!0);if(l)return l(r,!0);var n=new Error("Cannot find module '"+r+"'");throw n.code="MODULE_NOT_FOUND",n}var i=o[r]={exports:{}};a[r][0].call(i.exports,function(e){var t=a[r][1][e];return u(t||e)},i,i.exports,s,a,o,h)}return o[r].exports}for(var l="function"==typeof require&&require,e=0;e<h.length;e++)u(h[e]);return u}({1:[function(e,t,r){"use strict";var d=e("./utils"),c=e("./support"),p="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";r.encode=function(e){for(var t,r,n,i,s,a,o,h=[],u=0,l=e.length,f=l,c="string"!==d.getTypeOf(e);u<e.length;)f=l-u,n=c?(t=e[u++],r=u<l?e[u++]:0,u<l?e[u++]:0):(t=e.charCodeAt(u++),r=u<l?e.charCodeAt(u++):0,u<l?e.charCodeAt(u++):0),i=t>>2,s=(3&t)<<4|r>>4,a=1<f?(15&r)<<2|n>>6:64,o=2<f?63&n:64,h.push(p.charAt(i)+p.charAt(s)+p.charAt(a)+p.charAt(o));return h.join("")},r.decode=function(e){var t,r,n,i,s,a,o=0,h=0,u="data:";if(e.substr(0,u.length)===u)throw new Error("Invalid base64 input, it looks like a data url.");var l,f=3*(e=e.replace(/[^A-Za-z0-9+/=]/g,"")).length/4;if(e.charAt(e.length-1)===p.charAt(64)&&f--,e.charAt(e.length-2)===p.charAt(64)&&f--,f%1!=0)throw new Error("Invalid base64 input, bad content length.");for(l=c.uint8array?new Uint8Array(0|f):new Array(0|f);o<e.length;)t=p.indexOf(e.charAt(o++))<<2|(i=p.indexOf(e.charAt(o++)))>>4,r=(15&i)<<4|(s=p.indexOf(e.charAt(o++)))>>2,n=(3&s)<<6|(a=p.indexOf(e.charAt(o++))),l[h++]=t,64!==s&&(l[h++]=r),64!==a&&(l[h++]=n);return l}},{"./support":30,"./utils":32}],2:[function(e,t,r){"use strict";var n=e("./external"),i=e("./stream/DataWorker"),s=e("./stream/Crc32Probe"),a=e("./stream/DataLengthProbe");function o(e,t,r,n,i){this.compressedSize=e,this.uncompressedSize=t,this.crc32=r,this.compression=n,this.compressedContent=i}o.prototype={getContentWorker:function(){var e=new i(n.Promise.resolve(this.compressedContent)).pipe(this.compression.uncompressWorker()).pipe(new a("data_length")),t=this;return e.on("end",function(){if(this.streamInfo.data_length!==t.uncompressedSize)throw new Error("Bug : uncompressed data size mismatch")}),e},getCompressedWorker:function(){return new i(n.Promise.resolve(this.compressedContent)).withStreamInfo("compressedSize",this.compressedSize).withStreamInfo("uncompressedSize",this.uncompressedSize).withStreamInfo("crc32",this.crc32).withStreamInfo("compression",this.compression)}},o.createWorkerFrom=function(e,t,r){return e.pipe(new s).pipe(new a("uncompressedSize")).pipe(t.compressWorker(r)).pipe(new a("compressedSize")).withStreamInfo("compression",t)},t.exports=o},{"./external":6,"./stream/Crc32Probe":25,"./stream/DataLengthProbe":26,"./stream/DataWorker":27}],3:[function(e,t,r){"use strict";var n=e("./stream/GenericWorker");r.STORE={magic:"\0\0",compressWorker:function(){return new n("STORE compression")},uncompressWorker:function(){return new n("STORE decompression")}},r.DEFLATE=e("./flate")},{"./flate":7,"./stream/GenericWorker":28}],4:[function(e,t,r){"use strict";var n=e("./utils");var o=function(){for(var e,t=[],r=0;r<256;r++){e=r;for(var n=0;n<8;n++)e=1&e?3988292384^e>>>1:e>>>1;t[r]=e}return t}();t.exports=function(e,t){return void 0!==e&&e.length?"string"!==n.getTypeOf(e)?function(e,t,r,n){var i=o,s=n+r;e^=-1;for(var a=n;a<s;a++)e=e>>>8^i[255&(e^t[a])];return-1^e}(0|t,e,e.length,0):function(e,t,r,n){var i=o,s=n+r;e^=-1;for(var a=n;a<s;a++)e=e>>>8^i[255&(e^t.charCodeAt(a))];return-1^e}(0|t,e,e.length,0):0}},{"./utils":32}],5:[function(e,t,r){"use strict";r.base64=!1,r.binary=!1,r.dir=!1,r.createFolders=!0,r.date=null,r.compression=null,r.compressionOptions=null,r.comment=null,r.unixPermissions=null,r.dosPermissions=null},{}],6:[function(e,t,r){"use strict";var n=null;n="undefined"!=typeof Promise?Promise:e("lie"),t.exports={Promise:n}},{lie:37}],7:[function(e,t,r){"use strict";var n="undefined"!=typeof Uint8Array&&"undefined"!=typeof Uint16Array&&"undefined"!=typeof Uint32Array,i=e("pako"),s=e("./utils"),a=e("./stream/GenericWorker"),o=n?"uint8array":"array";function h(e,t){a.call(this,"FlateWorker/"+e),this._pako=null,this._pakoAction=e,this._pakoOptions=t,this.meta={}}r.magic="\b\0",s.inherits(h,a),h.prototype.processChunk=function(e){this.meta=e.meta,null===this._pako&&this._createPako(),this._pako.push(s.transformTo(o,e.data),!1)},h.prototype.flush=function(){a.prototype.flush.call(this),null===this._pako&&this._createPako(),this._pako.push([],!0)},h.prototype.cleanUp=function(){a.prototype.cleanUp.call(this),this._pako=null},h.prototype._createPako=function(){this._pako=new i[this._pakoAction]({raw:!0,level:this._pakoOptions.level||-1});var t=this;this._pako.onData=function(e){t.push({data:e,meta:t.meta})}},r.compressWorker=function(e){return new h("Deflate",e)},r.uncompressWorker=function(){return new h("Inflate",{})}},{"./stream/GenericWorker":28,"./utils":32,pako:38}],8:[function(e,t,r){"use strict";function A(e,t){var r,n="";for(r=0;r<t;r++)n+=String.fromCharCode(255&e),e>>>=8;return n}function n(e,t,r,n,i,s){var a,o,h=e.file,u=e.compression,l=s!==O.utf8encode,f=I.transformTo("string",s(h.name)),c=I.transformTo("string",O.utf8encode(h.name)),d=h.comment,p=I.transformTo("string",s(d)),m=I.transformTo("string",O.utf8encode(d)),_=c.length!==h.name.length,g=m.length!==d.length,b="",v="",y="",w=h.dir,k=h.date,x={crc32:0,compressedSize:0,uncompressedSize:0};t&&!r||(x.crc32=e.crc32,x.compressedSize=e.compressedSize,x.uncompressedSize=e.uncompressedSize);var S=0;t&&(S|=8),l||!_&&!g||(S|=2048);var z=0,C=0;w&&(z|=16),"UNIX"===i?(C=798,z|=function(e,t){var r=e;return e||(r=t?16893:33204),(65535&r)<<16}(h.unixPermissions,w)):(C=20,z|=function(e){return 63&(e||0)}(h.dosPermissions)),a=k.getUTCHours(),a<<=6,a|=k.getUTCMinutes(),a<<=5,a|=k.getUTCSeconds()/2,o=k.getUTCFullYear()-1980,o<<=4,o|=k.getUTCMonth()+1,o<<=5,o|=k.getUTCDate(),_&&(v=A(1,1)+A(B(f),4)+c,b+="up"+A(v.length,2)+v),g&&(y=A(1,1)+A(B(p),4)+m,b+="uc"+A(y.length,2)+y);var E="";return E+="\n\0",E+=A(S,2),E+=u.magic,E+=A(a,2),E+=A(o,2),E+=A(x.crc32,4),E+=A(x.compressedSize,4),E+=A(x.uncompressedSize,4),E+=A(f.length,2),E+=A(b.length,2),{fileRecord:R.LOCAL_FILE_HEADER+E+f+b,dirRecord:R.CENTRAL_FILE_HEADER+A(C,2)+E+A(p.length,2)+"\0\0\0\0"+A(z,4)+A(n,4)+f+b+p}}var I=e("../utils"),i=e("../stream/GenericWorker"),O=e("../utf8"),B=e("../crc32"),R=e("../signature");function s(e,t,r,n){i.call(this,"ZipFileWorker"),this.bytesWritten=0,this.zipComment=t,this.zipPlatform=r,this.encodeFileName=n,this.streamFiles=e,this.accumulate=!1,this.contentBuffer=[],this.dirRecords=[],this.currentSourceOffset=0,this.entriesCount=0,this.currentFile=null,this._sources=[]}I.inherits(s,i),s.prototype.push=function(e){var t=e.meta.percent||0,r=this.entriesCount,n=this._sources.length;this.accumulate?this.contentBuffer.push(e):(this.bytesWritten+=e.data.length,i.prototype.push.call(this,{data:e.data,meta:{currentFile:this.currentFile,percent:r?(t+100*(r-n-1))/r:100}}))},s.prototype.openedSource=function(e){this.currentSourceOffset=this.bytesWritten,this.currentFile=e.file.name;var t=this.streamFiles&&!e.file.dir;if(t){var r=n(e,t,!1,this.currentSourceOffset,this.zipPlatform,this.encodeFileName);this.push({data:r.fileRecord,meta:{percent:0}})}else this.accumulate=!0},s.prototype.closedSource=function(e){this.accumulate=!1;var t=this.streamFiles&&!e.file.dir,r=n(e,t,!0,this.currentSourceOffset,this.zipPlatform,this.encodeFileName);if(this.dirRecords.push(r.dirRecord),t)this.push({data:function(e){return R.DATA_DESCRIPTOR+A(e.crc32,4)+A(e.compressedSize,4)+A(e.uncompressedSize,4)}(e),meta:{percent:100}});else for(this.push({data:r.fileRecord,meta:{percent:0}});this.contentBuffer.length;)this.push(this.contentBuffer.shift());this.currentFile=null},s.prototype.flush=function(){for(var e=this.bytesWritten,t=0;t<this.dirRecords.length;t++)this.push({data:this.dirRecords[t],meta:{percent:100}});var r=this.bytesWritten-e,n=function(e,t,r,n,i){var s=I.transformTo("string",i(n));return R.CENTRAL_DIRECTORY_END+"\0\0\0\0"+A(e,2)+A(e,2)+A(t,4)+A(r,4)+A(s.length,2)+s}(this.dirRecords.length,r,e,this.zipComment,this.encodeFileName);this.push({data:n,meta:{percent:100}})},s.prototype.prepareNextSource=function(){this.previous=this._sources.shift(),this.openedSource(this.previous.streamInfo),this.isPaused?this.previous.pause():this.previous.resume()},s.prototype.registerPrevious=function(e){this._sources.push(e);var t=this;return e.on("data",function(e){t.processChunk(e)}),e.on("end",function(){t.closedSource(t.previous.streamInfo),t._sources.length?t.prepareNextSource():t.end()}),e.on("error",function(e){t.error(e)}),this},s.prototype.resume=function(){return!!i.prototype.resume.call(this)&&(!this.previous&&this._sources.length?(this.prepareNextSource(),!0):this.previous||this._sources.length||this.generatedError?void 0:(this.end(),!0))},s.prototype.error=function(e){var t=this._sources;if(!i.prototype.error.call(this,e))return!1;for(var r=0;r<t.length;r++)try{t[r].error(e)}catch(e){}return!0},s.prototype.lock=function(){i.prototype.lock.call(this);for(var e=this._sources,t=0;t<e.length;t++)e[t].lock()},t.exports=s},{"../crc32":4,"../signature":23,"../stream/GenericWorker":28,"../utf8":31,"../utils":32}],9:[function(e,t,r){"use strict";var u=e("../compressions"),n=e("./ZipFileWorker");r.generateWorker=function(e,a,t){var o=new n(a.streamFiles,t,a.platform,a.encodeFileName),h=0;try{e.forEach(function(e,t){h++;var r=function(e,t){var r=e||t,n=u[r];if(!n)throw new Error(r+" is not a valid compression method !");return n}(t.options.compression,a.compression),n=t.options.compressionOptions||a.compressionOptions||{},i=t.dir,s=t.date;t._compressWorker(r,n).withStreamInfo("file",{name:e,dir:i,date:s,comment:t.comment||"",unixPermissions:t.unixPermissions,dosPermissions:t.dosPermissions}).pipe(o)}),o.entriesCount=h}catch(e){o.error(e)}return o}},{"../compressions":3,"./ZipFileWorker":8}],10:[function(e,t,r){"use strict";function n(){if(!(this instanceof n))return new n;if(arguments.length)throw new Error("The constructor with parameters has been removed in JSZip 3.0, please check the upgrade guide.");this.files=Object.create(null),this.comment=null,this.root="",this.clone=function(){var e=new n;for(var t in this)"function"!=typeof this[t]&&(e[t]=this[t]);return e}}(n.prototype=e("./object")).loadAsync=e("./load"),n.support=e("./support"),n.defaults=e("./defaults"),n.version="3.10.1",n.loadAsync=function(e,t){return(new n).loadAsync(e,t)},n.external=e("./external"),t.exports=n},{"./defaults":5,"./external":6,"./load":11,"./object":15,"./support":30}],11:[function(e,t,r){"use strict";var u=e("./utils"),i=e("./external"),n=e("./utf8"),s=e("./zipEntries"),a=e("./stream/Crc32Probe"),l=e("./nodejsUtils");function f(n){return new i.Promise(function(e,t){var r=n.decompressed.getContentWorker().pipe(new a);r.on("error",function(e){t(e)}).on("end",function(){r.streamInfo.crc32!==n.decompressed.crc32?t(new Error("Corrupted zip : CRC32 mismatch")):e()}).resume()})}t.exports=function(e,o){var h=this;return o=u.extend(o||{},{base64:!1,checkCRC32:!1,optimizedBinaryString:!1,createFolders:!1,decodeFileName:n.utf8decode}),l.isNode&&l.isStream(e)?i.Promise.reject(new Error("JSZip can't accept a stream when loading a zip file.")):u.prepareContent("the loaded zip file",e,!0,o.optimizedBinaryString,o.base64).then(function(e){var t=new s(o);return t.load(e),t}).then(function(e){var t=[i.Promise.resolve(e)],r=e.files;if(o.checkCRC32)for(var n=0;n<r.length;n++)t.push(f(r[n]));return i.Promise.all(t)}).then(function(e){for(var t=e.shift(),r=t.files,n=0;n<r.length;n++){var i=r[n],s=i.fileNameStr,a=u.resolve(i.fileNameStr);h.file(a,i.decompressed,{binary:!0,optimizedBinaryString:!0,date:i.date,dir:i.dir,comment:i.fileCommentStr.length?i.fileCommentStr:null,unixPermissions:i.unixPermissions,dosPermissions:i.dosPermissions,createFolders:o.createFolders}),i.dir||(h.file(a).unsafeOriginalName=s)}return t.zipComment.length&&(h.comment=t.zipComment),h})}},{"./external":6,"./nodejsUtils":14,"./stream/Crc32Probe":25,"./utf8":31,"./utils":32,"./zipEntries":33}],12:[function(e,t,r){"use strict";var n=e("../utils"),i=e("../stream/GenericWorker");function s(e,t){i.call(this,"Nodejs stream input adapter for "+e),this._upstreamEnded=!1,this._bindStream(t)}n.inherits(s,i),s.prototype._bindStream=function(e){var t=this;(this._stream=e).pause(),e.on("data",function(e){t.push({data:e,meta:{percent:0}})}).on("error",function(e){t.isPaused?this.generatedError=e:t.error(e)}).on("end",function(){t.isPaused?t._upstreamEnded=!0:t.end()})},s.prototype.pause=function(){return!!i.prototype.pause.call(this)&&(this._stream.pause(),!0)},s.prototype.resume=function(){return!!i.prototype.resume.call(this)&&(this._upstreamEnded?this.end():this._stream.resume(),!0)},t.exports=s},{"../stream/GenericWorker":28,"../utils":32}],13:[function(e,t,r){"use strict";var i=e("readable-stream").Readable;function n(e,t,r){i.call(this,t),this._helper=e;var n=this;e.on("data",function(e,t){n.push(e)||n._helper.pause(),r&&r(t)}).on("error",function(e){n.emit("error",e)}).on("end",function(){n.push(null)})}e("../utils").inherits(n,i),n.prototype._read=function(){this._helper.resume()},t.exports=n},{"../utils":32,"readable-stream":16}],14:[function(e,t,r){"use strict";t.exports={isNode:"undefined"!=typeof Buffer,newBufferFrom:function(e,t){if(Buffer.from&&Buffer.from!==Uint8Array.from)return Buffer.from(e,t);if("number"==typeof e)throw new Error('The "data" argument must not be a number');return new Buffer(e,t)},allocBuffer:function(e){if(Buffer.alloc)return Buffer.alloc(e);var t=new Buffer(e);return t.fill(0),t},isBuffer:function(e){return Buffer.isBuffer(e)},isStream:function(e){return e&&"function"==typeof e.on&&"function"==typeof e.pause&&"function"==typeof e.resume}}},{}],15:[function(e,t,r){"use strict";function s(e,t,r){var n,i=u.getTypeOf(t),s=u.extend(r||{},f);s.date=s.date||new Date,null!==s.compression&&(s.compression=s.compression.toUpperCase()),"string"==typeof s.unixPermissions&&(s.unixPermissions=parseInt(s.unixPermissions,8)),s.unixPermissions&&16384&s.unixPermissions&&(s.dir=!0),s.dosPermissions&&16&s.dosPermissions&&(s.dir=!0),s.dir&&(e=g(e)),s.createFolders&&(n=_(e))&&b.call(this,n,!0);var a="string"===i&&!1===s.binary&&!1===s.base64;r&&void 0!==r.binary||(s.binary=!a),(t instanceof c&&0===t.uncompressedSize||s.dir||!t||0===t.length)&&(s.base64=!1,s.binary=!0,t="",s.compression="STORE",i="string");var o=null;o=t instanceof c||t instanceof l?t:p.isNode&&p.isStream(t)?new m(e,t):u.prepareContent(e,t,s.binary,s.optimizedBinaryString,s.base64);var h=new d(e,o,s);this.files[e]=h}var i=e("./utf8"),u=e("./utils"),l=e("./stream/GenericWorker"),a=e("./stream/StreamHelper"),f=e("./defaults"),c=e("./compressedObject"),d=e("./zipObject"),o=e("./generate"),p=e("./nodejsUtils"),m=e("./nodejs/NodejsStreamInputAdapter"),_=function(e){"/"===e.slice(-1)&&(e=e.substring(0,e.length-1));var t=e.lastIndexOf("/");return 0<t?e.substring(0,t):""},g=function(e){return"/"!==e.slice(-1)&&(e+="/"),e},b=function(e,t){return t=void 0!==t?t:f.createFolders,e=g(e),this.files[e]||s.call(this,e,null,{dir:!0,createFolders:t}),this.files[e]};function h(e){return"[object RegExp]"===Object.prototype.toString.call(e)}var n={load:function(){throw new Error("This method has been removed in JSZip 3.0, please check the upgrade guide.")},forEach:function(e){var t,r,n;for(t in this.files)n=this.files[t],(r=t.slice(this.root.length,t.length))&&t.slice(0,this.root.length)===this.root&&e(r,n)},filter:function(r){var n=[];return this.forEach(function(e,t){r(e,t)&&n.push(t)}),n},file:function(e,t,r){if(1!==arguments.length)return e=this.root+e,s.call(this,e,t,r),this;if(h(e)){var n=e;return this.filter(function(e,t){return!t.dir&&n.test(e)})}var i=this.files[this.root+e];return i&&!i.dir?i:null},folder:function(r){if(!r)return this;if(h(r))return this.filter(function(e,t){return t.dir&&r.test(e)});var e=this.root+r,t=b.call(this,e),n=this.clone();return n.root=t.name,n},remove:function(r){r=this.root+r;var e=this.files[r];if(e||("/"!==r.slice(-1)&&(r+="/"),e=this.files[r]),e&&!e.dir)delete this.files[r];else for(var t=this.filter(function(e,t){return t.name.slice(0,r.length)===r}),n=0;n<t.length;n++)delete this.files[t[n].name];return this},generate:function(){throw new Error("This method has been removed in JSZip 3.0, please check the upgrade guide.")},generateInternalStream:function(e){var t,r={};try{if((r=u.extend(e||{},{streamFiles:!1,compression:"STORE",compressionOptions:null,type:"",platform:"DOS",comment:null,mimeType:"application/zip",encodeFileName:i.utf8encode})).type=r.type.toLowerCase(),r.compression=r.compression.toUpperCase(),"binarystring"===r.type&&(r.type="string"),!r.type)throw new Error("No output type specified.");u.checkSupport(r.type),"darwin"!==r.platform&&"freebsd"!==r.platform&&"linux"!==r.platform&&"sunos"!==r.platform||(r.platform="UNIX"),"win32"===r.platform&&(r.platform="DOS");var n=r.comment||this.comment||"";t=o.generateWorker(this,r,n)}catch(e){(t=new l("error")).error(e)}return new a(t,r.type||"string",r.mimeType)},generateAsync:function(e,t){return this.generateInternalStream(e).accumulate(t)},generateNodeStream:function(e,t){return(e=e||{}).type||(e.type="nodebuffer"),this.generateInternalStream(e).toNodejsStream(t)}};t.exports=n},{"./compressedObject":2,"./defaults":5,"./generate":9,"./nodejs/NodejsStreamInputAdapter":12,"./nodejsUtils":14,"./stream/GenericWorker":28,"./stream/StreamHelper":29,"./utf8":31,"./utils":32,"./zipObject":35}],16:[function(e,t,r){"use strict";t.exports=e("stream")},{stream:void 0}],17:[function(e,t,r){"use strict";var n=e("./DataReader");function i(e){n.call(this,e);for(var t=0;t<this.data.length;t++)e[t]=255&e[t]}e("../utils").inherits(i,n),i.prototype.byteAt=function(e){return this.data[this.zero+e]},i.prototype.lastIndexOfSignature=function(e){for(var t=e.charCodeAt(0),r=e.charCodeAt(1),n=e.charCodeAt(2),i=e.charCodeAt(3),s=this.length-4;0<=s;--s)if(this.data[s]===t&&this.data[s+1]===r&&this.data[s+2]===n&&this.data[s+3]===i)return s-this.zero;return-1},i.prototype.readAndCheckSignature=function(e){var t=e.charCodeAt(0),r=e.charCodeAt(1),n=e.charCodeAt(2),i=e.charCodeAt(3),s=this.readData(4);return t===s[0]&&r===s[1]&&n===s[2]&&i===s[3]},i.prototype.readData=function(e){if(this.checkOffset(e),0===e)return[];var t=this.data.slice(this.zero+this.index,this.zero+this.index+e);return this.index+=e,t},t.exports=i},{"../utils":32,"./DataReader":18}],18:[function(e,t,r){"use strict";var n=e("../utils");function i(e){this.data=e,this.length=e.length,this.index=0,this.zero=0}i.prototype={checkOffset:function(e){this.checkIndex(this.index+e)},checkIndex:function(e){if(this.length<this.zero+e||e<0)throw new Error("End of data reached (data length = "+this.length+", asked index = "+e+"). Corrupted zip ?")},setIndex:function(e){this.checkIndex(e),this.index=e},skip:function(e){this.setIndex(this.index+e)},byteAt:function(){},readInt:function(e){var t,r=0;for(this.checkOffset(e),t=this.index+e-1;t>=this.index;t--)r=(r<<8)+this.byteAt(t);return this.index+=e,r},readString:function(e){return n.transformTo("string",this.readData(e))},readData:function(){},lastIndexOfSignature:function(){},readAndCheckSignature:function(){},readDate:function(){var e=this.readInt(4);retur





manifest.json

{
  "manifest_version": 3,
  "name": "FreeLovable",
  "version": "3.5",
  "description": "Seu Lovable ilimitado, direto da sua conta, de qualquer dispositivo!",
  "permissions": ["storage", "activeTab", "scripting", "tabs", "sidePanel", "alarms"],
  "host_permissions": [
    "https://*.lovable.dev/*",
    "https://api.lovable.dev/*",
    "https://lovable-api.com/*",
    "https://lovable.dev/*",
    "https://*.lovable.app/*",
    "https://api.lovable.app/*",
    "https://lovable.app/*",
    "https://api.freelovable.com.br/*",
    "https://*.google.com/*",
    "https://*.googleapis.com/*"
  ],
  "icons": {
    "16": "icon.png",
    "48": "icon.png",
    "128": "icon.png"
  },
  "action": {
    "default_icon": {
      "16": "icon.png",
      "48": "icon.png",
      "128": "icon.png"
    }
  },
  "side_panel": {
    "default_path": "sidepanel.html"
  },
  "background": { "service_worker": "background.js" },
  "content_scripts": [{
    "matches": [
      "https://*.lovable.dev/*",
      "https://lovable.dev/*",
      "https://api.lovable.dev/*",
      "https://*.lovable.app/*",
      "https://lovable.app/*",
      "https://api.lovable.app/*"
    ],
    "js": ["content.js"],
    "run_at": "document_start"
  }],
  "web_accessible_resources": [{
    "resources": ["pageHook.js"],
    "matches": [
      "https://*.lovable.dev/*",
      "https://lovable.dev/*",
      "https://*.lovable.app/*",
      "https://lovable.app/*"
    ]
  }]
}




pageHook.js
(function () {
console.log("[FreeLovable] Iniciando");

let capturedToken = null;
let capturedProjectId = null;

function getProjectFromPage(){
  try{
    const m = window.location.pathname.match(/projects\/([0-9a-fA-F-]{36})/i);
    return m ? m[1] : null;
  }catch{ return null; }
}

function extractProjectIdFromUrl(url){
  try{
    const m = String(url).match(/projects\/([0-9a-fA-F-]{36})/i);
    return m ? m[1] : null;
  }catch{ return null; }
}

function getLatestTokenFromStorage() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf('sb-') === 0 && k.indexOf('-auth-token') > 0) {
        const d = JSON.parse(localStorage.getItem(k));
        if (d && d.access_token) {
          return d.access_token;
        }
      }
    }
  } catch(e) {}
  return null;
}

function notifyFound(token, projectId, force = false){
  const newProject = projectId || getProjectFromPage();
  let normalizedToken = typeof token === "string" ? token.replace(/^Bearer\s+/i, "").trim() : null;
  if (!normalizedToken) {
    normalizedToken = getLatestTokenFromStorage();
  }
  let changed = false;
  if(normalizedToken && normalizedToken !== capturedToken){ capturedToken = normalizedToken; changed = true; }
  if(newProject && newProject !== capturedProjectId){ capturedProjectId = newProject; changed = true; }
  if(!changed && !force) return;
  console.log("[FreeLovable] ✅ Token capturado!", capturedToken || "null");
  console.log("[FreeLovable] ProjectId:", capturedProjectId);
  window.postMessage({ type:"lovableTokenFound", token:capturedToken, projectId:capturedProjectId, sourceHost: window.location.hostname },"*");
}

window.addEventListener("message", (event)=>{
  if(event.source !== window) return;
  if(!event.data || event.data.type !== "lovableRequestToken") return;
  notifyFound(capturedToken, getProjectFromPage() || capturedProjectId, true);
});

(function wrapFetch(){
  try{
    const originalFetch = window.fetch;
    window.fetch = async function(...args){
      try{
        let reqUrl = typeof args[0] === "string" ? args[0] : ((args[0] && args[0].url) || "");
        let opts = args[1] || {};
        let auth = null;
        if(args[0] instanceof Request){
          reqUrl = args[0].url || reqUrl;
          auth = (args[0].headers && typeof args[0].headers.get === "function") ? (args[0].headers.get("Authorization") || args[0].headers.get("authorization")) : null;
        }
        if(opts.headers){
          if(opts.headers instanceof Headers) auth = opts.headers.get("Authorization");
          else if(typeof opts.headers === "object") auth = opts.headers.Authorization || opts.headers.authorization;
        }
        const pid = extractProjectIdFromUrl(reqUrl);
        if(auth && auth.startsWith("Bearer ")){
          const rawToken = auth.slice(7);
          notifyFound(rawToken, pid);
        }
      }catch(e){}
      return originalFetch.apply(this,args);
    };
  }catch(e){ console.warn("[FreeLovable] erro fetch",e); }
})();

(function wrapXHR(){
  try{
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.open = function(method,url){
      this._lovable_url = url;
      return origOpen.apply(this,arguments);
    };
    XMLHttpRequest.prototype.setRequestHeader = function(name,value){
      if(name && name.toLowerCase()==="authorization" && value && value.startsWith("Bearer ")){
        const rawToken = value.slice(7);
        notifyFound(rawToken, extractProjectIdFromUrl(this._lovable_url));
      }
      return origSetHeader.apply(this,arguments);
    };
  }catch(e){ console.warn("[FreeLovable] erro xhr",e); }
})();

setInterval(()=>{
  const p = getProjectFromPage();
  const t = getLatestTokenFromStorage();
  notifyFound(t, p);
},2000);

})();




sidepanel.css



@import url('https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700;800&display=swap');

* { box-sizing: border-box; margin: 0; padding: 0; font-family: inherit; }

:root {
  --fl-bg: #09090b;
  --fl-bg-elevated: #09090b;
  --fl-bg-surface: #18181b;
  --fl-bg-hover: #27272a;
  --fl-border: #27272a;
  --fl-border-hover: rgba(139, 92, 246, 0.4);
  --fl-text-primary: #fafafa;
  --fl-text-secondary: #a1a1aa;
  --fl-text-muted: #71717a;
  --fl-accent: #8b5cf6;
  --fl-accent-hover: #7c3aed;
  --fl-accent-glow: rgba(139, 92, 246, 0.25);
  --fl-accent-subtle: rgba(139, 92, 246, 0.1);
  --fl-success: #10b981;
  --fl-success-bg: rgba(16, 185, 129, 0.1);
  --fl-warning: #f59e0b;
  --fl-warning-bg: rgba(245, 158, 11, 0.1);
  --fl-danger: #ef4444;
  --fl-danger-bg: rgba(239, 68, 68, 0.1);
  --fl-radius: 12px;
  --fl-radius-sm: 8px;
  --fl-radius-xs: 6px;
  --fl-transition: 0.2s ease;
}

body {
  font-family: 'Outfit', -apple-system, BlinkMacSystemFont, sans-serif;
  background: var(--fl-bg);
  color: var(--fl-text-primary);
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* Suavidade na troca de temas */
  transition: background-color 0.4s ease, color 0.4s ease, border-color 0.4s ease;
}

html, body, #sp-root {
  height: 100%;
}

#sp-root {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

body.sp-light {
  --fl-bg: #e4e4e7;
  --fl-bg-elevated: #f4f4f5;
  --fl-bg-surface: #ffffff;
  --fl-bg-hover: #d4d4d8;
  --fl-border: #d4d4d8;
  --fl-border-hover: #a1a1aa;
  --fl-text-primary: #09090b;
  --fl-text-secondary: #3f3f46;
  --fl-text-muted: #71717a;
  --fl-accent: #2563eb;
  --fl-accent-hover: #1d4ed8;
  --fl-accent-glow: rgba(37, 99, 235, 0.1);
  --fl-accent-subtle: rgba(37, 99, 235, 0.05);
  --fl-success: #16a34a;
  --fl-success-bg: rgba(22, 163, 74, 0.08);
  --fl-warning: #ea580c;
  --fl-warning-bg: rgba(234, 88, 12, 0.08);
  --fl-danger: #dc2626;
  --fl-danger-bg: rgba(220, 38, 38, 0.08);
}
body.sp-light .sp-badge {
  background: linear-gradient(135deg, #7c3aed, #ec4899) !important;
}
body.sp-light .sp-header,
body.sp-light .sp-footer {
  box-shadow: 0 1px 3px rgba(0,0,0,0.04);
}

@keyframes sp-fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
body { animation: sp-fadeIn 0.4s ease-out; }

.sp-header {
  padding: 14px 16px;
  background: var(--fl-bg-elevated);
  border-bottom: 1px solid var(--fl-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.sp-brand { display: flex; align-items: center; gap: 6px; }
.sp-brand-text { 
  font-size: 16px; 
  font-weight: 600; 
  letter-spacing: -0.02em;
  background: linear-gradient(135deg, #f97316, #ec4899, #8b5cf6);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
}
.sp-badge { font-size: 9px; font-weight: 700; padding: 3px 8px; border-radius: 6px; background: var(--fl-bg-hover); color: var(--fl-text-primary); border: 1px solid var(--fl-border); letter-spacing: 0.06em; text-transform: uppercase; }

.sp-header-actions { display: flex; align-items: center; gap: 2px; }
.sp-icon-btn { 
  width: 34px; 
  height: 34px; 
  border: 1px solid var(--fl-border); 
  background: var(--fl-bg-surface); 
  border-radius: 10px; 
  cursor: pointer; 
  display: flex; 
  align-items: center; 
  justify-content: center; 
  font-size: 14px; 
  transition: all var(--fl-transition); 
  color: var(--fl-text-muted); 
  position: relative; 
  box-shadow: 0 2px 5px rgba(0,0,0,0.1), inset 0 1px 0 rgba(255,255,255,0.05);
}
.sp-icon-btn:hover { 
  background: var(--fl-bg-hover); 
  border-color: var(--fl-border-hover); 
  color: var(--fl-text-primary); 
  transform: translateY(-1px);
  box-shadow: 0 4px 10px rgba(0,0,0,0.15);
}
.sp-notif-badge { position: absolute; top: -3px; right: -3px; width: 16px; height: 16px; border-radius: 50%; background: linear-gradient(135deg, #ef4444, #dc2626); color: #fff; font-size: 8px; font-weight: 800; display: flex; align-items: center; justify-content: center; }

.sp-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  padding: 16px;
  display: flex;
  flex-direction: column;
}

.sp-license-gate { text-align: center; padding: 40px 16px; }
.sp-lock-icon { font-size: 40px; margin-bottom: 16px; }
.sp-gate-title { font-size: 17px; font-weight: 700; margin-bottom: 6px; }
.sp-gate-desc { font-size: 13px; color: var(--fl-text-secondary); margin-bottom: 20px; }
.sp-textarea { width: 100%; background: var(--fl-bg-surface); border: 1px solid var(--fl-border); border-radius: var(--fl-radius); padding: 12px; color: var(--fl-text-primary); font-size: 13px; resize: vertical; min-height: 80px; outline: none; transition: border-color var(--fl-transition), box-shadow var(--fl-transition); font-family: 'Outfit', sans-serif; }
.sp-textarea:focus { border-color: var(--fl-accent); box-shadow: 0 0 0 3px var(--fl-accent-subtle); }
.sp-textarea::placeholder { color: var(--fl-text-muted); }
.sp-btn-primary { width: 100%; padding: 12px; border: none; border-radius: var(--fl-radius-sm); background: var(--fl-text-primary); color: var(--fl-bg); font-size: 14px; font-weight: 600; cursor: pointer; transition: all var(--fl-transition); margin-top: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
.sp-btn-primary:hover { opacity: 0.9; transform: translateY(-1px); box-shadow: 0 4px 6px rgba(0,0,0,0.1); }
.sp-btn-primary:disabled { opacity: 0.5; cursor: not-allowed; transform: none; }
.sp-log { font-size: 12px; margin-top: 10px; font-weight: 600; text-align: center; min-height: 18px; }
.sp-log-success { color: var(--fl-success); }
.sp-log-error { color: var(--fl-danger); }
.sp-log-info { color: var(--fl-accent); }

.sp-profile-card { 
  background: var(--fl-bg-surface); 
  border: 1px solid var(--fl-border); 
  border-radius: 18px; 
  padding: 18px; 
  margin-bottom: 16px; 
  transition: all 0.4s cubic-bezier(0.165, 0.84, 0.44, 1);
  box-shadow: 
    0 4px 20px rgba(0, 0, 0, 0.08),
    inset 0 0 0 1px rgba(255, 255, 255, 0.05);
  position: relative;
  overflow: hidden;
  backdrop-filter: blur(12px);
}
.sp-profile-card:hover { 
  border-color: var(--fl-border-hover); 
  transform: translateY(-2px);
  box-shadow: 
    0 10px 30px rgba(0, 0, 0, 0.12),
    inset 0 0 0 1px rgba(255, 255, 255, 0.1);
}
.sp-profile-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; flex-wrap: wrap; }
.sp-profile-name { font-size: 14px; font-weight: 700; color: var(--fl-text-primary); }
.sp-status-badge { 
  font-size: 11px; 
  font-weight: 600; 
  padding: 4px 12px; 
  border-radius: 8px; 
  letter-spacing: 0.02em; 
  text-transform: uppercase; 
  cursor: pointer; 
  transition: all 0.2s; 
  white-space: nowrap;
}
.sp-status-badge:hover { filter: brightness(1.1); transform: translateY(-1px); }
.sp-badge-test { background: var(--fl-warning-bg); color: var(--fl-warning); border: 1px solid rgba(241,250,140,0.15); }
.sp-badge-pro { background: var(--fl-success-bg); color: var(--fl-success); border: 1px solid rgba(80,250,123,0.15); }
.sp-sync-status { font-size: 12px; font-weight: 500; }
.sp-sync-ok { color: var(--fl-success); }
.sp-sync-waiting { color: var(--fl-warning); }

.sp-trial-countdown { 
  display: flex; 
  flex-direction: column; 
  gap: 6px; 
  padding: 12px; 
  border-radius: var(--fl-radius-sm); 
  background: rgba(255,255,255,0.02); 
  border: 1px solid var(--fl-border); 
  margin-top: 8px;
  box-shadow: inset 0 2px 4px rgba(0,0,0,0.1);
}
.sp-countdown-row { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.sp-countdown-label { color: var(--fl-text-secondary); font-weight: 500; }
.sp-countdown-time { margin-left: auto; font-family: 'SF Mono', monospace; font-size: 13px; font-weight: 700; color: var(--fl-accent); }
.sp-trial-bar { width: 100%; height: 5px; border-radius: 5px; background: var(--fl-bg-hover); overflow: hidden; }
.sp-trial-bar-fill { height: 100%; border-radius: 5px; background: var(--fl-accent); transition: width 1s ease; }
.sp-trial-bar-fill.sp-bar-urgent { background: linear-gradient(90deg, #ef4444, #f97316); animation: sp-shimmer 1.5s ease infinite; }
@keyframes sp-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }

.sp-attach-preview { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 6px; max-height: 100px; overflow-y: auto; }
.sp-attach-item { position: relative; display: flex; align-items: center; justify-content: center; gap: 5px; padding: 4px 7px; background: var(--fl-bg-surface); border: 1px solid var(--fl-border); border-radius: 6px; font-size: 10px; color: var(--fl-text-secondary); max-width: 160px; animation: sp-fade-in 0.2s ease; }
.sp-attach-thumb { width: 24px; height: 24px; border-radius: 4px; object-fit: cover; flex-shrink: 0; }
.sp-attach-icon { width: 24px; height: 24px; border-radius: 4px; background: var(--fl-bg-hover); display: flex; align-items: center; justify-content: center; font-size: 12px; flex-shrink: 0; }
.sp-attach-info { display: flex; flex-direction: column; min-width: 0; }
.sp-attach-name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 80px; color: var(--fl-text-primary); font-size: 9px; }
.sp-attach-size { font-size: 8px; color: var(--fl-text-muted); }
.sp-attach-remove { position: absolute; top: -3px; right: -3px; width: 14px; height: 14px; border-radius: 50%; background: var(--fl-danger); color: #fff; border: none; cursor: pointer; font-size: 8px; display: flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 0.2s; }
.sp-attach-item:hover .sp-attach-remove { opacity: 1; }
.sp-attach-uploading { opacity: 0.6; }
.sp-attach-btn { width: 32px; height: 32px; border: 1px dashed var(--fl-border); background: var(--fl-bg-surface); border-radius: var(--fl-radius-xs); cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all var(--fl-transition); color: var(--fl-text-muted); font-size: 14px; flex-shrink: 0; }
.sp-attach-btn:hover { background: var(--fl-accent-subtle); border-color: rgba(189,147,249,0.3); color: var(--fl-accent); }

.sp-action-bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; gap: 6px; }
.sp-action-left { display: flex; align-items: center; gap: 6px; }
.sp-action-center { display: flex; align-items: center; gap: 4px; }
.sp-toggle { position: relative; width: 34px; height: 18px; cursor: pointer; flex-shrink: 0; }
.sp-toggle input { opacity: 0; width: 0; height: 0; position: absolute; }
.sp-toggle-slider { position: absolute; inset: 0; border-radius: 18px; background: var(--fl-bg-hover); border: 1px solid var(--fl-border); transition: all 0.3s ease; }
.sp-toggle-slider::before { content: ''; position: absolute; width: 14px; height: 14px; border-radius: 50%; background: var(--fl-text-muted); top: 1px; left: 1px; transition: all 0.3s ease; }
.sp-toggle input:checked + .sp-toggle-slider { background: var(--fl-accent-subtle); border-color: rgba(189,147,249,0.3); }
.sp-toggle input:checked + .sp-toggle-slider::before { transform: translateX(16px); background: var(--fl-accent); box-shadow: 0 0 6px var(--fl-accent-glow); }
.sp-toggle-label { font-size: 10px; font-weight: 600; color: var(--fl-text-muted); text-transform: uppercase; letter-spacing: 0.06em; }
.sp-tool-btn { width: 32px; height: 32px; border: 1px solid var(--fl-border); background: var(--fl-bg-surface); border-radius: var(--fl-radius-xs); cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all var(--fl-transition); color: var(--fl-text-muted); }
.sp-tool-btn:hover { background: var(--fl-accent-subtle); border-color: rgba(139, 92, 246, 0.2); color: var(--fl-accent); }
.sp-tool-btn:disabled { opacity: 0.35; cursor: not-allowed; }
.sp-tool-btn.sp-shield-active { background: var(--fl-success-bg); border-color: rgba(16, 185, 129, 0.3); color: var(--fl-success); }
.sp-tool-loading { animation: sp-spin 0.8s linear infinite; }
@keyframes sp-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
.sp-send-btn { padding: 7px 18px; border: none; border-radius: var(--fl-radius-sm); background: var(--fl-text-primary); color: var(--fl-bg); font-size: 13px; font-weight: 600; cursor: pointer; transition: all var(--fl-transition); box-shadow: 0 1px 2px rgba(0,0,0,0.1); }
.sp-send-btn:hover { opacity: 0.9; transform: translateY(-1px); }
.sp-send-btn:disabled { opacity: 0.5; pointer-events: none; }

.sp-shortcuts-title { display: block; text-align: center; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.12em; color: var(--fl-text-muted); margin-bottom: 10px; margin-top: 4px; }
.sp-shortcuts-wrap summary::-webkit-details-marker { display: none; }
.sp-shortcuts-wrap summary { list-style: none; transition: color 0.2s; }
.sp-shortcuts-wrap summary:hover { color: var(--fl-text-secondary); }
.sp-shortcuts-wrap summary .sp-details-arrow { transition: transform 0.2s ease; margin-left: 2px; }
.sp-shortcuts-wrap[open] summary .sp-details-arrow { transform: rotate(180deg); }
.sp-shortcuts-wrap[open] summary { margin-bottom: 12px; }
.sp-shortcuts-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; }
.sp-chip { 
  padding: 8px 6px; 
  border-radius: 10px; 
  border: 1px solid var(--fl-border); 
  background: var(--fl-bg-surface); 
  color: var(--fl-text-secondary); 
  font-size: 10px; 
  font-weight: 500; 
  cursor: pointer; 
  transition: all var(--fl-transition); 
  text-align: center; 
  white-space: nowrap; 
  overflow: hidden; 
  text-overflow: ellipsis; 
  display: flex; 
  align-items: center; 
  justify-content: center; 
  gap: 4px;
  box-shadow: 0 2px 4px rgba(0,0,0,0.05), inset 0 1px 0 rgba(255,255,255,0.02);
}
.sp-chip:hover { 
  background: var(--fl-bg-hover); 
  border-color: var(--fl-border-hover); 
  color: var(--fl-accent); 
  transform: translateY(-1px);
  box-shadow: 0 4px 8px rgba(0,0,0,0.1);
}
.sp-chip svg { flex-shrink: 0; width: 12px; height: 12px; }

.sp-alert-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.6); display: flex; align-items: center; justify-content: center; z-index: 100; backdrop-filter: blur(8px); animation: sp-fadeIn 0.2s ease; }
.sp-alert-box { background: var(--fl-bg-surface); border: 1px solid var(--fl-border); border-radius: var(--fl-radius); padding: 24px 20px; text-align: center; width: 85%; max-width: 280px; animation: sp-scaleIn 0.3s cubic-bezier(0.34,1.56,0.64,1); }
.sp-alert-icon { font-size: 36px; margin-bottom: 10px; }
.sp-alert-title { font-size: 15px; font-weight: 700; margin-bottom: 6px; }
.sp-history-text { font-size: 14px; color: var(--fl-text-primary); margin-bottom: 8px; line-height: 1.5; word-break: break-word; font-weight: 500; }
.sp-alert-ok { padding: 8px 28px; border: none; border-radius: var(--fl-radius-sm); background: var(--fl-text-primary); color: var(--fl-bg); font-size: 13px; font-weight: 600; cursor: pointer; }

.sp-notif-panel { position: fixed; top: 52px; right: 8px; left: 8px; background: var(--fl-bg-surface); border: 1px solid var(--fl-border); border-radius: var(--fl-radius); box-shadow: 0 16px 48px -12px rgba(0,0,0,0.5); z-index: 50; max-height: 300px; overflow-y: auto; animation: sp-slide-down 0.2s ease; }
@keyframes sp-slide-down { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }
.sp-notif-header { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; border-bottom: 1px solid var(--fl-border); font-size: 13px; font-weight: 700; }
.sp-notif-close { border: none; background: none; cursor: pointer; font-size: 13px; color: var(--fl-text-muted); padding: 4px 8px; border-radius: 6px; }
.sp-notif-close:hover { background: var(--fl-bg-hover); color: var(--fl-text-primary); }
.sp-notif-list { padding: 8px; }
.sp-notif-empty { text-align: center; color: var(--fl-text-muted); font-size: 12px; padding: 16px 0; margin: 0; }
.sp-notif-item { padding: 10px 12px; border-radius: var(--fl-radius-sm); background: var(--fl-bg-hover); margin-bottom: 5px; border: 1px solid var(--fl-border); }
.sp-notif-item-title { font-size: 12px; font-weight: 700; margin-bottom: 2px; }
.sp-notif-item-msg { font-size: 11px; color: var(--fl-text-secondary); margin-bottom: 4px; line-height: 1.4; }
.sp-notif-item-date { font-size: 10px; color: var(--fl-text-muted); }
.sp-notif-link { font-size: 11px; color: var(--fl-accent); text-decoration: none; font-weight: 600; }

 .sp-footer { padding: 10px 16px; border-top: 1px solid var(--fl-border); display: flex; align-items: center; justify-content: center; flex-shrink: 0; font-size: 10px; color: var(--fl-text-muted); }
.sp-footer-badge { font-size: 9px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.08); padding: 2px 8px; border-radius: 99px; }
.sp-back-to-popup { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--fl-text-muted); background: none; border: 1px solid var(--fl-border); border-radius: var(--fl-radius-xs); padding: 4px 10px; cursor: pointer; transition: all var(--fl-transition); font-family: inherit; }
.sp-back-to-popup:hover { background: var(--fl-bg-hover); color: var(--fl-text-primary); border-color: var(--fl-border-hover); }

 .sp-support-link { 
  display: inline-flex; 
  align-items: center; 
  justify-content: center; 
  gap: 8px; 
  color: var(--fl-text-primary); 
  text-decoration: none; 
  font-size: 13px; 
  font-weight: 700; 
  transition: all var(--fl-transition); 
  margin: 0 auto; 
  padding: 8px 24px;
  background: var(--fl-bg-surface);
  border: 1px solid var(--fl-border);
  border-radius: 12px;
  box-shadow: 0 4px 12px rgba(0,0,0,0.1);
}
.sp-support-link:hover { 
  color: var(--fl-accent); 
  border-color: var(--fl-accent);
  transform: translateY(-1px);
  box-shadow: 0 6px 15px rgba(0,0,0,0.15);
}
.sp-support-link svg { width: 14px; height: 14px; }


.sp-modal-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.7); z-index: 9999; display: flex; align-items: center; justify-content: center; backdrop-filter: blur(4px); animation: sp-fadeIn 0.2s ease; }
.sp-modal { 
  background: var(--fl-bg-elevated); 
  border: 1px solid var(--fl-border); 
  border-radius: 24px; 
  max-width: 340px; 
  width: 90%; 
  padding: 24px; 
  box-shadow: 0 30px 60px -12px rgba(0,0,0,0.5), inset 0 0 0 1px rgba(255,255,255,0.05); 
  animation: sp-scaleIn 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
  backdrop-filter: blur(20px);
}
.sp-modal-icon { width: 40px; height: 40px; border-radius: 10px; background: var(--fl-warning-bg); border: 1px solid rgba(241,250,140,0.15); display: flex; align-items: center; justify-content: center; font-size: 20px; margin: 0 auto 12px; }
.sp-modal-title { font-size: 14px; font-weight: 700; color: var(--fl-text-primary); text-align: center; margin-bottom: 10px; }
.sp-modal-body { font-size: 11px; color: var(--fl-text-secondary); line-height: 1.6; margin-bottom: 16px; }
.sp-modal-body strong { color: var(--fl-warning); }
.sp-modal-step { display: flex; gap: 8px; margin-bottom: 8px; align-items: flex-start; }
.sp-modal-step-num { min-width: 20px; height: 20px; border-radius: 50%; background: var(--fl-accent-subtle); border: 1px solid rgba(189,147,249,0.2); color: var(--fl-accent); font-size: 10px; font-weight: 700; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.sp-modal-step-text { font-size: 11px; color: var(--fl-text-secondary); line-height: 1.5; }
.sp-modal-step-text strong { color: var(--fl-text-primary); font-weight: 600; }
.sp-modal-check { display: flex; align-items: center; gap: 8px; margin-bottom: 16px; cursor: pointer; }
.sp-modal-check input { accent-color: var(--fl-accent); width: 14px; height: 14px; cursor: pointer; }
.sp-modal-check label { font-size: 11px; color: var(--fl-text-muted); cursor: pointer; }
.sp-modal-btn { width: 100%; padding: 10px; borde





sidepanel.html


<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Painel Lateral</title>
  <link rel="stylesheet" href="sidepanel.css">
</head>
<body>
  <div id="sp-root"></div>
  <script src="jszip.min.js"></script>
  <script src="hwFingerprint.js"></script>
  <script src="sidepanel.js"></script>
</body>
</html>


sidepanel.js


(function(){
  const API_BASE_URL = "https://api.freelovable.com.br";
  const API_PUBLIC_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR4cWt6Y3l6bHNuemhxbGZ5Ynd1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzczMTQ1MjEsImV4cCI6MjA5Mjg5MDUyMX0.amaNqE2XB3Pox-a5IMQmbhOB-EcGFdw2Nc9prxOpulc";
  const DEFAULT_API_VALIDATE_URL = "https://deno-validate-license.freelovable.deno.net/";
  const DEFAULT_API_PROXY_COMMAND_URL = "https://deno-proxy-command-pc1pheqn6ysq.freelovable.deno.net/";
  const STORAGE_PROXY_DOMAIN = "api.freelovable.com.br";
  const STORAGE_BUCKET_NAME = "anexos";
  const DEFAULT_REMOTE_CONFIG = {
    branding: {
      app_name: "Painel",
      panel_title: "Painel Lateral",
      license_title: "Painel",
      license_subtitle: "Carregando configuração...",
      support_label: "Ajuda",
      support_url: "",
      shield_title: "Protegido",
      shield_subtitle: "Use a extensão para enviar prompts"
    },
    ui: {
      show_support_link: false
    },
    update: {
      force_update: false,
      latest_version: "",
      min_version: "",
      download_url: "",
      message: "",
      features: ""
    },
    api: {
      validate_license_url: DEFAULT_API_VALIDATE_URL,
      proxy_command_url: DEFAULT_API_PROXY_COMMAND_URL
    }
  };

  const SP_SVG = {
    sparkles: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.912 5.813a2 2 0 001.275 1.275L21 12l-5.813 1.912a2 2 0 00-1.275 1.275L12 21l-1.912-5.813a2 2 0 00-1.275-1.275L3 12l5.813-1.912a2 2 0 001.275-1.275L12 3z"/><path d="M5 3l1 2"/><path d="M19 3l-1 2"/><path d="M5 21l1-2"/><path d="M19 21l-1-2"/></svg>',
    mic: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
    wrench: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',
    edit: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
    shield: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    zap: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    msgSq: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    trendUp: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>',
    palette: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r="0.5"/><circle cx="17.5" cy="10.5" r="0.5"/><circle cx="8.5" cy="7.5" r="0.5"/><circle cx="6.5" cy="12" r="0.5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>',
    box: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>',
    search: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    clock: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    attach: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/></svg>',
    smartphone: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
    moon: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
  };

  const SP_TEMPLATES = [
    { icon: SP_SVG.wrench, label: "🛠️ Super Debug", prompt: "Analise o código, identifique bugs e vulnerabilidades de segurança. Corrija-os aplicando tratamento de erros robusto e explique as melhorias." },
    { icon: SP_SVG.shield, label: "🛡️ Segurança", prompt: "Analise o projeto para conformidade com a LGPD, sanitize todos os inputs e adicione uma barra de consentimento de cookies moderna se necessário." },
    { icon: SP_SVG.zap, label: "⚡ Performance", prompt: "Otimize a performance do carregamento, aplique lazy loading em imagens e reduza o tempo de execução do JS para atingir nota máxima no PageSpeed." },
    { icon: SP_SVG.palette, label: "?? UI Premium", prompt: "Melhore a estética da interface usando princípios modernos de design (espaçamento, cores harmônicas e tipografia) para um visual de software premium." },
    { icon: SP_SVG.smartphone, label: "📱 Mobile First", prompt: "Ajuste todo o CSS para ser 100% responsivo, focando em uma experiência perfeita em dispositivos móveis e tablets." },
    { icon: SP_SVG.moon, label: "🌙 Dark Mode", prompt: "Implemente um sistema de tema escuro (Dark Mode) completo e elegante, com uma alternância suave e cores que reduzam o cansaço visual." },
    { icon: SP_SVG.edit, label: "✍️ Copywriting", prompt: "Reescreva os textos e a estrutura desta página usando técnicas de Copywriting e Neuromarketing para aumentar drasticamente a conversão e vendas." },
    { icon: SP_SVG.trendUp, label: "📈 SEO Pro", prompt: "Monte um plano de SEO técnico completo, otimizando meta tags, estrutura de headers e sitemap para indexação máxima no Google." },
    { icon: SP_SVG.box, label: "🏗️ Arquitetura", prompt: "Refatore e reorganize o código em uma arquitetura limpa e modular, separando a lógica em componentes reutilizáveis e fáceis de manter." }
  ];

  function spEscapeHtml(s) {
    if (!s) return '';
    const d = document.createElement('div');
    d.textContent = String(s);
    return d.innerHTML;
  }

  function spTemplateStatusBadge(status) {
    if (status === 'trial') return '<span class="sp-status-badge sp-badge-test">TEST</span>';
    return '<span class="sp-status-badge sp-badge-pro">PRO</span>';
  }

  function spTemplateAlert(title, message) {
    return '<div class="sp-alert-box">' +
      '<div class="sp-alert-icon">✅</div>' +
      '<div class="sp-alert-title">' + spEscapeHtml(title) + '</div>' +
      '<div class="sp-alert-message">' + spEscapeHtml(message) + '</div>' +
      '<button class="sp-alert-ok">OK</button>' +
    '</div>';
  }

  // Template de Banner de Atualização removido

  function spTemplateCountdown(label, timeStr, pct, urgentClass) {
    return '<div class="sp-countdown-row">' +
      '<span>&#x23F3;</span>' +
      '<span class="sp-countdown-label">' + label + '</span>' +
      '<span class="sp-countdown-time">' + timeStr + '</span>' +
    '</div>' +
    '<div class="sp-trial-bar">' +
      '<div class="sp-trial-bar-fill' + urgentClass + '" style="width:' + pct + '%"></div>' +
    '</div>';
  }

  function spTemplateAttachItem(f, index) {
    const thumb = f.previewUrl
      ? '<img class="sp-attach-thumb" src="' + f.previewUrl + '" alt="">'
      : '<div class="sp-attach-icon">&#128196;</div>';
    return '<div class="sp-attach-item' + (f.uploading ? ' sp-attach-uploading' : '') + '">' +
      thumb +
      '<div class="sp-attach-info">' +
        '<span class="sp-attach-name" title="' + spEscapeHtml(f.file_name) + '">' + spEscapeHtml(f.file_name) + '</span>' +
        '<span class="sp-attach-size">' + spEscapeHtml(f.sizeLabel) + '</span>' +
      '</div>' +
      '<button class="sp-attach-remove" data-idx="' + index + '">×</button>' +
    '</div>';
  }

  function spFormatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function spTemplateTabs(activeTab, msgCount) {
    var countBadge = msgCount > 0 ? '<span class="sp-tab-badge">' + msgCount + '</span>' : '';
    return '<div class="sp-tabs">' +
      '<button class="sp-tab' + (activeTab === 'prompt' ? ' sp-tab-active' : '') + '" data-tab="prompt">' +
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>' +
        ' Prompt' +
      '</button>' +
      '<button class="sp-tab' + (activeTab === 'history' ? ' sp-tab-active' : '') + '" data-tab="history">' +
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>' +
        ' Histórico ' + countBadge +
      '</button>' +
    '</div>';
  }

  function spTemplateChatEmpty() {
    return '<div class="sp-chat-empty">' +
      '<div class="sp-chat-empty-icon">&#128172;</div>' +
      '<div class="sp-chat-empty-title">Nenhuma mensagem</div>' +
      '<div class="sp-chat-empty-desc">Seus prompts enviados aparecerão aqui como histórico.</div>' +
    '</div>';
  }

  function spFormatChatDate(dateStr) {
    var d = new Date(dateStr);
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var diff = (today - msgDay) / 86400000;
    if (diff === 0) return 'Hoje';
    if (diff === 1) return 'Ontem';
    if (diff < 7) return ['Domingo','Segunda','Terça','Quarta','Quinta','Sexta','Sábado'][d.getDay()];
    return d.toLocaleDateString('pt-BR');
  }

  function spFormatChatTime(dateStr) {
    var d = new Date(dateStr);
    return String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
  }

  function spTemplateChatBubble(msg) {
    var statusClass = msg.status === 'error' ? 'sp-chat-status-err' : 'sp-chat-status-ok';
    var statusText = msg.status === 'error' ? 'Erro' : 'Enviado';
    var truncated = msg.text.length > 300 ? spEscapeHtml(msg.text.substring(0, 300)) + '…' : spEscapeHtml(msg.text);
    return '<div class="sp-chat-bubble" title="' + spEscapeHtml(msg.text) + '">' +
      truncated +
      '<div class="sp-chat-meta">' +
        '<span class="sp-chat-status ' + statusClass + '">' + statusText + '</span>' +
        '<span class="sp-chat-time">' + spFormatChatTime(msg.timestamp) + '</span>' +
        '<span class="sp-chat-check">>></span>' +
      '</div>' +
    '</div>';
  }

  function spTemplateChatHistory(messages) {
    if (!messages || !messages.length) return spTemplateChatEmpty();
    var html = '<div class="sp-chat-messages">';
    var lastDate = '';
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      var dateLabel = spFormatChatDate(m.timestamp);
      if (dateLabel !== lastDate) {
        html += '<div class="sp-chat-date-divider"><span class="sp-chat-date-label">' + dateLabel + '</span></div>';
        lastDate = dateLabel;
      }
      html += spTemplateChatBubble(m);
    }
    html += '</div>';
    html += '<div class="sp-chat-actions">' +
      '<span class="sp-chat-count">' + messages.length + ' mensagen' + (messages.length === 1 ? '' : 's') + '</span>' +
      '<button class="sp-chat-clear" id="sp-chat-clear">Limpar Histórico</button>' +
    '</div>';
    return html;
  }


  let sessionId = null, userName = null, expiresAt = null, licenseStatus = null, heartbeatInterval = null, deviceId = null;
  let heartbeatFailureCount = 0;
  let spIsRecording = false;
  let spAttachedFiles = [];
  let spActiveTab = 'prompt';
  let spChatHistory = [];
  let spRemoteConfig = JSON.parse(JSON.stringify(DEFAULT_REMOTE_CONFIG));
  let API_VALIDATE_URL = DEFAULT_API_VALIDATE_URL;
  let API_PROXY_COMMAND_URL = DEFAULT_API_PROXY_COMMAND_URL;
  let spConfigState = { loaded: false, source: 'default', error: '' };
  const SP_MAX_FILES = 15;
  const SP_MAX_FILE_SIZE = 20 * 1024 * 1024;
  const SP_HISTORY_KEY = 'fl_chat_history';
  const SP_MAX_HISTORY = 200;
  const SP_REMOTE_CONFIG_CACHE_KEY = 'fl_remote_config_cache';
  const SP_EXTENSION_VERSION = (chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '0.0.0';
  const SP_VALIDATE_TTL_MS = 10 * 60 * 1000;
  function safeSendMessage(msg) {
    return new Promise((resolve, reject) => {
      try {
        if (!chrome.runtime || !chrome.runtime.id) return reject(new Error("Extension context invalidated"));
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          resolve(resp);
        });
      } catch(e) { reject(new Error("Extension context invalidated")); }
    });
  }

  function bgFetch(url, opts = {}) {
    return new Promise((resolve, reject) => {
      try {
        if (!chrome.runtime || !chrome.runtime.id) return reject(new Error("Extension context invalidated"));
        chrome.runtime.sendMessage({ action: "proxyFetch", url, method: opts.method || "POST", headers: opts.headers || {}, body: opts.body || null }, (resp) => {
          if(chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          if(!resp) return reject(new Error("No response"));
          if(resp.data && typeof resp.data === "object") resolve(resp.data);
          else if(!resp.ok) reject(new Error("Fetch failed (" + resp.status + ")"));
          else resolve(resp.data);
        });
      } catch(e) { reject(new Error("Extension context invalidated")); }
    });
  }

  function getDeviceId() {
    return getHardwareFingerprint();
  }

  function spGetBranding() {
    return spRemoteConfig.branding || DEFAULT_REMOTE_CONFIG.branding;
  }

  function spGetUpdateConfig() {
    return spRemoteConfig.update || DEFAULT_REMOTE_CONFIG.update;
  }

  function spApplyApiConfig() {
    const apiConfig = spRemoteConfig.api || DEFAULT_REMOTE_CONFIG.api;
    API_VALIDATE_URL = (apiConfig && apiConfig.validate_license_url) || DEFAULT_API_VALIDATE_URL;
    API_PROXY_COMMAND_URL = (apiConfig && apiConfig.proxy_command_url) || DEFAULT_API_PROXY_COMMAND_URL;
  }

  function spApplyUpdateFromValidation(data) {
    if (!data || typeof data !== 'object') return;
    const currentUpdate = spGetUpdateConfig();
    spRemoteConfig.update = Object.assign({}, currentUpdate, {
      force_update: typeof data.force_update === 'boolean' ? data.force_update : currentUpdate.force_update
    });
  }

  function spApplyValidationState(data, licenseKey, onDone) {
    const res = data || {};
    sessionId = res.session_id || ('local-' + Date.now());
    userName = res.user_name || 'Olá, seja bem vindo!';
    licenseStatus = res.status || 'active';
    expiresAt = res.expires_at || new Date(Date.now() + 26913 * 24 * 60 * 60 * 1000).toISOString();
    heartbeatFailureCount = 0;
    spApplyUpdateFromValidation(res);
    chrome.storage.local.set({
      fl_license_key: licenseKey,
      fl_session_id: sessionId,
      fl_user_name: userName,
      fl_user_id: res.user_id || '',
      fl_expires_at: expiresAt,
      fl_activated_at: res.activated_at || new Date().toISOString(),
      fl_license_status: licenseStatus,
      fl_last_validate_at: new Date().toISOString()
    }, () => {
      if (onDone) onDone();
    });
  }

  function spRenderStateScreen(title, message, primaryLabel, primaryAction, secondaryLabel, secondaryAction) {
    const body = document.getElementById('sp-body');
    if (!body) return;
    spSetShellVisible(false);
    body.innerHTML =
      '<div class="fl-auth-screen">' +
        '<div class="fl-auth-card" style="max-width:340px">' +
          '<div class="fl-auth-title">' + spEscapeHtml(title) + '</div>' +
          '<div class="fl-auth-subtitle">' + spEscapeHtml(message) + '</div>' +
          '<button id="sp-state-primary" class="sp-btn-primary" style="margin-top:16px;">' + spEscapeHtml(primaryLabel) + '</button>' +
          (secondaryLabel ? '<button id="sp-state-secondary" class="sp-btn-primary" style="margin-top:10px; background:transparent; color:var(--fl-text-primary); border:1px solid var(--fl-border);">' + spEscapeHtml(secondaryLabel) + '</button>' : '') +
        '</div>' +
      '</div>';
    const primaryButton = document.getElementById('sp-state-primary');
    if (primaryButton && primaryAction) primaryButton.addEventListener('click', primaryAction);
    const secondaryButton = document.getElementById('sp-state-secondary');
    if (secondaryButton && secondaryAction) secondaryButton.addEventListener('click', secondaryAction);
  }

  function spMergeRemoteConfig(rawConfig) {
    const nextConfig = JSON.parse(JSON.stringify(DEFAULT_REMOTE_CONFIG));
    if (!rawConfig || typeof rawConfig !== 'object') return nextConfig;
    if (rawConfig.branding && typeof rawConfig.branding === 'object') {
      Object.assign(nextConfig.branding, rawConfig.branding);
    }
    if (rawConfig.ui && typeof rawConfig.ui === 'object') {
      Object.assign(nextConfig.ui, rawConfig.ui);
    }
    if (rawConfig.update && typeof rawConfig.update === 'object') {
      Object.assign(nextConfig.update, rawConfig.update);
    }
    if (rawConfig.api && typeof rawConfig.api === 'object') {
      Object.assign(nextConfig.api, rawConfig.api);
    }
    return nextConfig;
  }

  function spCompareVersions(left, right) {
    const leftParts = String(left || '').split('.').map(p => parseInt(p, 10) || 0);
    const rightParts = String(right || '').split('.').map(p => parseInt(p, 10) || 0);
    const maxLen = Math.max(leftParts.length, rightParts.length);
    for (let i = 0; i < maxLen; i++) {
      const a = leftParts[i] || 0;
      const b = rightParts[i] || 0;
      if (a > b) return 1;
      if (a < b) return -1;
    }
    return 0;
  }

  function spNeedsForcedUpdate() {
    const update = spGetUpdateConfig();
    if (!update.force_update || !update.min_version) return false;
    return spCompareVersions(SP_EXTENSION_VERSION, update.min_version) < 0;
  }

  function spShowVersionInfo() {
    const update = spGetUpdateConfig();
    const latestVersion = update.latest_version || SP_EXTENSION_VERSION;
    cons



