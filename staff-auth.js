(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.StaffAuth = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const SESSION_KEY = "kmo_staff_session";
  const LEGACY_KEYS = [
    "kmo_staff_key",
    "kmo_products_staff_key",
    "kmo_shop_config_staff_key",
    "kmo-admin-inbox-session",
    "kmo_audit_staff_key",
    "kmo_vehicle_staff_key",
  ];
  let config = { baseUrl: "", anonKey: "" };
  let pendingSession = null;

  function storage(name) {
    try {
      return root[name];
    } catch {
      return null;
    }
  }

  function clearLegacyKeys() {
    for (const store of [storage("localStorage"), storage("sessionStorage")]) {
      if (!store) continue;
      for (const key of LEGACY_KEYS) {
        try {
          store.removeItem(key);
        } catch { /* Storage may be unavailable. */ }
      }
    }
  }

  function getSession() {
    try {
      return storage("localStorage")?.getItem(SESSION_KEY) || "";
    } catch {
      return "";
    }
  }

  function setSession(token) {
    if (!token || typeof token !== "string") {
      throw new Error("Invalid staff session");
    }
    const store = storage("localStorage");
    if (!store) throw new Error("Browser storage unavailable");
    store.setItem(SESSION_KEY, token);
  }

  function logout() {
    for (const store of [storage("localStorage"), storage("sessionStorage")]) {
      if (!store) continue;
      try {
        store.removeItem(SESSION_KEY);
      } catch { /* Storage may be unavailable. */ }
      for (const key of LEGACY_KEYS) {
        try {
          store.removeItem(key);
        } catch { /* Storage may be unavailable. */ }
      }
    }
    const input = root.document?.querySelector('input[type="password"]');
    if (input) input.value = "";
    root.dispatchEvent?.(new CustomEvent("kmo-staff-logout"));
  }

  function configure(next) {
    config = { ...config, ...next };
    clearLegacyKeys();
    installLogoutButton();
  }

  function askForPasscode(input) {
    let value = typeof input?.value === "string" ? input.value.trim() : "";
    if (!value) {
      if (typeof root.prompt !== "function") {
        throw new Error("เบราว์เซอร์นี้ไม่แสดงกล่องกรอกรหัส กรุณารีเฟรช หรือเปิดหน้านี้ด้วย Chrome");
      }
      try {
        value = root.prompt("กรุณากรอกรหัสเข้าใช้งานร้าน KMO:") || "";
      } catch {
        throw new Error("เบราว์เซอร์นี้ไม่แสดงกล่องกรอกรหัส กรุณารีเฟรช หรือเปิดหน้านี้ด้วย Chrome");
      }
    }
    return typeof value === "string" ? value.trim() : "";
  }

  async function issueSession(passcode, input) {
    let response;
    try {
      response = await root.fetch(`${config.baseUrl}/auth/session`, {
        method: "POST",
        headers: {
          apikey: config.anonKey,
          Authorization: `Bearer ${config.anonKey}`,
          "Content-Type": "application/json",
          "x-staff-key": passcode,
        },
        cache: "no-store",
      });
    } catch {
      throw new Error("ระบบยังไม่พร้อม กรุณาลองใหม่อีกครั้ง");
    }
    if (!response.ok) {
      if (response.status >= 500 || response.status === 429) {
        throw new Error("ระบบยังไม่พร้อม กรุณาลองใหม่อีกครั้ง");
      }
      let body = null;
      try {
        body = await response.json();
      } catch { /* An unreadable response is not evidence of a wrong passcode. */ }
      if (response.status === 401 || response.status === 403) {
        if (
          response.status === 401 &&
          /^Unauthorized\b/i.test(String(body?.error ?? ""))
        ) {
          throw new Error("รหัสเข้าใช้งานไม่ถูกต้อง");
        }
        throw new Error("ไม่ใช่รหัสผิด — หน้านี้เก่าหรือระบบใช้งานไม่ได้ กรุณาเปิดลิงก์ใหม่จากหน้าร้านแล้วลองอีกครั้ง");
      }
      throw new Error("รหัสเข้าใช้งานไม่ถูกต้อง");
    }
    const body = await response.json();
    const token = response.headers.get("x-staff-session") || body.session;
    if (!token) throw new Error("ไม่สามารถเริ่ม session ได้");
    setSession(token);
    const passwordInput = input ||
      root.document?.querySelector('input[type="password"]');
    if (passwordInput) passwordInput.value = "";
    return token;
  }

  async function ensureSession(input, force = false) {
    if (pendingSession) return pendingSession;
    if (!force) {
      const current = getSession();
      if (current) return current;
    }
    const passcode = askForPasscode(input);
    if (!passcode) throw new Error("ต้องกรอกรหัสเข้าใช้งาน");
    const request = issueSession(passcode, input);
    pendingSession = request;
    try {
      return await request;
    } finally {
      if (pendingSession === request) pendingSession = null;
    }
  }

  async function requestWithSession(url, options = {}, input, canRetry = true) {
    const token = await ensureSession(input);
    const headers = new Headers(options.headers || {});
    headers.set("x-staff-session", token);
    const response = await root.fetch(url, { ...options, headers });
    const renewed = response.headers.get("x-staff-session");
    if (renewed && renewed !== token) setSession(renewed);
    if (response.status !== 401) return response;
    if (!canRetry) {
      logout();
      return response;
    }
    logout();
    await ensureSession(input, true);
    const retryOptions = { ...options };
    delete retryOptions.signal;
    return requestWithSession(url, retryOptions, input, false);
  }

  function staffFetch(path, options = {}, input) {
    return requestWithSession(
      `${config.baseUrl}/${String(path).replace(/^\/+/, "")}`,
      options,
      input,
    );
  }

  function sessionFetch(url, options = {}, input) {
    return requestWithSession(url, options, input);
  }

  function installLogoutButton() {
    const doc = root.document;
    if (!doc || doc.getElementById("kmoStaffLogout")) return;
    const add = () => {
      if (doc.getElementById("kmoStaffLogout")) return;
      const button = doc.createElement("button");
      button.id = "kmoStaffLogout";
      button.type = "button";
      button.textContent = "ออกจากระบบ";
      button.setAttribute("aria-label", "ออกจากระบบ KMO");
      button.style.cssText =
        "position:fixed;right:12px;top:12px;z-index:2147483000;padding:8px 12px;border:1px solid #94a3b8;border-radius:6px;background:#111827;color:#fff;font:600 13px sans-serif;cursor:pointer";
      button.addEventListener("click", () => {
        const pageLogout = doc.getElementById("clearPasscodeBtn");
        if (pageLogout && pageLogout !== button) pageLogout.click();
        else {
          logout();
          root.location?.reload?.();
        }
      });
      (doc.body || doc.documentElement).appendChild(button);
    };
    if (doc.readyState === "loading") {
      doc.addEventListener("DOMContentLoaded", add, { once: true });
    } else add();
  }

  clearLegacyKeys();
  return {
    SESSION_KEY,
    configure,
    clearLegacyKeys,
    ensureSession,
    getSession,
    logout,
    staffFetch,
    sessionFetch,
  };
});
