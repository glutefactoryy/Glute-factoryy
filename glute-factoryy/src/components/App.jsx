import React, { useState, useCallback, createContext, useContext, useRef, useEffect, useMemo, useId } from "react";

const APP_VERSION = "7.0.0";

// ═══════════════════════════════════════════════════════════════════════════════
// ─── SUPABASE CONFIG (v2.0) ───────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════
const SB_URL = "https://ndaryiybcfgcqrypmpkk.supabase.co";
const SB_KEY = "sb_publishable_Kl5tM_Lsi9BR7cYCL0DigA_S16rNYn2";

const SB_H = {
  "apikey": SB_KEY,
  "Authorization": `Bearer ${SB_KEY}`,
  "Content-Type": "application/json",
};

// Fetch with timeout to prevent infinite hangs
const fetchWithTimeout = (url, options = {}, ms = 25000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
};

// ─── Utilidades seguras de fecha / número / texto ─────────────────────────────
// Fecha local YYYY-MM-DD (toISOString es UTC: de madrugada en España daría ayer)
const localToday = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const isValidDateStr = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(v + "T00:00:00").getTime());
const fmtDateEs = ds => {
  if (!isValidDateStr(ds)) return "—";
  return new Date(ds + "T00:00:00").toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
};
const fmtDateShort = ds => {
  if (!isValidDateStr(ds)) return "—";
  const d = new Date(ds + "T00:00:00");
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
};
// Acepta coma decimal ("65,5") además de punto
const parseNum = v => {
  if (v === "" || v === null || v === undefined) return NaN;
  return parseFloat(String(v).replace(",", "."));
};
const asArray = v => (Array.isArray(v) ? v : []);
const initialsOf = name => String(name || "?").trim().split(/\s+/).map(n => n[0] || "").join("").slice(0, 2).toUpperCase() || "?";
// Solo enlazamos PDFs https (nunca javascript:/data: venidos de la BD)
const safeHttpsUrl = u => (typeof u === "string" && /^https:\/\//i.test(u) ? u : null);
const fmtEUR = v => isFinite(parseNum(v))
  ? new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(parseNum(v))
  : "—";
const cleanEmailOf = v => String(v || "").trim().toLowerCase();
const ilikePattern = v => String(v || "").replace(/[%_\\]/g, "\\$&");
const newId = prefix => `${prefix}${(globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)}`;
const genPassword = (len = 10) => {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const buf = new Uint32Array(len);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(buf);
  else for (let i = 0; i < len; i++) buf[i] = Math.floor(Math.random() * 4294967296);
  return [...buf].map(n => chars[n % chars.length]).join("");
};
// Nombre normalizado para detectar duplicados (sin acentos/mayúsculas/espacios extra)
const normName = v => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase().replace(/\s+/g, " ");
// Copia sin los campos de PDF (plantillas: nunca heredan el PDF de la clienta)
const stripPdfFields = obj => {
  const { pdf_url, pdf_name, pdf_uploaded_at, ...rest } = (obj && typeof obj === "object" ? obj : {});
  return rest;
};
// Borra un objeto de Storage por su ruta o por su URL pública (best effort)
const deleteStoragePath = async (path) => {
  if (!path) return false;
  try {
    const r = await fetchWithTimeout(`${SB_URL}/storage/v1/object/checkin-photos/${path}`, {
      method: "DELETE", headers: { "apikey": SB_KEY, "Authorization": `Bearer ${SB_KEY}` },
    }, 30000);
    return r.ok;
  } catch { return false; }
};
const deleteStorageUrl = async (url) => {
  const marker = "/storage/v1/object/public/checkin-photos/";
  const idx = String(url || "").indexOf(marker);
  if (idx < 0) return false;
  return deleteStoragePath(String(url).slice(idx + marker.length));
};
// ¿Ese email (ya en minúsculas) lo usa otro admin u otra clienta en servidor?
// ilike escapado: caza duplicados por mayúsculas. Devuelve true/false, o null
// si no se pudo comprobar (fallo de carga: no afirmar que está libre).
const emailTakenOnServer = async (cleanEmail, { excludeAdminId = null, excludeClientId = null } = {}) => {
  if (!cleanEmail) return false;
  const pat = encodeURIComponent(ilikePattern(cleanEmail));
  const [admins, clients] = await Promise.all([
    sb.select("admins", `?email=ilike.${pat}&select=id`),
    sb.select("clients", `?email=ilike.${pat}&select=id`),
  ]);
  if (!Array.isArray(admins) || !Array.isArray(clients)) return null;
  return admins.some(a => a.id !== excludeAdminId) || clients.some(c => c.id !== excludeClientId);
};
// «Sin lesiones» (en sus variantes) no es una limitación: no mostrar caja
const isNoInjuriesText = v => {
  const n = normName(v).replace(/[.\s]+$/g, "");
  return !n || ["sin lesiones", "sin lesiones actuales", "ninguna", "ninguna lesion", "no", "sin limitaciones"].includes(n);
};
// Solo se recuerda el usuario, nunca la contraseña (sin Auth no hay token seguro que guardar)
const updateRemembered = (email) => {
  try {
    if (localStorage.getItem("gf_rememberMe")) localStorage.setItem("gf_rememberMe", JSON.stringify({ email }));
  } catch {}
};
// gf_currentUser nunca guarda la contraseña (solo datos de sesion no sensibles)
const persistCurrentUser = (user) => {
  try {
    const { password: _pw, ...safe } = user || {};
    localStorage.setItem("gf_currentUser", JSON.stringify(safe));
  } catch {}
};
const copyText = async txt => {
  try { await navigator.clipboard.writeText(txt); return true; } catch { return false; }
};

const sb = {
  lastError: null,
  _fail(table, status, text) {
    let msg = text || "";
    try { const j = JSON.parse(text); msg = j.message || j.hint || text; } catch {}
    if (/duplicate key|already exists|unique/i.test(msg)) msg = "Ese correo ya tiene un usuario";
    sb.lastError = { table, status, message: msg };
    console.error(`Supabase error on ${table}:`, status, text);
    return null;
  },
  async select(table, q = "") {
    try {
      const r = await fetchWithTimeout(`${SB_URL}/rest/v1/${table}${q}`, { headers: SB_H });
      if (!r.ok) { sb._fail(table, r.status, await r.text()); return null; }
      sb.lastError = null;
      return await r.json();
    } catch (e) { sb.lastError = { table, status: 0, message: "Sin conexión con la base de datos" }; return null; }
  },
  async selectAll(table, q = "", pageSize = 1000) {
    const all = [];
    const sep = q ? (q.includes("?") ? "&" : "?") : "?";
    for (let offset = 0; ; offset += pageSize) {
      const rows = await sb.select(table, `${q}${sep}limit=${pageSize}&offset=${offset}`);
      if (!Array.isArray(rows)) return null;
      all.push(...rows);
      if (rows.length < pageSize) return all;
    }
  },
  async upsert(table, data, onConflict = "") {
    try {
      const qs = onConflict ? `?on_conflict=${onConflict}` : "";
      const r = await fetchWithTimeout(`${SB_URL}/rest/v1/${table}${qs}`, {
        method: "POST",
        headers: { ...SB_H, "Prefer": "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify(data),
      });
      if (!r.ok) { return sb._fail(table, r.status, await r.text()); }
      const rows = await r.json();
      if (Array.isArray(rows) && rows.length === 0) { sb.lastError = { table, status: 404, message: "No se guardó ningún registro" }; return null; }
      sb.lastError = null;
      return rows;
    } catch (e) { sb.lastError = { table, status: 0, message: "Sin conexión con la base de datos" }; return null; }
  },
  async insert(table, data) {
    try {
      const r = await fetchWithTimeout(`${SB_URL}/rest/v1/${table}`, {
        method: "POST",
        headers: { ...SB_H, "Prefer": "return=representation" },
        body: JSON.stringify(data),
      });
      if (!r.ok) { return sb._fail(table, r.status, await r.text()); }
      const rows = await r.json();
      if (Array.isArray(rows) && rows.length === 0) { sb.lastError = { table, status: 404, message: "No se guardó ningún registro" }; return null; }
      sb.lastError = null;
      return rows;
    } catch (e) { sb.lastError = { table, status: 0, message: "Sin conexión con la base de datos" }; return null; }
  },
  async patch(table, query, data) {
    try {
      const r = await fetchWithTimeout(`${SB_URL}/rest/v1/${table}?${query}`, {
        method: "PATCH",
        headers: { ...SB_H, "Prefer": "return=representation" },
        body: JSON.stringify(data),
      });
      if (!r.ok) { return sb._fail(table, r.status, await r.text()); }
      const rows = await r.json();
      if (Array.isArray(rows) && rows.length === 0) {
        sb.lastError = { table, status: 404, message: "No se encontró el registro a actualizar" };
        return null;
      }
      sb.lastError = null;
      return rows;
    } catch (e) { sb.lastError = { table, status: 0, message: "Sin conexión con la base de datos" }; return null; }
  },
  async remove(table, col, val) {
    try {
      const r = await fetchWithTimeout(`${SB_URL}/rest/v1/${table}?${col}=eq.${encodeURIComponent(val)}`, {
        method: "DELETE", headers: { ...SB_H, "Prefer": "return=representation" },
      });
      if (!r.ok) { sb._fail(table, r.status, await r.text()); return false; }
      const rows = await r.json().catch(() => []);
      if (Array.isArray(rows) && rows.length === 0) { sb.lastError = { table, status: 404, message: "No se encontró el registro a borrar" }; return false; }
      sb.lastError = null;
      return true;
    } catch (e) { sb.lastError = { table, status: 0, message: "Sin conexión con la base de datos" }; return false; }
  },
};
// Mensaje de error visible para guardados fallidos
const sbErr = (fallback = "No se pudo guardar. Inténtalo de nuevo.") =>
  sb.lastError?.message === "Ese correo ya tiene un usuario" ? sb.lastError.message : fallback;

// Borra filas con filtro PostgREST libre (p. ej. client_id=eq.X&date=eq.Y)
const sbRemoveWhere = async (table, query, { allowZero = false } = {}) => {
  try {
    const r = await fetchWithTimeout(`${SB_URL}/rest/v1/${table}?${query}`, {
      method: "DELETE", headers: { ...SB_H, "Prefer": "return=representation" },
    });
    if (!r.ok) { sb._fail(table, r.status, await r.text()); return false; }
    const rows = await r.json().catch(() => []);
    if (!allowZero && Array.isArray(rows) && rows.length === 0) {
      sb.lastError = { table, status: 404, message: "No se encontró el registro a borrar" };
      return false;
    }
    sb.lastError = null;
    return true;
  } catch (e) { sb.lastError = { table, status: 0, message: "Sin conexión con la base de datos" }; return false; }
};

// Patch con filtro PostgREST libre; allowZero = que no haya filas no es error
// (p. ej. desvincular notificaciones/solicitudes de una clienta que no tiene)
const sbPatchWhere = async (table, query, data, { allowZero = false } = {}) => {
  try {
    const r = await fetchWithTimeout(`${SB_URL}/rest/v1/${table}?${query}`, {
      method: "PATCH",
      headers: { ...SB_H, "Prefer": "return=representation" },
      body: JSON.stringify(data),
    });
    if (!r.ok) { sb._fail(table, r.status, await r.text()); return false; }
    const rows = await r.json().catch(() => []);
    if (!allowZero && Array.isArray(rows) && rows.length === 0) {
      sb.lastError = { table, status: 404, message: "No se encontró el registro a actualizar" };
      return false;
    }
    sb.lastError = null;
    return true;
  } catch (e) { sb.lastError = { table, status: 0, message: "Sin conexión con la base de datos" }; return false; }
};

// Guarda el peso de un día sin perder el anterior si falla: inserta primero
// y después borra las entradas viejas de ese día (sin índice único no hay
// upsert atómico real; eso requiere migración, ver informe de seguridad).
const saveWeightEntry = async (clientId, date, weightKg) => {
  const prev = await sb.select("weight_entries",
    `?client_id=eq.${encodeURIComponent(clientId)}&date=eq.${encodeURIComponent(date)}&select=id`);
  if (!Array.isArray(prev)) return null;
  const inserted = await sb.insert("weight_entries", { client_id: clientId, date, weight_kg: weightKg });
  if (!inserted) return null;
  const newIdRow = inserted[0]?.id;
  for (const row of prev) {
    if (row.id && row.id !== newIdRow) await sb.remove("weight_entries", "id", row.id);
  }
  return inserted;
};

// Borra todos los archivos de Storage de una clienta (dietas/, rutinas/, fotos)
const deleteClientStorage = async (clientId) => {
  const prefixes = [`dietas/${clientId}`, `rutinas/${clientId}`, `${clientId}`];
  const paths = [];
  for (const prefix of prefixes) {
    try {
      const r = await fetchWithTimeout(`${SB_URL}/storage/v1/object/list/checkin-photos`, {
        method: "POST",
        headers: { "apikey": SB_KEY, "Authorization": `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ prefix, limit: 1000 }),
      }, 30000);
      if (!r.ok) continue;
      const items = await r.json();
      (items || []).forEach(it => { if (it?.name && it.id) paths.push(`${prefix}/${it.name}`); });
    } catch {}
  }
  if (!paths.length) return true;
  try {
    const r = await fetchWithTimeout(`${SB_URL}/storage/v1/object/checkin-photos`, {
      method: "DELETE",
      headers: { "apikey": SB_KEY, "Authorization": `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: paths }),
    }, 30000);
    return r.ok;
  } catch { return false; }
};

// ─── Notification helper ──────────────────────────────────────────────────────
const sendNotification = async (adminId, type, title, body, linkType = null, linkId = null) => {
  try {
    await sb.insert("admin_notifications", {
      admin_id: adminId, type, title, body,
      link_type: linkType, link_id: linkId, read: false,
    });
  } catch {}
};

const notifyAllAdmins = async (exceptId, type, title, body, linkType = null, linkId = null) => {
  try {
    const admins = await sb.select("admins", "?select=id");
    if (!admins) return;
    await Promise.all(
      (admins || []).filter(a => a.id !== exceptId).map(a =>
        sendNotification(a.id, type, title, body, linkType, linkId)
      )
    );
  } catch {}
};

// ─── Global error logger ──────────────────────────────────────────────────────
// Writes errors to Supabase and notifies all admins
let _lastErrorKey = "";
let _lastErrorTs = 0;
const logError = async (errorType, errorMessage, context = "", errorStack = "") => {
  try {
    // Dedup: same error within 5s is ignored
    const key = `${errorType}:${errorMessage?.slice(0, 80)}`;
    const now = Date.now();
    if (key === _lastErrorKey && now - _lastErrorTs < 5000) return;
    _lastErrorKey = key; _lastErrorTs = now;

    // Try to get user info from localStorage (set at login)
    let clientId = null, clientName = null, userRole = "unknown";
    try {
      const userRaw = localStorage.getItem("gf_currentUser");
      if (userRaw) {
        const u = JSON.parse(userRaw);
        clientId = u.clientId || u.id || null;
        clientName = u.name || null;
        userRole = u.role || (u.clientId ? "client" : "admin");
      }
    } catch {}

    const payload = {
      client_id: clientId,
      client_name: clientName,
      user_role: userRole,
      error_type: errorType || "unknown",
      error_message: String(errorMessage || "").slice(0, 1000),
      error_stack: String(errorStack || "").slice(0, 3000),
      context: String(context || "").slice(0, 500),
      url: typeof window !== "undefined" ? window.location.href.slice(0, 500) : "",
      user_agent: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 300) : "",
    };

    await sb.insert("error_logs", payload);

    // Notify all admins
    const admins = await sb.select("admins", "?select=id");
    if (!admins) return;
    const who = clientName ? `${clientName}` : `Un ${userRole}`;
    await Promise.all((admins || []).map(a =>
      sendNotification(a.id, "error",
        `🐛 Error en la app`,
        `${who}: ${errorType} — ${String(errorMessage || "").slice(0, 100)}`,
        "errors", null
      )
    ));
  } catch (e) {
    console.error("[logError] Failed to log:", e);
  }
};

// Global window error handler — catches uncaught JS errors
if (typeof window !== "undefined" && !window.__gf_errorHandlerInstalled) {
  window.__gf_errorHandlerInstalled = true;
  window.addEventListener("error", (e) => {
    logError("window.error", e.message, `${e.filename}:${e.lineno}`, e.error?.stack || "");
  });
  window.addEventListener("unhandledrejection", (e) => {
    const msg = e.reason?.message || String(e.reason) || "unhandled rejection";
    logError("promise.unhandled", msg, "unhandledrejection", e.reason?.stack || "");
  });
}

// ─── VALIDATION HELPERS ───────────────────────────────────────────────────────
// Returns null if valid, or error message string if invalid.
const validateAge = (val, { required = false } = {}) => {
  if (val === "" || val === null || val === undefined) return required ? "La edad es obligatoria" : null;
  const n = parseNum(val);
  if (isNaN(n)) return "La edad debe ser un número";
  if (n < 10 || n > 99) return "La edad debe estar entre 10 y 99 años";
  return null;
};

const validateHeight = (val, { required = false } = {}) => {
  if (val === "" || val === null || val === undefined) return required ? "La altura es obligatoria" : null;
  const n = parseNum(val);
  if (isNaN(n)) return "La altura debe ser un número";
  if (n < 100 || n > 230) return "La altura debe estar entre 100 y 230 cm";
  return null;
};

const validateWeight = (val, { required = false } = {}) => {
  if (val === "" || val === null || val === undefined) return required ? "El peso es obligatorio" : null;
  const n = parseNum(val);
  if (isNaN(n)) return "El peso debe ser un número";
  if (n < 30 || n > 250) return "El peso debe estar entre 30 y 250 kg";
  return null;
};

const validateEmail = (val, { required = false } = {}) => {
  if (!val || !String(val).trim()) return required ? "El email es obligatorio" : null;
  const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(val).trim());
  if (!ok) return "El email no tiene un formato válido";
  return null;
};

const validatePhone = (val, { required = false } = {}) => {
  if (!val || !String(val).trim()) return required ? "El teléfono es obligatorio" : null;
  const digits = String(val).replace(/\D/g, "");
  if (digits.length < 6) return "El teléfono tiene que tener al menos 6 dígitos";
  return null;
};

// Run multiple validations and return first error found, or null
const validateAll = (checks) => {
  for (const err of checks) if (err) return err;
  return null;
};

// ─── PRECIOS POR DEFECTO ──────────────────────────────────────────────────────
// Precios internos por defecto por plan (en euros)
const PLAN_PRICES = { mensual: 50, trimestral: 135, semestral: 250, anual: 480 };
const PLAN_LABELS = { mensual: "Mensual", trimestral: "Trimestral", semestral: "Semestral", anual: "Anual" };
const PLAN_MONTHS = { mensual: 1, trimestral: 3, semestral: 6, anual: 12 };

// Service type labels
const SERVICE_LABELS = { training: "💪 Solo entreno", nutrition: "🥗 Solo nutrición", full: "⭐ Completo" };
const SERVICE_LABELS_SHORT = { training: "Solo entreno", nutrition: "Solo nutrición", full: "Completo" };
const SERVICE_EMOJIS = { training: "💪", nutrition: "🥗", full: "⭐" };

// Calculate next renewal date given a start date and plan
const calcNextRenewal = (startDateStr, planType) => {
  if (!isValidDateStr(startDateStr)) return "";
  const months = PLAN_MONTHS[planType] || 1;
  const d = new Date(startDateStr + "T00:00:00");
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay)); // 31 ene + 1 mes = 28/29 feb, no 3 mar
  return localToday(d);
};

// Status of a subscription based on today's date
const getSubStatus = (sub, today = new Date()) => {
  if (!sub || !isValidDateStr(sub.next_renewal_date)) return { status: "none", label: "Sin plan", color: "#888" };
  const renewal = new Date(sub.next_renewal_date + "T23:59:59");
  const todayDate = new Date(localToday(today) + "T00:00:00");
  const diffDays = Math.floor((renewal - todayDate) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) return { status: "overdue", label: `Vencida hace ${Math.abs(diffDays)}d`, color: "#e05a5a", days: diffDays };
  if (diffDays <= 3) return { status: "warning", label: `Vence en ${diffDays}d`, color: "#f0a030", days: diffDays };
  return { status: "active", label: `Vence en ${diffDays}d`, color: "#8ac942", days: diffDays };
};

// Check renewals and send notifications (warning_3days + expired) — runs once per app load.
// Uses payment_notifications_sent to deduplicate across sessions/admins.
const checkRenewalNotifications = async (subs, clients) => {
  if (!subs || subs.length === 0) return;
  const today = new Date();
  for (const sub of subs) {
    if (!sub.active || !sub.next_renewal_date) continue;
    const client = (clients || []).find(c => c.id === sub.client_id);
    const clientName = client?.name || "Clienta";
    const status = getSubStatus(sub, today);
    let notifType = null, title = "", body = "";
    if (status.status === "warning" && status.days >= 0 && status.days <= 3) {
      notifType = "warning_3days";
      title = `⏰ ${clientName} vence en ${status.days}d`;
      body = `El plan ${PLAN_LABELS[sub.plan_type] || sub.plan_type} de ${clientName} vence el ${fmtDateShort(sub.next_renewal_date)}.`;
    } else if (status.status === "overdue" && status.days < 0 && status.days >= -1) {
      // Today is the day after renewal date — first overdue notification
      notifType = "expired";
      title = `🔔 ${clientName}: plan vencido`;
      body = `El plan de ${clientName} venció el ${fmtDateShort(sub.next_renewal_date)}. Cobrar y renovar.`;
    }
    if (!notifType) continue;
    try {
      // Check if notification already sent for this renewal date
      const existing = await sb.select("payment_notifications_sent",
        `?client_id=eq.${encodeURIComponent(sub.client_id)}&notif_type=eq.${notifType}&for_renewal_date=eq.${sub.next_renewal_date}`);
      if (!existing || existing.length > 0) continue; // si no se puede comprobar, no dupliques avisos
      // Mark as sent (deduplication) — solo avisa si el marcador se guardó
      const marked = await sb.insert("payment_notifications_sent", {
        client_id: sub.client_id,
        notif_type: notifType,
        for_renewal_date: sub.next_renewal_date,
      });
      if (!marked) continue;
      // Notify all admins
      await notifyAllAdmins(null, "payment", title, body, "client", sub.client_id);
    } catch (e) {
      // ignore — don't block app load
    }
  }
};

const mapCheckinRow = r => {
  // Parse external factors from comment if stored there
  let comment = r.comment || "";
  // external_factors: antiguo = array de factores; nuevo = { v:2, factors:[], report:{...} }
  let report = null;
  let externalFactors = [];
  if (Array.isArray(r.external_factors)) externalFactors = r.external_factors;
  else if (r.external_factors && typeof r.external_factors === "object") {
    externalFactors = Array.isArray(r.external_factors.factors) ? r.external_factors.factors : [];
    report = r.external_factors.report || null;
  }
  if (!externalFactors.length && comment.includes("[Factores:")) {
    const match = comment.match(/\[Factores: ([^\]]+)\]/);
    if (match) {
      externalFactors = match[1].split(", ").map(f => f.trim());
      comment = comment.replace(/\n?\[Factores: [^\]]+\]/, "").trim();
    }
  }
  return {
    weight: r.weight_kg ? parseNum(r.weight_kg) : null,
    photo: r.photo_url || null,
    photoFront: r.photo_url || null,
    photoSide: r.photo_url_side || null,
    photoBack: r.photo_url_back || null,
    dietCompliance: r.diet_compliance ?? null,
    trainingCompliance: r.training_compliance ?? null,
    cardioCompliance: r.cardio_compliance ?? null,
    hunger: r.hunger || "",
    energy: r.energy ?? null,
    sleep: r.sleep_quality || "",
    trainingFeel: r.training_feel || "",
    discomfort: r.discomfort || "",
    externalFactors,
    report,
    comment,
    weekNum: r.week_number,
    savedAt: r.saved_at,
  };
};

const mergeSupabaseIntoDb = (prev, { clients, weights, notes, clientData, checkins }) => {
  const next = { ...prev };

  if (Array.isArray(clients)) {
    const sbClients = clients.map(c => ({
      id: c.id, userId: c.user_id || c.id,
      name: c.name || "", email: c.email || "", phone: c.phone || "",
      age: c.age || null, height: c.height_cm || null, gender: c.gender || "", goal: c.goal || "",
      personalNotes: c.personal_notes || "", injuries: c.injuries || "",
      status: c.status || "active",
      startDate: isValidDateStr(c.start_date) ? c.start_date : localToday(),
      avatar: c.avatar || initialsOf(c.name),
      password: c.password || "",
      passwordChanged: c.password_changed || false,
      service_type: c.service_type || "full",
    }));
    next.clients = sbClients;

    // Also populate db.users so clients can login
    const sbUsers = sbClients
      .filter(c => c.email && c.password)
      .map(c => ({
        id: c.userId, email: c.email, password: c.password,
        role: "client", name: c.name, clientId: c.id,
      }));
    // Conserva solo usuarios admin ya en sesión; los clientes salen de Supabase
    next.users = [...prev.users.filter(u => u.role === "admin" || u.role === "superadmin"), ...sbUsers];
  }

  if (Array.isArray(weights)) {
    const wh = {};
    weights.forEach(w => {
      const kg = parseNum(w.weight_kg);
      if (!w.client_id || !isValidDateStr(w.date) || !isFinite(kg)) return;
      if (!wh[w.client_id]) wh[w.client_id] = [];
      wh[w.client_id].push({ date: w.date, weight: kg, _sbId: w.id });
    });
    Object.keys(wh).forEach(cid => { wh[cid].sort((a, b) => String(a.date).localeCompare(String(b.date))); });
    next.weightHistory = wh;
  }

  if (Array.isArray(notes)) {
    const cn = {};
    notes.forEach(n => {
      if (!n.client_id) return;
      if (!cn[n.client_id]) cn[n.client_id] = [];
      cn[n.client_id].push({ date: n.created_at && !isNaN(new Date(n.created_at).getTime()) ? localToday(new Date(n.created_at)) : "", note: n.note, type: n.type || "general", _sbId: n.id });
    });
    next.coachNotes = cn;
  }

  if (Array.isArray(clientData)) {
    next.routines = {}; next.diets = {};
    clientData.forEach(cd => {
      if (!cd.client_id) return;
      if (cd.routine_json) next.routines[cd.client_id] = cd.routine_json;
      if (cd.diet_json)    next.diets[cd.client_id]    = cd.diet_json;
    });
  }

  // Merge check-ins into db.checkins[clientId][weekNum]
  if (Array.isArray(checkins)) {
    const ci = {};
    checkins.forEach(r => {
      if (!r.client_id || !r.week_number) return;
      if (!ci[r.client_id]) ci[r.client_id] = {};
      ci[r.client_id][r.week_number] = mapCheckinRow(r);
    });
    next.checkins = ci;
  }

  return next;
};

// ─── COLORES ───────────────────────────────────────────────────────────────────
const t = {
  bg:          "#0a0a0a",
  bgCard:      "#141414",
  bgElevated:  "#1c1c1c",
  bgInput:     "#161616",
  border:      "#262626",
  borderMid:   "#333333",
  borderAccent:"rgba(229,140,196,0.3)",
  accent:      "#e58cc4",
  accentLight: "#f2b3da",
  accentDim:   "#c45a9e",
  accentAlpha: "rgba(229,140,196,0.12)",
  accentGlow:  "rgba(229,140,196,0.28)",
  accentGlow2: "rgba(229,140,196,0.08)",
  text:        "#fafafa",
  textSub:     "#a8a8a8",
  textDim:     "#5a5a5a",
  danger:      "#e05a5a",
  dangerAlpha: "rgba(224,90,90,0.12)",
  warn:        "#f0a030",
  warnAlpha:   "rgba(240,160,48,0.12)",
  success:     "#5fb98e",
  white:       "#ffffff",
};

// ─── GLOBAL STYLES ────────────────────────────────────────────────────────────
const GlobalStyles = () => (
  <style>{`
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800;900&display=swap');
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }
    html, body { height: 100%; overscroll-behavior: none; overflow-x: hidden; }
    img { max-width: 100%; }
    button:focus-visible, a:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible { outline: 2px solid ${t.accent}; outline-offset: 2px; }
    body {
      font-family: 'Plus Jakarta Sans', -apple-system, sans-serif;
      background: ${t.bg};
      color: ${t.text};
      -webkit-font-smoothing: antialiased;
    }
    ::-webkit-scrollbar { display: none; }
    input, textarea, button { font-family: inherit; }
    input::placeholder, textarea::placeholder { color: ${t.textDim}; }
    input[type=number]::-webkit-inner-spin-button,
    input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; }
    @keyframes fadeUp {
      from { opacity: 0; transform: translateY(12px); }
      to   { opacity: 1; transform: translateY(0); }
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.5; }
    }
    @keyframes spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
    .fade-up { animation: fadeUp 0.3s ease forwards; }
  `}</style>
);

// ─── LOGO ─────────────────────────────────────────────────────────────────────
const GFLogo = ({ size = "md" }) => {
  if (size === "sm") return (
    <img src="/logo-mini.svg" alt="GluteFactoryy" style={{ height: 26, width: "auto", display: "block" }} />
  );
  const w = size === "lg" ? 260 : 200;
  return (
    <img src="/logo.svg" alt="GluteFactoryy" style={{ width: w, maxWidth: "80vw", height: "auto", display: "block" }} />
  );
};

// ─── DATABASE ─────────────────────────────────────────────────────────────────
// IDs en formato UUID válido para compatibilidad con Supabase
const ID = {
  c1: "11111111-0001-0001-0001-000000000001",
  c2: "11111111-0002-0002-0002-000000000002",
  c3: "11111111-0003-0003-0003-000000000003",
  u1: "22222222-0001-0001-0001-000000000001",
  u2: "22222222-0002-0002-0002-000000000002",
  u3: "22222222-0003-0003-0003-000000000003",
};

const INITIAL_DB = {
  users: [],
  clients: [],
  weightHistory: {},
  routines: {},
  diets: {},
  coachNotes: {},
  checkins: {},
};

// ─── CONTEXT ──────────────────────────────────────────────────────────────────
const Ctx = createContext(null);
const useApp = () => useContext(Ctx);

// ─── PRIMITIVES ───────────────────────────────────────────────────────────────
const Icon = ({ n, s = 20, style: sx }) => {
  const d = {
    home:    "M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M9 22V12h6v10",
    dumbbell:"M6.5 6.5h11 M17.5 6.5v11 M6.5 17.5v-11 M3 9.5h3 M18 9.5h3 M3 14.5h3 M18 14.5h3",
    food:    "M18 8h1a4 4 0 0 1 0 8h-1 M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z M6 1v3 M10 1v3 M14 1v3",
    scale:   "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v2 M12 20v2 M4.93 4.93l1.41 1.41 M17.66 17.66l1.41 1.41 M2 12h2 M20 12h2 M6.34 17.66l-1.41 1.41 M19.07 4.93l-1.41 1.41",
    notes:   "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M16 13H8 M16 17H8 M10 9H8",
    logout:  "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9",
    plus:    "M12 5v14 M5 12h14",
    edit:    "M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7 M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z",
    trash:   "M3 6h18 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6 M10 11v6 M14 11v6 M9 6V4h6v2",
    search:  "M21 21l-6-6m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
    x:       "M18 6L6 18 M6 6l12 12",
    check:   "M20 6L9 17l-5-5",
    back:    "M19 12H5 M12 19l-7-7 7-7",
    down:    "M6 9l6 6 6-6",
    users:   "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M23 21v-2a4 4 0 0 1-3-3.87 M16 3.13a4 4 0 0 1 0 7.75",
    alert:   "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z M12 9v4 M12 17h.01",
    eye:     "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    eyeoff:  "M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94 M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19 M1 1l22 22",
    lightning:"M13 2L3 14h9l-1 8 10-12h-9l1-8z",
    chat:    "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
    target:  "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  };
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={sx}>
      {(d[n]||"").split(" M").map((seg,i) => <path key={i} d={i===0?seg:"M"+seg}/>)}
    </svg>
  );
};

const Pill = ({ children, color = "default" }) => {
  const map = {
    default: { bg: t.bgElevated,   text: t.textSub,   bd: t.border },
    accent:  { bg: t.accentAlpha,  text: t.accent,    bd: "rgba(229,140,196,0.25)" },
    danger:  { bg: t.dangerAlpha,  text: t.danger,    bd: "rgba(224,90,90,0.25)" },
    warn:    { bg: t.warnAlpha,    text: t.warn,      bd: "rgba(240,160,48,0.25)" },
  };
  const c = map[color] || map.default;
  return (
    <span style={{ background: c.bg, color: c.text, border: `1px solid ${c.bd}`, borderRadius: 20, padding: "3px 10px", fontSize: 11, fontWeight: 700, letterSpacing: "0.04em" }}>
      {children}
    </span>
  );
};

const Av = ({ initials, size = 44 }) => (
  <div style={{
    width: size, height: size, borderRadius: size * 0.3, flexShrink: 0,
    background: `linear-gradient(135deg, rgba(229,140,196,0.3) 0%, rgba(196,90,158,0.15) 100%)`,
    border: `1.5px solid rgba(229,140,196,0.4)`,
    boxShadow: `0 4px 14px rgba(229,140,196,0.18)`,
    display: "flex", alignItems: "center", justifyContent: "center",
    color: t.accent, fontSize: size * 0.32, fontWeight: 800, letterSpacing: "0.03em",
  }}>{initials}</div>
);

// ─── INPUT ─────────────────────────────────────────────────────────────────────
const Field = ({ label, value, onChange, type = "text", placeholder = "", multiline, rows = 3, suffix, onKeyDown, autoComplete, max }) => {
  const fieldId = useId();
  const [focus, setFocus] = useState(false);
  const [show, setShow] = useState(false);
  const isPass = type === "password";
  const inputType = isPass ? (show ? "text" : "password") : type;
  const base = { width: "100%", background: t.bgInput, border: `1.5px solid ${focus ? t.accent : t.border}`, borderRadius: 12, padding: "13px 16px", color: t.text, fontSize: 15, outline: "none", boxSizing: "border-box", transition: "border-color 0.15s", resize: "vertical" };
  return (
    <div style={{ marginBottom: 16 }}>
      {label && <label htmlFor={fieldId} style={{ display: "block", color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>{label}</label>}
      <div style={{ position: "relative" }}>
        {multiline
          ? <textarea id={fieldId} value={value ?? ""} onChange={e => onChange(e.target.value)} placeholder={placeholder} rows={rows} style={base} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} />
          : <input id={fieldId} type={inputType} value={value ?? ""} max={max} autoComplete={autoComplete} inputMode={type === "number" ? "decimal" : type === "tel" ? "tel" : type === "email" ? "email" : undefined} onChange={e => onChange(e.target.value)} onKeyDown={onKeyDown} placeholder={placeholder} style={{ ...base, paddingRight: (isPass || suffix) ? 44 : 16 }} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} />
        }
        {isPass && (
          <button type="button" aria-label={show ? "Ocultar contraseña" : "Mostrar contraseña"} onClick={() => setShow(s => !s)} style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: 44, background: "none", border: "none", cursor: "pointer", color: t.textSub, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Icon n={show ? "eyeoff" : "eye"} s={17} />
          </button>
        )}
        {suffix && !isPass && <span style={{ position: "absolute", right: 14, top: "50%", transform: "translateY(-50%)", color: t.textSub, fontSize: 13 }}>{suffix}</span>}
      </div>
    </div>
  );
};

// ─── BUTTON ───────────────────────────────────────────────────────────────────
// Global last-click timestamp to prevent rapid duplicate clicks across the app
let _lastClickTs = 0;
const guardClick = (fn, cooldownMs = 400) => {
  return (...args) => {
    const now = Date.now();
    if (now - _lastClickTs < cooldownMs) return;
    _lastClickTs = now;
    return fn?.(...args);
  };
};

// GuardBtn — native button wrapper with built-in double-click protection
// Use this instead of raw <button> for any destructive/expensive action.
const GuardBtn = ({ onClick, children, cooldown = 600, allowRapid = false, ...rest }) => {
  const [locked, setLocked] = useState(false);
  const isDisabled = rest.disabled || locked;
  const handle = async (e) => {
    if (isDisabled || !onClick) return;
    if (allowRapid) { onClick(e); return; }
    setLocked(true);
    try { await onClick(e); } finally { setTimeout(() => setLocked(false), cooldown); }
  };
  return <button {...rest} onClick={handle} disabled={isDisabled}>{children}</button>;
};

const Btn = ({ children, onClick, variant = "primary", size = "md", disabled, full, style: sx = {}, allowRapid = false, ...rest }) => {
  const [locked, setLocked] = useState(false);
  const vs = {
    primary: { bg: `linear-gradient(135deg, ${t.accent} 0%, ${t.accentDim} 100%)`, color: "#fff", bd: "none", shadow: `0 4px 16px ${t.accentGlow}` },
    ghost:   { bg: t.bgElevated, color: t.text, bd: `1.5px solid ${t.borderMid}`, shadow: "none" },
    danger:  { bg: t.dangerAlpha, color: t.danger, bd: `1.5px solid rgba(224,90,90,0.2)`, shadow: "none" },
    text:    { bg: "transparent", color: t.accent, bd: "none", shadow: "none" },
  };
  const ss = { sm: { p: "8px 16px", fs: 13, mh: 40 }, md: { p: "13px 22px", fs: 15, mh: 48 }, lg: { p: "16px 28px", fs: 16, mh: 54 } };
  const v = vs[variant], s = ss[size];
  const isDisabled = disabled || locked;
  const handleClick = async (e) => {
    if (isDisabled || !onClick) return;
    if (allowRapid) { onClick(e); return; }
    setLocked(true);
    try { await onClick(e); } finally { setTimeout(() => setLocked(false), 600); }
  };
  return (
    <button {...rest} onClick={handleClick} disabled={isDisabled} style={{ background: v.bg, color: v.color, border: v.bd, boxShadow: v.shadow, padding: s.p, minHeight: s.mh, fontSize: s.fs, fontWeight: 700, borderRadius: 12, cursor: isDisabled ? "not-allowed" : "pointer", opacity: isDisabled ? 0.45 : 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, transition: "transform 0.1s, opacity 0.15s", width: full ? "100%" : undefined, letterSpacing: "0.01em", ...sx }}
      onMouseDown={e => { if (!isDisabled) e.currentTarget.style.transform = "scale(0.97)"; }}
      onMouseUp={e => { if (!isDisabled) e.currentTarget.style.transform = "scale(1)"; }}
      onTouchStart={e => { if (!isDisabled) e.currentTarget.style.transform = "scale(0.97)"; }}
      onTouchEnd={e => { if (!isDisabled) e.currentTarget.style.transform = "scale(1)"; }}
    >
      {children}
    </button>
  );
};

// ─── CARD ─────────────────────────────────────────────────────────────────────
const Card = ({ children, onClick, style: sx = {}, accent }) => (
  <div onClick={onClick ? guardClick(onClick, 400) : undefined}
    role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined}
    onKeyDown={onClick ? e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(e); } } : undefined}
    style={{
    background: accent
      ? `linear-gradient(135deg, rgba(229,140,196,0.1) 0%, ${t.bgCard} 60%)`
      : `linear-gradient(135deg, ${t.bgCard} 0%, #101010 100%)`,
    borderRadius: 18,
    padding: 18,
    border: `1.5px solid ${accent ? "rgba(229,140,196,0.3)" : t.border}`,
    boxShadow: accent
      ? `0 4px 24px rgba(229,140,196,0.12), 0 1px 0 rgba(229,140,196,0.15) inset`
      : `0 4px 20px rgba(0,0,0,0.3), 0 1px 0 rgba(255,255,255,0.02) inset`,
    cursor: onClick ? "pointer" : "default",
    transition: "transform 0.12s, border-color 0.15s, box-shadow 0.15s",
    ...sx,
  }}
    onMouseDown={e => { if (onClick) e.currentTarget.style.transform = "scale(0.99)"; }}
    onMouseUp={e => { if (onClick) e.currentTarget.style.transform = "scale(1)"; }}
    onTouchStart={e => { if (onClick) e.currentTarget.style.transform = "scale(0.99)"; }}
    onTouchEnd={e => { if (onClick) { e.currentTarget.style.transform = "scale(1)"; } }}
  >
    {children}
  </div>
);

const LoadErrorBox = ({ text = "No se pudo cargar. Puede que veas datos incompletos.", onRetry }) => (
  <div role="alert" style={{ background: t.dangerAlpha, border: "1.5px solid rgba(224,90,90,0.3)", borderRadius: 12, padding: "14px 16px", marginBottom: 16, display: "flex", alignItems: "center", gap: 12 }}>
    <div style={{ flex: 1, fontSize: 13, color: t.danger, fontWeight: 600, lineHeight: 1.5 }}>{text}</div>
    {onRetry && <button onClick={onRetry} style={{ background: "none", border: "1.5px solid rgba(224,90,90,0.4)", borderRadius: 8, color: t.danger, fontFamily: "inherit", fontSize: 12, fontWeight: 800, cursor: "pointer", padding: "8px 12px", minHeight: 40, flexShrink: 0 }}>Reintentar</button>}
  </div>
);
const Sep = ({ margin = 20 }) => <div style={{ height: 1, background: t.border, margin: `${margin}px 0` }} />;

// ─── WEIGHT CHART ─────────────────────────────────────────────────────────────
const WeightChart = ({ data: rawData }) => {
  const data = asArray(rawData).filter(d => d && isFinite(parseNum(d.weight))).map(d => ({ ...d, weight: parseNum(d.weight) }));
  // Unique IDs per instance to avoid SVG defs collisions when rendered multiple times
  const uid = useMemo(() => Math.random().toString(36).slice(2, 7), []);
  const gradId = `wc-grad-${uid}`;
  const glowId = `wc-glow-${uid}`;

  if (!data || data.length < 2) return (
    <div style={{ textAlign: "center", padding: "30px 0", color: t.textSub, fontSize: 14 }}>Sin suficientes registros</div>
  );
  const vals = data.map(d => d.weight);
  const lo = Math.min(...vals) - 0.8, hi = Math.max(...vals) + 0.8;
  const W = 300, H = 100, px = 12;
  const x = i => px + (i / (data.length - 1)) * (W - px * 2);
  const y = v => H - px - ((v - lo) / (hi - lo)) * (H - px * 2);
  const pts = data.map((d, i) => `${x(i)},${y(d.weight)}`).join(" ");
  const first = data[0].weight, last = data[data.length - 1].weight;
  const diff = (last - first).toFixed(1);
  const up = parseFloat(diff) > 0;

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 32, fontWeight: 900, color: t.text, letterSpacing: "-0.04em", lineHeight: 1 }}>
            {last}<span style={{ fontSize: 16, fontWeight: 500, color: t.textSub, marginLeft: 4 }}>kg</span>
          </div>
          <div style={{ fontSize: 13, color: up ? t.warn : t.accent, fontWeight: 600, marginTop: 4 }}>
            {parseFloat(diff) === 0 ? "— Sin cambio desde inicio" : `${up ? "▲" : "▼"} ${Math.abs(diff)} kg desde inicio`}
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <div style={{ fontSize: 12, color: t.textDim }}>{data.length} registros</div>
          <div style={{ fontSize: 11, color: t.textDim, marginTop: 2 }}>{fmtDateShort(data[0].date)} → {fmtDateShort(data[data.length-1].date)}</div>
        </div>
      </div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ overflow: "visible" }}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={t.accent} stopOpacity="0.2"/>
            <stop offset="100%" stopColor={t.accent} stopOpacity="0"/>
          </linearGradient>
          <filter id={glowId}><feGaussianBlur stdDeviation="2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
        </defs>
        <polygon points={`${x(0)},${H-px} ${pts} ${x(data.length-1)},${H-px}`} fill={`url(#${gradId})`}/>
        <polyline points={pts} fill="none" stroke={t.accent} strokeWidth="2.5" strokeLinejoin="round" filter={`url(#${glowId})`}/>
        {data.map((d,i) => (
          <circle key={i} cx={x(i)} cy={y(d.weight)} r={i===data.length-1?4.5:2.5} fill={t.accent} opacity={i===data.length-1?1:0.5}/>
        ))}
      </svg>
    </div>
  );
};


// ─── AccessRequestForm — solicitud de acceso en la pantalla principal ────────
// Preguntas copiadas del formulario de Pol (antes Tally), en 2 pasos.
// Se guarda en access_requests; lo que no tiene columna va estructurado
// y legible en `message` para que el admin vea todas las respuestas.
const AccessRequestForm = ({ onClose }) => {
  const [step, setStep] = useState(1);
  const [f, setF] = useState({ phone: "", email: "", instagram: "", nombre: "", apellidos: "", edad: "", genero: "", objetivo: "", compromiso: "", inversion: "", privacidad: false });
  const [err, setErr] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const set = (k, v) => { setF(prev => ({ ...prev, [k]: v })); setErr(""); };

  const label = txt => (
    <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>{txt}</div>
  );
  const choices = (key, options) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 }}>
      {options.map(o => {
        const active = f[key] === o;
        return (
          <button key={o} onClick={() => set(key, o)}
            style={{ background: active ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${active ? t.accent : t.border}`, borderRadius: 12, padding: "12px 14px", cursor: "pointer", color: active ? t.text : t.textSub, fontFamily: "inherit", fontSize: 14, fontWeight: active ? 800 : 600, textAlign: "left" }}>
            {active ? "● " : "○ "}{o}
          </button>
        );
      })}
    </div>
  );

  const next = () => {
    if (validatePhone(f.phone, { required: true })) return setErr("Pon un teléfono válido");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return setErr("Pon un email válido");
    if (!/^[A-Za-z0-9._]{1,30}$/.test(f.instagram.trim().replace(/^@+/, "")) || /^\.|\.$|\.\./.test(f.instagram.trim().replace(/^@+/, "")))
      return setErr("Pon un Instagram válido (letras, números, punto o guión bajo)");
    if (!f.nombre.trim()) return setErr("Pon tu nombre");
    if (!f.apellidos.trim()) return setErr("Pon tus apellidos");
    const edad = parseInt(f.edad, 10);
    if (!edad || edad < 10 || edad > 100) return setErr("Pon tu edad");
    if (!f.genero) return setErr("Elige tu género");
    setErr(""); setStep(2);
  };

  const submit = async () => {
    if (!f.objetivo) return setErr("Elige tu objetivo principal");
    if (!f.compromiso) return setErr("Dinos tu nivel de compromiso del 1 al 10");
    if (!f.inversion) return setErr("Elige qué inversión quieres hacer en ti");
    if (!f.privacidad) return setErr("Acepta la protección de datos para continuar");
    setSending(true); setErr("");
    const message = [
      `Email: ${cleanEmailOf(f.email)}`,
      `Edad: ${parseInt(f.edad, 10)}`,
      `Género: ${f.genero}`,
      `Objetivo principal: ${f.objetivo}`,
      `Compromiso con el cambio: ${f.compromiso}/10`,
      `Inversión a hacer: ${f.inversion}`,
      `Protección de datos: aceptada`,
    ].join("\n");
    const res = await sb.insert("access_requests", {
      name: `${f.nombre.trim()} ${f.apellidos.trim()}`,
      phone: f.phone.trim(),
      instagram: f.instagram.trim().replace(/^@+/, ""),
      message,
      status: "pending",
    });
    setSending(false);
    if (!res) return setErr(sbErr("No se pudo enviar tu solicitud. Inténtalo de nuevo."));
    setSent(true);
  };

  if (sent) return (
    <Card accent style={{ padding: "28px 24px", marginTop: 14, textAlign: "center" }}>
      <div style={{ fontSize: 34, marginBottom: 10 }}>💗</div>
      <div style={{ fontSize: 18, fontWeight: 800, color: t.text, marginBottom: 6 }}>¡Solicitud enviada!</div>
      <div style={{ fontSize: 14, color: t.textSub, lineHeight: 1.5, marginBottom: 18 }}>
        Gracias, {f.nombre.trim()}. Te contactaremos por WhatsApp muy pronto.
      </div>
      <Btn onClick={onClose} full>Cerrar</Btn>
    </Card>
  );

  return (
    <Card accent style={{ padding: "28px 24px", marginTop: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 4 }}>
        <div style={{ fontSize: 20, fontWeight: 800, color: t.text, letterSpacing: "-0.02em" }}>📩 Solicitar acceso</div>
        <button onClick={onClose} aria-label="Cerrar formulario" style={{ background: "none", border: "none", cursor: "pointer", color: t.textSub, fontSize: 20, lineHeight: 1, minWidth: 40, minHeight: 40 }}>×</button>
      </div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 20 }}>
        {step === 1 ? "Solicita tu acceso a GluteFactoryy. Déjanos tus datos y te contactamos por WhatsApp 💗" : "¿Y AHORA QUÉ?"}
      </div>

      {step === 1 && (
        <div>
          <Field label="NÚMERO DE TELÉFONO *" value={f.phone} onChange={v => set("phone", v)} type="tel" placeholder="Tu teléfono (WhatsApp)" />
          <Field label="EMAIL *" value={f.email} onChange={v => set("email", v)} type="email" placeholder="tu@email.com" />
          <Field label="INSTAGRAM (CON O SIN @) *" value={f.instagram} onChange={v => set("instagram", v)} placeholder="@tuusuario" />
          <Field label="NOMBRE *" value={f.nombre} onChange={v => set("nombre", v)} placeholder="Tu nombre" />
          <Field label="APELLIDOS *" value={f.apellidos} onChange={v => set("apellidos", v)} placeholder="Tus apellidos" />
          <Field label="EDAD *" value={f.edad} onChange={v => set("edad", v.replace(/[^0-9]/g, ""))} type="tel" placeholder="Tu edad" />
          {label("GÉNERO *")}
          {choices("genero", ["Mujer", "Hombre", "Prefiero no decirlo"])}
        </div>
      )}

      {step === 2 && (
        <div>
          {label("¿CUÁL ES TU OBJETIVO PRINCIPAL? *")}
          {choices("objetivo", ["Perder grasa y tonificarme", "Ganar masa muscular", "Mejorar mi salud y hábitos", "Otro"])}
          {label("DEL 1 AL 10, ¿CÓMO DE COMPROMETIDA ESTÁS CON TU CAMBIO? *")}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 6, marginBottom: 16 }}>
            {[1,2,3,4,5,6,7,8,9,10].map(n => {
              const active = f.compromiso === String(n);
              return (
                <button key={n} onClick={() => set("compromiso", String(n))}
                  style={{ background: active ? t.accent : t.bgElevated, border: `1.5px solid ${active ? t.accent : t.border}`, borderRadius: 10, padding: "11px 0", cursor: "pointer", color: active ? "#fff" : t.textSub, fontFamily: "inherit", fontSize: 15, fontWeight: 800 }}>
                  {n}
                </button>
              );
            })}
          </div>
          {label("¿QUÉ INVERSIÓN ESTÁS DISPUESTA A HACER EN TI? *")}
          {choices("inversion", ["Menos de 100 €/mes", "Entre 100 y 150 €/mes", "Entre 150 y 200 €/mes", "Más de 200 €/mes"])}
          {label("PROTECCIÓN DE DATOS *")}
          <label style={{ display: "flex", alignItems: "flex-start", gap: 10, cursor: "pointer", marginBottom: 8, userSelect: "none", minHeight: 40 }}>
            <input type="checkbox" checked={f.privacidad} onChange={e => set("privacidad", e.target.checked)} style={{ width: 22, height: 22, flexShrink: 0, marginTop: 1, accentColor: t.accent }}/>
            <span style={{ fontSize: 13, color: t.textSub, fontWeight: 600, lineHeight: 1.45 }}>
              He leído y acepto la política de privacidad y autorizo el uso de mis datos para ser contactada.
            </span>
          </label>
          <div style={{ fontSize: 11, color: t.textDim, lineHeight: 1.5, marginBottom: 16 }}>
            Responsable: GluteFactoryy. Tus datos se usarán únicamente para contactarte sobre tu acceso, conforme al RGPD. Puedes ejercer tus derechos de acceso, rectificación y supresión escribiéndonos en cualquier momento.
          </div>
        </div>
      )}

      {err && (
        <div style={{ background: t.dangerAlpha, border: `1px solid rgba(224,90,90,0.2)`, borderRadius: 10, padding: "11px 14px", marginBottom: 16, color: t.danger, fontSize: 13, fontWeight: 600 }}>
          {err}
        </div>
      )}

      {step === 1 ? (
        <Btn onClick={next} full>Continuar</Btn>
      ) : (
        <div style={{ display: "flex", gap: 8 }}>
          <Btn variant="ghost" onClick={() => { setErr(""); setStep(1); }} style={{ flex: 1 }}>Atrás</Btn>
          <Btn onClick={submit} disabled={sending} style={{ flex: 2 }}>{sending ? "Enviando..." : "Quiero acceder"}</Btn>
        </div>
      )}
      <div style={{ textAlign: "center", fontSize: 11, color: t.textDim, marginTop: 14 }}>Paso {step} de 2</div>
    </Card>
  );
};

// ═══════════════════════════════════════════════════════════════════════════════
// ─── LOGIN ────────────────────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════
const Login = () => {
  const { login } = useApp();
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [remember, setRemember] = useState(true);
  const [autoTried, setAutoTried] = useState(false);
  const [showAccess, setShowAccess] = useState(false);

  // Al montar: se recuerda solo el usuario. Si quedaba una contraseña
  // guardada de la version antigua, se usa una sola vez para entrar y se
  // borra del almacenamiento antes de intentarlo.
  useEffect(() => {
    if (autoTried) return;
    setAutoTried(true);
    try {
      const saved = localStorage.getItem("gf_rememberMe");
      if (!saved) return;
      const parsed = JSON.parse(saved);
      const email = parsed?.email || "";
      const oldPassword = parsed?.password || "";
      if (!email) { try { localStorage.removeItem("gf_rememberMe"); } catch {} return; }
      setUser(email);
      // Migracion: a partir de aqui solo queda el email guardado
      try { localStorage.setItem("gf_rememberMe", JSON.stringify({ email })); } catch {}
      if (!oldPassword) return; // pide entrar (solo se recuerda el usuario)
      (async () => {
        setLoading(true);
        const ok = await login(email, oldPassword);
        if (ok === "network") {
          // Sin conexion: no se borra el usuario recordado
          setErr("Sin conexión. Revisa tu conexión e inténtalo de nuevo.");
        } else if (ok !== true) {
          setErr(ok === "blocked"
            ? "🔒 Demasiados intentos. Espera 15 minutos."
            : ok === "inactive"
              ? "Tu cuenta está desactivada. Contacta con GluteFactoryy."
              : "Entra de nuevo con tu contraseña.");
        }
        setLoading(false);
      })();
    } catch {}
  }, []);

  const go = async () => {
    if (loading) return;
    if (!user.trim() || !pass) { setErr("Pon tu usuario y tu contraseña"); return; }
    setLoading(true); setErr("");
    const ok = await login(user, pass);
    if (ok === "blocked") {
      setErr("🔒 Demasiados intentos fallidos. Espera 15 minutos antes de volver a intentarlo.");
    } else if (ok === "inactive") {
      setErr("Tu cuenta está desactivada. Contacta con GluteFactoryy.");
    } else if (ok === "network") {
      // Fallo de red: no se toca el usuario recordado
      setErr("Sin conexión. Revisa tu conexión e inténtalo de nuevo.");
    } else if (!ok) {
      setErr("Usuario o contraseña incorrectos");
    } else {
      // Solo se recuerda el usuario, nunca la contraseña
      if (remember) {
        try { localStorage.setItem("gf_rememberMe", JSON.stringify({ email: user.trim() })); } catch {}
      } else {
        try { localStorage.removeItem("gf_rememberMe"); } catch {}
      }
    }
    setLoading(false);
  };

  return (
    <div style={{ minHeight: "100vh", background: t.bg, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "24px 20px" }}>
      {/* Ambient */}
      <div style={{ position: "fixed", top: 0, left: "50%", transform: "translateX(-50%)", width: 500, height: 400, background: `radial-gradient(ellipse at 50% 0%, rgba(229,140,196,0.12) 0%, transparent 70%)`, pointerEvents: "none" }}/>

      <div style={{ width: "100%", maxWidth: 380, position: "relative" }}>
        {/* Logo block */}
        <div style={{ textAlign: "center", marginBottom: 44 }}>
          <div style={{ display: "inline-flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
            <img src="/logo.svg" alt="GluteFactoryy" style={{ width: 260, maxWidth: "80vw", height: "auto", display: "block" }} />
            <div style={{ color: t.textSub, fontSize: 13, fontWeight: 500, marginTop: 4 }}>Plataforma de seguimiento personalizado</div>
          </div>
        </div>

        {/* Form */}
        <Card accent style={{ padding: "28px 24px" }}>
          <div style={{ fontSize: 20, fontWeight: 800, color: t.text, marginBottom: 4, letterSpacing: "-0.02em" }}>Bienvenida</div>
          <div style={{ fontSize: 14, color: t.textSub, marginBottom: 24 }}>Bienvenida a la familia de Glute Factoryy.</div>

          <Field label="USUARIO" value={user} onChange={setUser} placeholder="Tu usuario" autoComplete="username" onKeyDown={e => e.key === "Enter" && go()} />
          <Field label="CONTRASEÑA" value={pass} onChange={setPass} type="password" placeholder="••••••••" autoComplete="current-password" onKeyDown={e => e.key === "Enter" && go()} />

          {/* Remember me checkbox */}
          <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", padding: "4px 0", marginBottom: 16, userSelect: "none", minHeight: 40 }}>
            <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} style={{ width: 22, height: 22, flexShrink: 0, accentColor: t.accent }}/>
            <span style={{ fontSize: 13, color: t.textSub, fontWeight: 600 }}>Recordar mi usuario en este dispositivo</span>
          </label>

          {err && (
            <div style={{ background: t.dangerAlpha, border: `1px solid rgba(224,90,90,0.2)`, borderRadius: 10, padding: "11px 14px", marginBottom: 16, color: t.danger, fontSize: 13, fontWeight: 600 }}>
              {err}
            </div>
          )}

          <Btn onClick={go} disabled={loading} full>
            {loading ? "Verificando..." : "Entrar"}
          </Btn>
        </Card>

        {/* Solicitar acceso — formulario en la pantalla principal */}
        {!showAccess ? (
          <button onClick={() => setShowAccess(true)}
            style={{ display: "block", width: "100%", marginTop: 14, background: "transparent", border: `1.5px dashed ${t.border}`, borderRadius: 14, padding: "14px", cursor: "pointer", color: t.textSub, fontFamily: "inherit", fontSize: 13, fontWeight: 700, textAlign: "center", boxSizing: "border-box" }}>
            📩 Solicitar acceso al team GluteFactoryy
          </button>
        ) : (
          <AccessRequestForm onClose={() => setShowAccess(false)} />
        )}

        {/* Demo block removed — credentials managed by admin only */}
        <div style={{ textAlign: "center", marginTop: 20 }}>
          <span style={{ fontSize: 11, color: t.textDim, fontWeight: 500 }}>v{APP_VERSION}</span>
        </div>
      </div>
    </div>
  );
};

// ═══════════════════════════════════════════════════════════════════════════════
// ─── ClientChat — shared chat between client and all admins ───────────────────
const ClientChat = ({ client, isAdmin }) => {
  const { currentUser } = useApp();
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const bottomRef = useRef(null);

  const clientId = client?.id;

  const load = async () => {
    if (!clientId) { setLoading(false); return; }
    const rows = await sb.selectAll("client_messages", `?client_id=eq.${encodeURIComponent(clientId)}&order=created_at,id`);
    if (rows) { setMessages(rows); setLoadError(false); } else setLoadError(true);
    setLoading(false);
  };

  useEffect(() => { load(); }, [clientId]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  // Mark as read when admin opens chat
  useEffect(() => {
    if (isAdmin && currentUser) {
      const markRead = async () => {
        try {
          const admins = await sb.select("admins", `?id=eq.${currentUser.id}`);
          const lastRead = admins?.[0]?.last_read || {};
          lastRead[clientId] = new Date().toISOString();
          await sb.patch("admins", `id=eq.${encodeURIComponent(currentUser.id)}`, { last_read: lastRead });
        } catch {}
      };
      markRead();
    }
  }, [clientId, isAdmin]);

  const send = async () => {
    if (!text.trim() || sending || !currentUser) return;
    setSending(true);
    const msgRes = await sb.insert("client_messages", {
      client_id: clientId,
      sender_id: currentUser.id,
      sender_name: currentUser.name,
      sender_role: currentUser.role,
      message: text.trim(),
    });
    if (!msgRes) { setSending(false); return alert(sbErr("No se pudo enviar el mensaje")); }
    // If client sends message, notify all admins
    if (!isAdmin) {
      await notifyAllAdmins(null, "chat",
        `💬 Mensaje de ${currentUser.name}`,
        text.trim().substring(0, 80),
        "client", clientId
      );
    }
    setText("");
    await load();
    setSending(false);
  };

  const fmtTime = ts => {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return "";
    return `${d.getDate()}/${d.getMonth()+1} ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`;
  };

  const isMe = msg => msg.sender_id === currentUser?.id;
  const isAdmin_ = msg => msg.sender_role === "admin" || msg.sender_role === "superadmin";

  return (
    <div style={{ display: "flex", flexDirection: "column", height: isAdmin ? "calc(100dvh - 280px)" : "calc(100dvh - 210px - env(safe-area-inset-bottom, 0px))", minHeight: 300 }}>
      {/* Messages */}
      <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, paddingBottom: 16 }}>
        {loading && <div style={{ textAlign:"center", color:t.textSub, fontSize:14, padding:20, animation:"pulse 1.5s infinite" }}>Cargando mensajes...</div>}
        {!loading && loadError && (
          <div style={{ textAlign:"center", color:t.danger, fontSize:14, padding:24 }}>
            No se pudieron cargar los mensajes. <button onClick={load} style={{ background:"none", border:"none", color:t.accent, fontWeight:800, cursor:"pointer", fontFamily:"inherit", fontSize:14, minHeight:40 }}>Reintentar</button>
          </div>
        )}
        {!loading && !loadError && messages.length === 0 && (
          <div style={{ textAlign:"center", color:t.textSub, fontSize:14, padding:40 }}>
            <div style={{ fontSize:28, marginBottom:8 }}>💬</div>
            Aún no hay mensajes. ¡Empieza la conversación!
          </div>
        )}
        {messages.map(m => {
          const me = isMe(m);
          const adminMsg = isAdmin_(m);
          return (
            <div key={m.id} style={{ display:"flex", flexDirection:"column", alignItems: me ? "flex-end" : "flex-start" }}>
              {!me && (
                <div style={{ fontSize:11, fontWeight:700, marginBottom:3, marginLeft:4, color: adminMsg ? t.accent : t.warn }}>
                  {adminMsg ? "👤 " : "🏋️ "}{m.sender_name}
                </div>
              )}
              <div style={{ maxWidth:"80%", background: me ? `linear-gradient(135deg, ${t.accent}, ${t.accentDim})` : t.bgCard, border: me ? "none" : `1.5px solid ${t.border}`, borderRadius: me ? "16px 16px 4px 16px" : "16px 16px 16px 4px", padding:"10px 14px", boxShadow: me ? `0 4px 14px ${t.accentGlow}` : "0 2px 8px rgba(0,0,0,0.2)" }}>
                <div style={{ fontSize:14, color: me ? "white" : t.text, lineHeight:1.5, wordBreak:"break-word", whiteSpace:"pre-wrap" }}>{m.message}</div>
              </div>
              <div style={{ fontSize:10, color:t.textDim, marginTop:3, marginLeft:4, marginRight:4 }}>{fmtTime(m.created_at)}</div>
            </div>
          );
        })}
        <div ref={bottomRef}/>
      </div>

      {/* Input */}
      <div style={{ display:"flex", gap:10, paddingTop:12, paddingBottom:"env(safe-area-inset-bottom, 0px)", borderTop:`1px solid ${t.border}` }}>
        <input value={text} onChange={e => setText(e.target.value)} aria-label="Escribe un mensaje"
          onKeyDown={e => e.key === "Enter" && !e.shiftKey && send()}
          placeholder="Escribe un mensaje..."
          style={{ flex:1, minWidth:0, background:t.bgInput, border:`1.5px solid ${t.border}`, borderRadius:12, padding:"12px 16px", color:t.text, fontSize:14, fontFamily:"inherit", outline:"none" }}
          onFocus={e => e.target.style.borderColor = t.accent}
          onBlur={e => e.target.style.borderColor = t.border}
        />
        <button onClick={send} disabled={sending || !text.trim()} aria-label="Enviar mensaje"
          style={{ background:`linear-gradient(135deg, ${t.accent}, ${t.accentDim})`, border:"none", borderRadius:12, width:48, height:48, display:"flex", alignItems:"center", justifyContent:"center", cursor: text.trim() ? "pointer" : "not-allowed", opacity: text.trim() ? 1 : 0.4, flexShrink:0, fontSize:20 }}>
          ➤
        </button>
      </div>
    </div>
  );
};

// ─── ClientPasswordChange ─────────────────────────────────────────────────────
const ClientPasswordChange = ({ client, db, setDb, onDone }) => {
  const [current, setCurrent] = useState("");
  const [newPass, setNewPass] = useState("");
  const [newPass2, setNewPass2] = useState("");
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (saving || saved) return;
    setErr("");
    if (!current) { setErr("Introduce tu contraseña actual"); return; }
    if (!newPass) { setErr("Introduce la nueva contraseña"); return; }
    if (!newPass2) { setErr("Repite la nueva contraseña"); return; }
    if (newPass !== newPass2) { setErr("Las contraseñas no coinciden"); return; }
    if (newPass.length < 6) { setErr("Mínimo 6 caracteres"); return; }

    setSaving(true);
    // Validar contra el servidor (la copia local puede estar vieja si el
    // admin la reseteó) y patch condicional a que siga siendo esa contraseña.
    const rows = await sb.select("clients", `?id=eq.${encodeURIComponent(client.id)}&select=password`);
    if (!Array.isArray(rows) || !rows.length) { setSaving(false); setErr(sbErr("No se pudo comprobar tu contraseña actual")); return; }
    if (rows[0].password !== current) { setSaving(false); setErr("La contraseña actual no es correcta"); return; }
    const res = await sb.patch("clients",
      `id=eq.${encodeURIComponent(client.id)}`,
      { password: newPass, password_changed: true });
    setSaving(false);
    if (!res) { setErr(sbErr("No se pudo guardar la contraseña")); return; }
    updateRemembered(client.email);
    setDb(p => ({
      ...p,
      clients: p.clients.map(c => c.id === client.id ? { ...c, password: newPass, passwordChanged: true } : c),
      users: p.users.map(u => u.clientId === client.id ? { ...u, password: newPass } : u),
    }));
    setSaved(true);
    setTimeout(() => { setSaved(false); onDone(); }, 1500);
  };

  return (
    <Card>
      <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 16 }}>CAMBIAR CONTRASEÑA</div>
      <Field label="CONTRASEÑA ACTUAL" value={current} onChange={setCurrent} type="password"/>
      <Field label="NUEVA CONTRASEÑA" value={newPass} onChange={setNewPass} type="password" placeholder="Mínimo 6 caracteres"/>
      <Field label="REPETIR NUEVA CONTRASEÑA" value={newPass2} onChange={setNewPass2} type="password"/>
      {err && <div style={{ color: t.danger, fontSize: 13, marginBottom: 12 }}>{err}</div>}
      {saved && <div style={{ color: t.accent, fontSize: 13, marginBottom: 12 }}>✅ Contraseña actualizada</div>}
      <Btn onClick={save} disabled={saving || saved} full>{saving ? "Guardando..." : saved ? "✓ Guardada" : "Cambiar contraseña"}</Btn>
    </Card>
  );
};

// ═══════════════════════════════════════════════════════════════════════════════
// ─── CLIENT APP ───────────────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════
const ClientApp = () => {
  const { currentUser, db, setDb, logout, syncing } = useApp();
  const [tab, setTab] = useState("home");
  const [showSettings, setShowSettings] = useState(false);
  const [showQuestionnaire, setShowQuestionnaire] = useState(false);
  const [hasQuestionnaire, setHasQuestionnaire] = useState(null); // null = loading
  const client = db.clients.find(c => c.id === currentUser.clientId);
  useEffect(() => { window.scrollTo(0, 0); }, [tab, showSettings, showQuestionnaire]);

  // Check if questionnaire is filled
  useEffect(() => {
    if (!client) return;
    (async () => {
      try {
        const rows = await sb.select("client_questionnaires", `?client_id=eq.${encodeURIComponent(client.id)}`);
        if (rows) setHasQuestionnaire(rows.length > 0); // si falla la carga, no afirmes que falta
      } catch {}
    })();
  }, [client?.id]);

  // Sesión guardada de una clienta borrada: limpia sesión y vuelve al login
  const [sessionCleared, setSessionCleared] = useState(false);
  useEffect(() => {
    if (client || sessionCleared || syncing) return;
    setSessionCleared(true);
    const timer = setTimeout(() => logout(), 2500);
    return () => clearTimeout(timer);
  }, [client?.id, sessionCleared, syncing]);

  if (!client && syncing) return (
    <div style={{ minHeight: "100vh", background: t.bg, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24, textAlign: "center" }}>
      <img src="/logo-mini.svg" alt="GluteFactoryy" style={{ width: 90, height: "auto", marginBottom: 20 }} />
      <div style={{ fontSize: 15, color: t.textSub, animation: "pulse 1.5s infinite" }}>Cargando tu perfil…</div>
    </div>
  );

  if (!client) return (
    <div style={{ minHeight: "100vh", background: t.bg, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24, textAlign: "center" }}>
      <img src="/logo-mini.svg" alt="GluteFactoryy" style={{ width: 90, height: "auto", marginBottom: 20 }} />
      <div style={{ fontSize: 18, fontWeight: 800, color: t.text, marginBottom: 8 }}>Tu sesión ya no es válida</div>
      <div style={{ fontSize: 14, color: t.textSub, marginBottom: 24, maxWidth: 320, lineHeight: 1.5 }}>Esta cuenta ya no existe o ha sido eliminada. Volviendo al inicio…</div>
      <Btn onClick={logout}>Volver al inicio</Btn>
    </div>
  );

  const weights = db.weightHistory[client.id] || [];
  const routine = db.routines[client.id];
  const diet    = db.diets[client.id];
  const notes   = db.coachNotes[client.id] || [];

  // Show onboarding if profile is incomplete (no goal set)
  const profileComplete = String(client.goal || "").trim().length > 0;
  if (!profileComplete) {
    return <ClientOnboarding client={client} db={db} setDb={setDb} onDone={() => {}} />;
  }

  // Show questionnaire if open
  if (showQuestionnaire) return <ClientQuestionnaire client={client} onDone={() => { setShowQuestionnaire(false); setHasQuestionnaire(true); }} onBack={() => setShowQuestionnaire(false)}/>;

  // Client settings — change password
  if (showSettings) return (
    <div style={{ minHeight: "100vh", background: t.bg, maxWidth: 430, margin: "0 auto", padding: "calc(env(safe-area-inset-top, 0px) + 20px) 20px 40px" }}>
      <button onClick={() => setShowSettings(false)} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>
      <div style={{ fontSize: 22, fontWeight: 900, color: t.text, marginBottom: 20 }}>Mis ajustes</div>

      {/* Open/edit questionnaire — always available */}
      <button onClick={() => { setShowSettings(false); setShowQuestionnaire(true); }}
        style={{ width: "100%", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 18px", display: "flex", alignItems: "center", gap: 12, cursor: "pointer", fontFamily: "inherit", textAlign: "left", marginBottom: 12 }}>
        <div style={{ width: 40, height: 40, borderRadius: 11, background: "rgba(240,160,48,0.15)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>📋</div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>{hasQuestionnaire ? "Editar cuestionario" : "Rellenar cuestionario inicial"}</div>
          <div style={{ fontSize: 12, color: t.textSub, marginTop: 2 }}>{hasQuestionnaire ? "Actualiza tus respuestas" : "Pendiente de rellenar"}</div>
        </div>
        <Icon n="back" s={16} style={{ transform: "rotate(180deg)", color: t.textDim }}/>
      </button>

      <ClientPasswordChange client={client} db={db} setDb={setDb} onDone={() => setShowSettings(false)}/>
    </div>
  );

  const allNavItems = [
    { id: "home",     icon: "home",      label: "Inicio"  },
    { id: "diet",     icon: "food",      label: "Dieta",   hideForService: "training",  primary: true },
    { id: "routine",  icon: "dumbbell",  label: "Rutina",  hideForService: "nutrition", primary: true },
    { id: "tracking", icon: "lightning", label: "Reporte", primary: true },
    { id: "weight",   icon: "scale",     label: "Peso"    },
    { id: "notes",    icon: "notes",     label: "Notas"   },
    { id: "chat",     icon: "chat",      label: "Chat"    },
  ];
  const navItems = allNavItems.filter(it => it.hideForService !== client.service_type);

  return (
    <div style={{ minHeight: "100vh", background: t.bg, maxWidth: 430, margin: "0 auto", display: "flex", flexDirection: "column" }}>
      <div style={{ flex: 1, overflowY: "auto", paddingBottom: "calc(90px + env(safe-area-inset-bottom, 0px))" }}>
        <div style={{ padding: "calc(env(safe-area-inset-top, 0px) + 20px) 20px 20px", background: `linear-gradient(180deg, rgba(229,140,196,0.08) 0%, transparent 100%)`, borderBottom: `1px solid ${t.border}`, marginBottom: 4 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <div style={{ fontSize: 12, color: t.textSub, fontWeight: 600, letterSpacing: "0.04em", marginBottom: 2 }}><GFLogo size="sm" /></div>
              {tab === "home" && <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.03em" }}>Hola, {(client.name || "").split(" ")[0]} 👋</div>}
              {tab === "routine"  && <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.03em" }}>Mi Rutina</div>}
              {tab === "diet"     && <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.03em" }}>Mi Dieta</div>}
              {tab === "weight"   && <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.03em" }}>Evolución</div>}
              {tab === "notes"    && <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.03em" }}>Seguimiento</div>}
              {tab === "tracking" && <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.03em" }}>Reporte ⚡</div>}
              {tab === "chat"     && <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.03em" }}>Chat 💬</div>}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setShowSettings(true)} aria-label="Mis ajustes" style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 12, width: 42, height: 42, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.textSub, fontSize: 18 }}>⚙️</button>
              <button onClick={logout} aria-label="Cerrar sesión" style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 12, width: 42, height: 42, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.textSub }}>
                <Icon n="logout" s={17}/>
              </button>
            </div>
          </div>
        </div>

        <div style={{ padding: "16px 16px 0" }} className="fade-up">
          {tab === "home"     && <CHome     client={client} weights={weights} notes={notes} db={db} onGoToCheckin={() => setTab("tracking")} onGoTo={(id) => setTab(id)} onGoToQuestionnaire={() => setShowQuestionnaire(true)} hasQuestionnaire={hasQuestionnaire !== false} />}
          {tab === "routine"  && <CRoutine  routine={routine} />}
          {tab === "diet"     && <CDiet     diet={diet} />}
          {tab === "weight"   && <CWeight   client={client} weights={weights} db={db} setDb={setDb} />}
          {tab === "notes"    && <CNotes    client={client} notes={notes} />}
          {tab === "tracking" && <CTracking client={client} db={db} setDb={setDb} />}
          {tab === "chat"     && <ClientChat client={client} isAdmin={false}/>}
        </div>
      </div>

      {/* Bottom nav */}
      <div style={{ position: "fixed", bottom: 0, left: "50%", transform: "translateX(-50%)", width: "100%", maxWidth: 430, background: "rgba(10,10,10,0.97)", backdropFilter: "blur(20px)", WebkitBackdropFilter: "blur(20px)", borderTop: `1px solid ${t.border}`, display: "flex", paddingTop: 10, paddingBottom: "env(safe-area-inset-bottom, 16px)", zIndex: 100 }}>
        {navItems.map(item => {
          const active = tab === item.id;
          return (
            <button key={item.id} onClick={() => setTab(item.id)} aria-label={item.label} aria-current={active ? "page" : undefined} style={{ flex: 1, minHeight: 52, background: "none", border: "none", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", gap: 4, padding: "6px 0", fontFamily: "inherit" }}>
              <div style={{ width: item.primary ? 48 : 44, height: item.primary ? 34 : 32, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 10, background: active ? t.accentAlpha : (item.primary ? "rgba(229,140,196,0.06)" : "transparent"), border: item.primary ? `1px solid ${active ? "rgba(229,140,196,0.45)" : "rgba(229,140,196,0.18)"}` : "1px solid transparent", transition: "background 0.2s", color: active ? t.accent : (item.primary ? t.textSub : t.textDim) }}>
                <Icon n={item.icon} s={item.primary ? 22 : 20}/>
              </div>
              <span style={{ fontSize: item.primary ? 11 : 10, fontWeight: item.primary ? 800 : 700, color: active ? t.accent : (item.primary ? t.textSub : t.textDim), letterSpacing: "0.02em", transition: "color 0.2s" }}>{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

const CHome = ({ client, weights: rawWeights, notes: rawNotes, db, onGoToCheckin, onGoTo, onGoToQuestionnaire, hasQuestionnaire }) => {
  const { subscriptions } = useApp();
  const weights = asArray(rawWeights).filter(w => w && isFinite(parseNum(w.weight)));
  const notes = asArray(rawNotes);
  // Si hubiera varias activas, la más reciente (renovación/pago más tardío)
  const mySub = asArray(subscriptions)
    .filter(x => x && x.client_id === client.id && x.active !== false)
    .sort((a, b) => String(b.next_renewal_date || b.last_payment_date || b.updated_at || "")
      .localeCompare(String(a.next_renewal_date || a.last_payment_date || a.updated_at || "")))[0];
  const subStatus = getSubStatus(mySub);
  const fmtD = fmtDateEs;
  const lastW = weights.slice(-1)[0];
  const prevW = weights.slice(-2,-1)[0];
  const diff  = lastW && prevW ? (parseNum(lastW.weight) - parseNum(prevW.weight)).toFixed(1) : null;
  const startMs = isValidDateStr(client.startDate) ? new Date(client.startDate + "T00:00:00").getTime() : NaN;
  const weeks = isFinite(startMs) ? Math.max(0, Math.floor((Date.now() - startMs) / 86400000 / 7)) : 0;
  const lastNote = notes[0];

  // Reporte según ventana real (sáb-mié): no pedirlo antes de que abra
  const currentWeekKey = getCalWeekKey(new Date());
  const lastWeekKey = getCalWeekKey(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
  const hasCheckin = !!(db?.checkins?.[client.id]?.[currentWeekKey]);
  const hasLastCheckin = !!(db?.checkins?.[client.id]?.[lastWeekKey]);
  const thisWin = getCheckinWindow(currentWeekKey);
  const lastWin = getCheckinWindow(lastWeekKey);
  const reportSub = hasCheckin
    ? "Reporte de esta semana enviado ✓"
    : (!hasLastCheckin && lastWin.open)
      ? `Pendiente el de la semana pasada · cierra el ${fmtCheckinDate(lastWin.closeDate)}`
      : thisWin.open
        ? "Pendiente: haz tu reporte de esta semana"
        : thisWin.status === "before"
          ? `Podrás hacerlo a partir del ${fmtCheckinDate(thisWin.openDate)} (sábado)`
          : "La ventana de esta semana ya cerró";

  const myDiet = db?.diets?.[client.id];
  const myRoutine = db?.routines?.[client.id];
  const primaryCards = [
    ...(client.service_type !== "training" ? [{ id: "diet", icon: "🥗", title: "Mi Dieta", sub: myDiet?.pdf_url ? "Tu dieta en PDF está lista" : (asArray(myDiet?.meals).filter(Boolean).length ? "Ver mi plan de alimentación" : "Tu coach la está preparando") }] : []),
    ...(client.service_type !== "nutrition" ? [{ id: "routine", icon: "🏋️", title: "Mi Rutina", sub: myRoutine?.pdf_url ? "Tu rutina en PDF está lista" : (asArray(myRoutine?.days).filter(Boolean).length ? `${asArray(myRoutine.days).filter(Boolean).length} día${asArray(myRoutine.days).filter(Boolean).length === 1 ? "" : "s"} de entrenamiento` : "Tu coach la está preparando") }] : []),
    { id: "tracking", icon: "⚡", title: "Reporte semanal", sub: reportSub },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>

      {/* Prioridad: Dieta, Rutina y Reporte */}
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {primaryCards.map(card => (
          <button key={card.id} onClick={() => (card.id === "tracking" ? onGoToCheckin() : onGoTo && onGoTo(card.id))}
            style={{ width: "100%", textAlign: "left", cursor: "pointer", fontFamily: "inherit", background: "linear-gradient(135deg, rgba(229,140,196,0.16), rgba(229,140,196,0.05))", border: "1.5px solid rgba(229,140,196,0.35)", borderRadius: 18, padding: "18px", display: "flex", alignItems: "center", gap: 14, boxShadow: "0 6px 18px rgba(229,140,196,0.10)" }}>
            <span style={{ width: 52, height: 52, borderRadius: 14, background: t.accentAlpha, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 26, flexShrink: 0 }}>{card.icon}</span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 17, fontWeight: 900, color: t.text, letterSpacing: "-0.02em" }}>{card.title}</span>
              <span style={{ display: "block", fontSize: 13, color: t.textSub, marginTop: 2, lineHeight: 1.4 }}>{card.sub}</span>
            </span>
            <span style={{ fontSize: 18, color: t.accent, fontWeight: 900, flexShrink: 0 }}>→</span>
          </button>
        ))}
      </div>

      {/* Questionnaire reminder — only if NOT completed */}
      {!hasQuestionnaire && (
        <div style={{ background: "linear-gradient(135deg, rgba(229,140,196,0.12), rgba(229,140,196,0.04))", border: "1.5px solid rgba(229,140,196,0.3)", borderRadius: 16, padding: "16px 18px", display: "flex", gap: 14, alignItems: "flex-start" }}>
          <span style={{ fontSize: 26, flexShrink: 0, marginTop: 2 }}>📋</span>
          <div>
            <div style={{ fontSize: 15, fontWeight: 800, color: t.text, marginBottom: 4 }}>Cuestionario inicial pendiente</div>
            <div style={{ fontSize: 13, color: t.textSub, lineHeight: 1.5, marginBottom: 12 }}>Rellena este cuestionario para que tu coach pueda personalizar tu plan al máximo. Son solo unos minutos.</div>
            <button onClick={onGoToQuestionnaire}
              style={{ background: "linear-gradient(135deg, #e58cc4, #c45a9e)", color: "white", border: "none", borderRadius: 10, padding: "9px 18px", minHeight: 40, fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", boxShadow: "0 4px 12px rgba(229,140,196,0.3)" }}>
              Rellenar ahora →
            </button>
          </div>
        </div>
      )}

      {/* Cuota y renovación */}
      {mySub && (
        <Card accent>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.05em", marginBottom: 3 }}>💰 TU CUOTA{mySub.plan_type ? ` · ${PLAN_LABELS[mySub.plan_type] || mySub.plan_type}` : ""}</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: t.text }}>{fmtEUR(mySub.price)}</div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, marginBottom: 3 }}>PRÓXIMA RENOVACIÓN</div>
              <div style={{ fontSize: 14, fontWeight: 800, color: t.text }}>{fmtD(mySub.next_renewal_date)}</div>
              {mySub.last_payment_date && <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>Último pago: {fmtD(mySub.last_payment_date)}</div>}
            </div>
          </div>
        </Card>
      )}

      {mySub && subStatus.status === "overdue" && (
        <div role="alert" style={{ background: t.dangerAlpha, border: "1.5px solid rgba(224,90,90,0.35)", borderRadius: 16, padding: "14px 16px", display: "flex", gap: 12 }}>
          <span style={{ fontSize: 20, flexShrink: 0 }}>⚠️</span>
          <div style={{ fontSize: 13, color: t.text, lineHeight: 1.55 }}>
            <strong>Tu cuota está vencida</strong>{isValidDateStr(mySub.next_renewal_date) ? <> desde el {fmtD(mySub.next_renewal_date)}</> : null}. Habla con tu coach para renovarla y seguir sin interrupciones.
          </div>
        </div>
      )}
      {mySub && subStatus.status === "warning" && (
        <div style={{ background: "rgba(240,160,48,0.08)", border: "1.5px solid rgba(240,160,48,0.3)", borderRadius: 16, padding: "12px 16px", fontSize: 13, color: t.text, lineHeight: 1.55 }}>
          ⏳ Tu cuota vence {isValidDateStr(mySub.next_renewal_date) ? <>el {fmtD(mySub.next_renewal_date)}</> : "pronto"}.
        </div>
      )}

      {/* Goal banner */}
      <div style={{ background: `linear-gradient(135deg, rgba(229,140,196,0.15), rgba(229,140,196,0.05))`, border: `1px solid rgba(229,140,196,0.2)`, borderRadius: 16, padding: "16px 18px", display: "flex", alignItems: "center", gap: 14 }}>
        <div style={{ width: 42, height: 42, borderRadius: 12, background: t.accentAlpha, display: "flex", alignItems: "center", justifyContent: "center", color: t.accent, flexShrink: 0 }}>
          <Icon n="target" s={20}/>
        </div>
        <div>
          <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.05em", marginBottom: 3 }}>OBJETIVO</div>
          <div style={{ fontSize: 15, fontWeight: 700, color: t.text }}>{client.goal}</div>
        </div>
      </div>

      {/* Stats row */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Card accent style={{ padding: "18px 16px" }}>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>PESO ACTUAL</div>
          <div style={{ fontSize: 30, fontWeight: 900, color: t.text, letterSpacing: "-0.04em", lineHeight: 1 }}>
            {lastW?.weight ?? "—"}
            <span style={{ fontSize: 14, color: t.textSub, fontWeight: 500, marginLeft: 3 }}>kg</span>
          </div>
          {diff && parseFloat(diff) !== 0 && <div style={{ fontSize: 12, marginTop: 6, fontWeight: 600, color: parseFloat(diff) > 0 ? t.warn : t.accent }}>
            {parseFloat(diff) > 0 ? "▲" : "▼"} {Math.abs(diff)} kg desde el registro anterior
          </div>}
        </Card>
        <Card style={{ padding: "18px 16px" }}>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>SEMANAS</div>
          <div style={{ fontSize: 30, fontWeight: 900, color: t.text, letterSpacing: "-0.04em", lineHeight: 1 }}>{weeks}</div>
          <div style={{ fontSize: 12, color: t.textSub, marginTop: 6, fontWeight: 500 }}>desde el inicio</div>
        </Card>
      </div>

      {/* Last note */}
      {lastNote && (
        <Card>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em" }}>ÚLTIMA NOTA DEL COACH</div>
            <Pill color={lastNote.type==="injury"?"danger":lastNote.type==="progress"?"accent":"default"}>
              {lastNote.type==="injury"?"Lesión":lastNote.type==="progress"?"Progreso":"General"}
            </Pill>
          </div>
          <div style={{ fontSize: 14, color: t.text, lineHeight: 1.6, marginBottom: 8 }}>{lastNote.note}</div>
          <div style={{ fontSize: 12, color: t.textDim }}>{fmtDateShort(lastNote.date)}</div>
        </Card>
      )}

      {/* Injury alert */}
      {!isNoInjuriesText(client.injuries) && (
        <div style={{ background: t.dangerAlpha, border: `1.5px solid rgba(224,90,90,0.2)`, borderRadius: 16, padding: "14px 16px", display: "flex", gap: 12 }}>
          <div style={{ color: t.danger, flexShrink: 0, marginTop: 1 }}><Icon n="alert" s={18}/></div>
          <div>
            <div style={{ fontSize: 10, color: t.danger, fontWeight: 700, letterSpacing: "0.05em", marginBottom: 4 }}>LIMITACIONES ACTUALES</div>
            <div style={{ fontSize: 14, color: t.text, lineHeight: 1.55 }}>{client.injuries}</div>
          </div>
        </div>
      )}
    </div>
  );
};

// ─── RoutineDayDetail — full screen day view ──────────────────────────────────
const RoutineDayDetail = ({ day: rawDay, dayIndex, totalDays, onBack }) => { const day = { name: "Día", exercises: [], ...(rawDay || {}) }; const exercises = asArray(day.exercises).filter(Boolean); return (
  <div style={{ animation: "fadeUp 0.22s ease" }}>
    {/* Back header */}
    <button onClick={onBack}
      style={{ display: "flex", alignItems: "center", gap: 8, background: "none", border: "none", cursor: "pointer", color: t.textSub, fontFamily: "inherit", fontSize: 13, fontWeight: 600, marginBottom: 20, padding: 0 }}>
      <Icon n="back" s={16}/> Todos los días
    </button>

    {/* Day header */}
    <div style={{ marginBottom: 20 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
        <div style={{ width: 32, height: 32, borderRadius: 9, background: t.accentAlpha, border: `1.5px solid rgba(229,140,196,0.3)`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <span style={{ fontSize: 13, fontWeight: 900, color: t.accent }}>{dayIndex + 1}</span>
        </div>
        <div>
          <div style={{ fontSize: 19, fontWeight: 900, color: t.text, letterSpacing: "-0.02em" }}>{day.name}</div>
          <div style={{ fontSize: 12, color: t.textSub, marginTop: 1 }}>{asArray(day.exercises).filter(Boolean).length} ejercicios · Día {dayIndex + 1} de {totalDays}</div>
        </div>
      </div>
    </div>

    {/* Exercise list */}
    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 20 }}>
      {exercises.map((ex, j) => {
        const detailed = asArray(ex.setsList).filter(Boolean).length > 0;
        return (
          <div key={j} style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 14, padding: "14px 16px", display: "flex", alignItems: "flex-start", gap: 14 }}>
            {/* Index */}
            <div style={{ width: 28, height: 28, borderRadius: 8, background: t.bgElevated, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, marginTop: 1 }}>
              <span style={{ fontSize: 12, fontWeight: 800, color: t.textSub }}>{j + 1}</span>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: t.text, marginBottom: 8 }}>
                {ex.emoji ? `${ex.emoji} ` : ""}{ex.name}
              </div>

              {detailed ? (
                // Detailed sets table
                <div style={{ marginBottom: ex.notes ? 8 : 0 }}>
                  <div style={{ background: t.bgElevated, borderRadius: 10, padding: "6px 10px", marginBottom: 6 }}>
                    <div style={{ display: "grid", gridTemplateColumns: "28px 1fr 1fr", gap: 8, fontSize: 9, fontWeight: 700, color: t.textDim, letterSpacing: "0.05em", marginBottom: 4, paddingBottom: 4, borderBottom: `1px solid ${t.border}` }}>
                      <div style={{ textAlign: "center" }}>Nº</div>
                      <div style={{ textAlign: "center" }}>REPS</div>
                      <div style={{ textAlign: "center" }}>RIR / PESO</div>
                    </div>
                    {asArray(ex.setsList).filter(Boolean).map((s, idx) => (
                      <div key={s.id || idx} style={{ display: "grid", gridTemplateColumns: "28px 1fr 1fr", gap: 8, padding: "4px 0", borderBottom: idx < asArray(ex.setsList).length - 1 ? `1px solid rgba(255,255,255,0.04)` : "none" }}>
                        <div style={{ textAlign: "center", fontSize: 11, fontWeight: 900, color: t.accent }}>{idx + 1}</div>
                        <div style={{ textAlign: "center", fontSize: 12, fontWeight: 700, color: t.text }}>{s.reps}</div>
                        <div style={{ textAlign: "center", fontSize: 12, fontWeight: 600, color: s.rir ? t.text : t.textDim }}>{s.rir || "—"}</div>
                      </div>
                    ))}
                  </div>
                  <span style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 20, padding: "4px 10px", fontSize: 11, fontWeight: 600, color: t.textSub, display: "inline-block" }}>
                    ⏱ Descanso {ex.rest}
                  </span>
                </div>
              ) : (
                // Simple chips (legacy)
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: ex.notes ? 8 : 0 }}>
                  <span style={{ background: t.accentAlpha, border: `1px solid rgba(229,140,196,0.2)`, borderRadius: 20, padding: "4px 10px", fontSize: 12, fontWeight: 700, color: t.accent }}>
                    {ex.sets} series
                  </span>
                  <span style={{ background: t.accentAlpha, border: `1px solid rgba(229,140,196,0.2)`, borderRadius: 20, padding: "4px 10px", fontSize: 12, fontWeight: 700, color: t.accent }}>
                    {ex.reps} reps
                  </span>
                  <span style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 20, padding: "4px 10px", fontSize: 12, fontWeight: 600, color: t.textSub }}>
                    ⏱ {ex.rest}
                  </span>
                </div>
              )}

              {safeHttpsUrl(ex.video_url) && (
                <a href={safeHttpsUrl(ex.video_url)} target="_blank" rel="noopener noreferrer"
                  style={{ display: "inline-block", marginTop: 8, fontSize: 12, fontWeight: 800, color: t.accent, textDecoration: "none" }}>
                  ▶ Ver vídeo del ejercicio
                </a>
              )}
              {ex.notes && (
                <div style={{ fontSize: 12, color: t.textSub, lineHeight: 1.5, fontStyle: "italic", marginTop: 6 }}>
                  💬 {ex.notes}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>

    {/* Coach tip */}
    {day.coachTip && (
      <div style={{ background: "linear-gradient(135deg, rgba(229,140,196,0.1), rgba(229,140,196,0.04))", border: `1.5px solid rgba(229,140,196,0.22)`, borderRadius: 16, padding: "16px 18px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
          <span style={{ fontSize: 18 }}>💡</span>
          <span style={{ fontSize: 11, color: t.accent, fontWeight: 800, letterSpacing: "0.06em" }}>RECOMENDACIONES DEL COACH</span>
        </div>
        <div style={{ fontSize: 14, color: t.text, lineHeight: 1.7 }}>{day.coachTip}</div>
      </div>
    )}
  </div>
  );
};

// ─── CRoutine — client routine view ──────────────────────────────────────────
const CRoutine = ({ routine }) => {
  const [selectedDay, setSelectedDay] = useState(null);
  useEffect(() => { window.scrollTo(0, 0); }, [selectedDay]);
  const days = asArray(routine?.days).filter(Boolean);
  const pdfUrl = safeHttpsUrl(routine?.pdf_url);
  const pdfCard = pdfUrl ? (
    <Card accent style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div style={{ width: 44, height: 44, borderRadius: 12, background: "rgba(229,140,196,0.18)", border: "1.5px solid rgba(229,140,196,0.4)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0 }}>📄</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: t.text }}>Tu rutina en PDF</div>
          <div style={{ fontSize: 12, color: t.textSub, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{routine.pdf_name || "rutina.pdf"}</div>
        </div>
      </div>
      <a href={pdfUrl} target="_blank" rel="noopener noreferrer"
        style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 14, background: `linear-gradient(135deg, ${t.accent}, ${t.accentDim})`, color: "#fff", borderRadius: 12, padding: "13px 22px", fontSize: 15, fontWeight: 700, textDecoration: "none", boxShadow: `0 4px 16px ${t.accentGlow}` }}>
        Ver mi rutina (PDF)
      </a>
    </Card>
  ) : null;
  // Empty state — no routine yet, or routine with no days (PDF-only routine shows just the PDF)
  if (!routine || days.length === 0) {
    if (pdfCard) return <div>{pdfCard}</div>;
    return (
      <Card style={{ textAlign: "center", padding: "40px 20px" }}>
        <div style={{ fontSize: 48, marginBottom: 14 }}>💪</div>
        <div style={{ fontSize: 16, fontWeight: 800, color: t.text, marginBottom: 6 }}>Tu rutina está en camino</div>
        <div style={{ fontSize: 13, color: t.textSub, lineHeight: 1.5 }}>
          Tu coach está preparando tu rutina personalizada.<br/>Pronto la tendrás disponible aquí.
        </div>
      </Card>
    );
  }

  // Day detail view
  if (selectedDay !== null && days[selectedDay]) {
    const day = days[selectedDay];
    return (
      <RoutineDayDetail
        day={day}
        dayIndex={selectedDay}
        totalDays={days.length}
        onBack={() => setSelectedDay(null)}
      />
    );
  }

  // Day list view
  return (
    <div>
      {pdfCard}
      <div style={{ marginBottom: 18 }}>
        <div style={{ fontSize: 13, color: t.textSub, fontWeight: 600 }}>{routine.name}</div>
        <div style={{ fontSize: 12, color: t.textDim, marginTop: 2 }}>{days.length} días de entrenamiento</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {days.map((day, i) => (
          <button key={day.id || i} onClick={() => setSelectedDay(i)}
            style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 16, padding: "16px 18px", display: "flex", alignItems: "center", gap: 14, cursor: "pointer", fontFamily: "inherit", textAlign: "left", width: "100%", transition: "border-color 0.15s, transform 0.1s" }}
            onMouseEnter={e => { e.currentTarget.style.borderColor = "rgba(229,140,196,0.3)"; e.currentTarget.style.transform = "translateY(-1px)"; }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = t.border; e.currentTarget.style.transform = "none"; }}
            onTouchStart={e => e.currentTarget.style.transform = "scale(0.98)"}
            onTouchEnd={e => e.currentTarget.style.transform = "scale(1)"}
          >
            {/* Day number */}
            <div style={{ width: 44, height: 44, borderRadius: 12, background: t.bgElevated, border: `1.5px solid ${t.border}`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <span style={{ fontSize: 16, fontWeight: 900, color: t.accent }}>{i + 1}</span>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: t.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{day.name}</div>
              <div style={{ fontSize: 12, color: t.textSub, marginTop: 3 }}>
                {asArray(day.exercises).filter(Boolean).length} ejercicios
                {day.coachTip ? " · 💡 Recomendaciones" : ""}
              </div>
            </div>
            <div style={{ color: t.textDim, flexShrink: 0 }}>
              <Icon n="back" s={16} style={{ transform: "rotate(180deg)" }}/>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};

// ─── v1.2 DIET SECTION CONFIG ─────────────────────────────────────────────────
const SECTION_CONFIG = {
  protein:     { label: "Proteína",      color: "#e58cc4", bg: "rgba(229,140,196,0.10)", border: "rgba(229,140,196,0.25)", emoji: "🥩" },
  carbs:       { label: "Carbohidratos", color: "#a78bfa", bg: "rgba(167,139,250,0.10)", border: "rgba(167,139,250,0.25)", emoji: "🌾" },
  fats:        { label: "Grasas",        color: "#f0a030", bg: "rgba(240,160,48,0.10)",  border: "rgba(240,160,48,0.25)",  emoji: "🫒" },
  fat:         { label: "Grasas",        color: "#f0a030", bg: "rgba(240,160,48,0.10)",  border: "rgba(240,160,48,0.25)",  emoji: "🫒" },
  veggies:     { label: "Verduras",      color: "#5fb98e", bg: "rgba(95,185,142,0.10)",  border: "rgba(95,185,142,0.25)",  emoji: "🥗" },
  fruits:      { label: "Frutas",        color: "#e58cc4", bg: "rgba(229,140,196,0.10)", border: "rgba(229,140,196,0.25)", emoji: "🍓" },
  extras:      { label: "Adicionales",   color: "#6ee7b7", bg: "rgba(110,231,183,0.10)", border: "rgba(110,231,183,0.25)", emoji: "➕" },
  intraWorkout:{ label: "Intra-Entreno", color: "#f2b3da", bg: "rgba(242,179,218,0.10)",  border: "rgba(242,179,218,0.25)",  emoji: "⚡" },
};

// Section block (protein / carbs / fats / extras / intraWorkout)
const MealSection = ({ section: rawSection }) => {
  const section = rawSection || {};
  const cfg = SECTION_CONFIG[section.type] || SECTION_CONFIG.extras;
  const items = asArray(section.items).filter(Boolean);
  return (
    <div style={{ background: cfg.bg, border: `1px solid ${cfg.border}`, borderRadius: 12, padding: "12px 14px", marginBottom: 8 }}>
      {/* Section header */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: 15 }}>{cfg.emoji}</span>
        <span style={{ fontSize: 11, fontWeight: 800, color: cfg.color, letterSpacing: "0.07em", textTransform: "uppercase" }}>{section.title || cfg.label}</span>
        {(section.type === "protein" || section.type === "carbs" || section.type === "fats" || section.type === "fat" || section.type === "veggies" || section.type === "fruits") && items.length > 1 && (
          <span style={{ fontSize: 10, color: cfg.color, opacity: 0.6, marginLeft: "auto" }}>Elige 1 opción</span>
        )}
      </div>
      {/* Items */}
      <div>
        {items.map((item, i) => {
          const hasComponents = asArray(item.components).filter(Boolean).length > 1;
          return (
            <div key={item.id || i} style={{ padding: "9px 0", borderBottom: i < items.length - 1 ? `1px solid rgba(255,255,255,0.05)` : "none" }}>
              {hasComponents ? (
                <>
                  <div style={{ fontSize: 11, fontWeight: 700, color: cfg.color, letterSpacing: "0.04em", marginBottom: 6 }}>OPCIÓN {String.fromCharCode(65 + i)} · combinación</div>
                  {asArray(item.components).filter(Boolean).map((comp, ci) => (
                    <div key={comp.id || ci} style={{ display: "flex", alignItems: "center", gap: 10, paddingLeft: 8, marginBottom: 4 }}>
                      <div style={{ width: 28, height: 28, borderRadius: 7, background: "rgba(255,255,255,0.05)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, flexShrink: 0 }}>
                        {comp.emoji || "🍽️"}
                      </div>
                      <div style={{ flex: 1, minWidth: 0, fontSize: 12, color: t.text }}>{comp.name}</div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: cfg.color }}>{isFinite(parseNum(comp.grams)) ? `${parseNum(comp.grams)} g` : "—"}</div>
                    </div>
                  ))}
                </>
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ width: 36, height: 36, borderRadius: 9, background: "rgba(255,255,255,0.06)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>
                    {item.emoji || "🍽️"}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: t.text }}>{item.name}</div>
                    {item.notes && <div style={{ fontSize: 11, color: t.textSub, marginTop: 1 }}>{item.notes}</div>}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: cfg.color, flexShrink: 0 }}>{item.amount}</div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// Meal card (expandable)
const MealCard = ({ meal: rawMeal, index }) => {
  const meal = rawMeal || {};
  const [open, setOpen] = useState(index === 0);
  return (
    <div style={{ borderRadius: 18, overflow: "hidden", border: `1.5px solid ${open ? "rgba(229,140,196,0.3)" : t.border}`, background: t.bgCard, marginBottom: 12, transition: "border-color 0.2s" }}>
      {/* Header — always visible, tap to expand */}
      <button onClick={() => setOpen(o => !o)}
        style={{ width: "100%", background: "none", border: "none", cursor: "pointer", padding: "16px 18px", display: "flex", alignItems: "center", gap: 14, fontFamily: "inherit", textAlign: "left" }}>
        {/* Meal number badge */}
        <div style={{ width: 42, height: 42, borderRadius: 12, background: open ? "rgba(229,140,196,0.2)" : "rgba(255,255,255,0.05)", border: `1.5px solid ${open ? "rgba(229,140,196,0.4)" : t.border}`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, transition: "all 0.2s" }}>
          <span style={{ fontSize: 16, fontWeight: 900, color: open ? t.accent : t.textSub }}>{index + 1}</span>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: t.text, letterSpacing: "-0.01em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{meal.title}</div>
          <div style={{ fontSize: 12, color: t.textSub, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{meal.subtitle}{meal.time ? ` · ${meal.time}` : ""}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, flexShrink: 0 }}>
          <Pill>{isFinite(parseNum(meal.kcal)) ? parseNum(meal.kcal) : "—"} kcal</Pill>
          <div style={{ color: open ? t.accent : t.textDim, transition: "transform 0.2s, color 0.2s", transform: open ? "rotate(180deg)" : "none" }}>
            <Icon n="down" s={16}/>
          </div>
        </div>
      </button>

      {/* Body — sections */}
      {open && (
        <div style={{ padding: "0 14px 14px", animation: "fadeUp 0.2s ease" }}>
          <div style={{ height: 1, background: t.border, marginBottom: 14 }}/>
          {asArray(meal.sections).filter(Boolean).map((section, si) => (
            <MealSection key={section.id || si} section={section}/>
          ))}
        </div>
      )}
    </div>
  );
};

// ─── CDiet — main client diet view (v1.2) ─────────────────────────────────────
const CDiet = ({ diet }) => {
  const meals = asArray(diet?.meals).filter(Boolean);
  const pdfUrl = safeHttpsUrl(diet?.pdf_url);
  if (!diet || (!pdfUrl && !meals.length)) return <Empty icon="food" text="Sin dieta asignada aún" />;
  const hasMeals = meals.length > 0;
  const macroVal = v => isFinite(parseNum(v)) ? parseNum(v) : "—";
  const macroG = v => isFinite(parseNum(v)) ? `${parseNum(v)} g` : "—";
  const macros = [
    { label: "Kcal",     value: macroVal(diet.calories), color: t.warn    },
    { label: "Proteína", value: macroG(diet.protein),    color: t.accent  },
    { label: "Carbos",   value: macroG(diet.carbs),      color: "#a78bfa" },
    { label: "Grasa",    value: macroG(diet.fat),        color: t.textSub },
  ];

  return (
    <div>
      {/* Diet name */}
      {diet.name && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13, color: t.textSub, fontWeight: 600 }}>{diet.name}</div>
        </div>
      )}

      {/* Dieta en PDF */}
      {pdfUrl && (
        <Card accent style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ width: 44, height: 44, borderRadius: 12, background: "rgba(229,140,196,0.18)", border: "1.5px solid rgba(229,140,196,0.4)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0 }}>📄</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 800, color: t.text }}>Tu dieta en PDF</div>
              <div style={{ fontSize: 12, color: t.textSub, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{diet.pdf_name || "dieta.pdf"}</div>
            </div>
          </div>
          <a href={pdfUrl} target="_blank" rel="noopener noreferrer"
            style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 14, background: `linear-gradient(135deg, ${t.accent}, ${t.accentDim})`, color: "#fff", borderRadius: 12, padding: "13px 22px", fontSize: 15, fontWeight: 700, textDecoration: "none", boxShadow: `0 4px 16px ${t.accentGlow}` }}>
            Ver mi dieta (PDF)
          </a>
        </Card>
      )}

      {/* Macros bar — unchanged from v1.1 */}
      {hasMeals && (
      <Card accent style={{ marginBottom: 16 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 4 }}>
          {macros.map(m => (
            <div key={m.label} style={{ textAlign: "center", padding: "10px 4px" }}>
              <div style={{ fontSize: 16, fontWeight: 900, color: m.color, letterSpacing: "-0.02em" }}>{m.value}</div>
              <div style={{ fontSize: 10, color: t.textSub, fontWeight: 600, marginTop: 3 }}>{m.label}</div>
            </div>
          ))}
        </div>
      </Card>
      )}

      {/* Recommendations / notes from coach */}
      {typeof diet.notes === "string" && diet.notes.trim() && (
        <div style={{ background: "linear-gradient(135deg, rgba(240,160,48,0.1), rgba(240,160,48,0.03))", border: "1.5px solid rgba(240,160,48,0.25)", borderRadius: 14, padding: "14px 16px", marginBottom: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#f0a030", letterSpacing: "0.05em", marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>
            📝 RECOMENDACIONES DE TU COACH
          </div>
          <div style={{ fontSize: 13, color: t.text, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{diet.notes}</div>
        </div>
      )}

      {/* Meal cards */}
      <div>
        {meals.map((meal, i) => (
          <MealCard key={meal.id || i} meal={meal} index={i}/>
        ))}
      </div>
    </div>
  );
};

const CWeight = ({ client, weights: rawWeights, db, setDb }) => {
  const weights = asArray(rawWeights);
  const [val, setVal] = useState("");
  const [saving, setSaving] = useState(false);
  const add = async () => {
    if (saving) return;
    const w = parseNum(val);
    const wErr = validateWeight(w, { required: true });
    if (wErr) return alert(wErr);
    const date = localToday();
    setSaving(true);
    // Update local state
    const res = await saveWeightEntry(client.id, date, w);
    setSaving(false);
    if (!res) return alert(sbErr("No se pudo guardar el peso"));
    setDb(p => ({ ...p, weightHistory: { ...p.weightHistory, [client.id]: [...(p.weightHistory[client.id]||[]).filter(e => e.date !== date), { date, weight: w }].sort((a,b)=>(a.date||"").localeCompare(b.date||"")) } }));
    setVal("");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Card accent><WeightChart data={weights}/></Card>

      {/* Add */}
      <Card>
        <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 12 }}>REGISTRAR HOY</div>
        <div style={{ display: "flex", gap: 10 }}>
          <input value={val} onChange={e => setVal(e.target.value)} type="number" inputMode="decimal" step="0.1" placeholder="ej: 65,5" aria-label="Tu peso de hoy en kilos"
            style={{ flex: 1, background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "13px 16px", color: t.text, fontSize: 16, fontFamily: "inherit", outline: "none" }}/>
          <Btn onClick={add} disabled={saving} aria-label="Guardar peso" style={{ paddingLeft: 18, paddingRight: 18 }}><Icon n="plus" s={17}/></Btn>
        </div>
      </Card>

      {/* History */}
      <div>
        <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 10 }}>HISTORIAL</div>
        <Card>
          {weights.length === 0 && <div style={{ color: t.textSub, fontSize: 14, padding: "8px 0" }}>Aún no tienes registros de peso.</div>}
          {[...weights].reverse().slice(0,10).map((w,i,arr) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "13px 0", borderBottom: i < arr.length-1 ? `1px solid ${t.border}` : "none" }}>
              <span style={{ fontSize: 14, color: t.textSub }}>{fmtDateShort(w.date)}</span>
              <span style={{ fontSize: 16, fontWeight: 800, color: t.text }}>{w.weight} <span style={{ fontSize: 12, color: t.textDim, fontWeight: 500 }}>kg</span></span>
            </div>
          ))}
        </Card>
      </div>
    </div>
  );
};

const CNotes = ({ client, notes: rawNotes }) => { const notes = asArray(rawNotes); return (
  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
    {!isNoInjuriesText(client.injuries) && (
      <div style={{ background: t.dangerAlpha, border: `1.5px solid rgba(224,90,90,0.2)`, borderRadius: 16, padding: "16px 18px" }}>
        <div style={{ fontSize: 10, color: t.danger, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 6 }}>LESIONES / LIMITACIONES</div>
        <div style={{ fontSize: 14, color: t.text, lineHeight: 1.6 }}>{client.injuries}</div>
      </div>
    )}
    {client.personalNotes && (
      <Card>
        <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 6 }}>NOTAS PERSONALES</div>
        <div style={{ fontSize: 14, color: t.text, lineHeight: 1.6 }}>{client.personalNotes}</div>
      </Card>
    )}
    <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em" }}>NOTAS DEL COACH</div>
    {notes.length===0 && <Empty icon="notes" text="Sin notas aún"/>}
    {notes.map((n,i) => (
      <Card key={i}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <Pill color={n.type==="injury"?"danger":n.type==="progress"?"accent":n.type==="nutrition"?"accent":"default"}>
            {n.type==="injury"?"Lesión":n.type==="progress"?"Progreso":n.type==="nutrition"?"Nutrición":"General"}
          </Pill>
          <span style={{ fontSize: 12, color: t.textDim }}>{fmtDateShort(n.date)}</span>
        </div>
        <div style={{ fontSize: 14, color: t.text, lineHeight: 1.6 }}>{n.note}</div>
      </Card>
    ))}
  </div>
  );
};

// ─── AdminSettings — change password/username ─────────────────────────────────
const AdminSettings = ({ onBack, onChangelog, onAdmins, onPaymentSettings, isSuperAdmin }) => {
  const { currentUser, setDb, setCurrentUser, logout, loadAdmins } = useApp();
  const [name, setName] = useState(currentUser.name);
  const [email, setEmail] = useState(currentUser.email);
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");
  // Foto inicial: solo se parchean los campos realmente editados aquí
  // (nunca rol ni otros campos con copia vieja).
  const initialRef = useRef({ name: currentUser.name || "", email: cleanEmailOf(currentUser.email) });

  const save = async () => {
    if (!name.trim() || !email.trim()) { setErr("Nombre y usuario son obligatorios"); return; }
    setErr("");
    if (password && !currentPassword) { setErr("Introduce tu contraseña actual para cambiarla"); return; }
    if (password && password.length < 6) { setErr("La contraseña debe tener al menos 6 caracteres"); return; }
    const cleanEmail = cleanEmailOf(email);
    const patch = {};
    if (name.trim() !== initialRef.current.name) patch.name = name.trim();
    if (cleanEmail !== initialRef.current.email) patch.email = cleanEmail;
    if (!Object.keys(patch).length && !password) { setSaved(true); setTimeout(() => setSaved(false), 2000); return; }
    if (patch.email) {
      const taken = await emailTakenOnServer(cleanEmail, { excludeAdminId: currentUser.id });
      if (taken === null) { setErr(sbErr("No se pudo comprobar el usuario")); return; }
      if (taken) { setErr("Ese correo ya tiene un usuario"); return; }
    }
    let query = `id=eq.${encodeURIComponent(currentUser.id)}`;
    if (password) {
      // Validar la actual contra el servidor y parchear solo si sigue siendo esa
      const rows = await sb.select("admins", `?id=eq.${encodeURIComponent(currentUser.id)}&select=password`);
      if (!Array.isArray(rows) || !rows.length) { setErr(sbErr("No se pudo comprobar tu contraseña actual")); return; }
      if (rows[0].password !== currentPassword) { setErr("La contraseña actual no es correcta"); return; }
      patch.password = password;
      patch.password_changed = true;
    }
    const res = await sb.patch("admins", query, patch);
    if (!res) { setErr(sbErr("No se pudo guardar")); return; }
    const localPatch = {
      ...(patch.name ? { name: patch.name } : {}),
      ...(patch.email ? { email: patch.email } : {}),
      ...(password ? { passwordChanged: true } : {}),
    };
    const updated = { ...currentUser, ...localPatch };
    delete updated.password;
    persistCurrentUser(updated);
    setDb(p => ({ ...p, users: p.users.map(u => u.id === currentUser.id ? { ...u, ...localPatch, ...(password ? { password } : {}) } : u) }));
    setCurrentUser(prev => ({ ...prev, ...localPatch }));
    if (patch.email) updateRemembered(cleanEmail);
    initialRef.current = { name: name.trim(), email: cleanEmail };
    if (patch.name || patch.email) loadAdmins(); // contexto admins al día tras renombrar
    setSaved(true); setTimeout(() => setSaved(false), 2000);
    if (password) { setPassword(""); setCurrentPassword(""); }
  };

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>
      <div style={{ fontSize: 22, fontWeight: 900, color: t.text, marginBottom: 4 }}>⚙️ Ajustes</div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 20 }}>Tu cuenta y configuración del sistema.</div>

      {/* MI CUENTA */}
      <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>MI CUENTA</div>
      <Card style={{ marginBottom: 18 }}>
        <Field label="NOMBRE" value={name} onChange={setName}/>
        <Field label="USUARIO (login)" value={email} onChange={setEmail}/>
        <Field label="CONTRASEÑA ACTUAL (solo si la cambias)" value={currentPassword} onChange={setCurrentPassword} type="password" placeholder="Tu contraseña actual"/>
        <Field label="NUEVA CONTRASEÑA" value={password} onChange={setPassword} type="password" placeholder="Dejar vacío para no cambiar"/>
        {err && <div style={{ color: t.danger, fontSize: 13, marginBottom: 12 }}>{err}</div>}
        <Btn onClick={save} variant={saved?"ghost":"primary"}>
          {saved ? <><Icon n="check" s={14}/> Guardado</> : <><Icon n="edit" s={14}/> Guardar cambios</>}
        </Btn>
      </Card>

      {/* ADMINISTRACIÓN */}
      {isSuperAdmin && (
        <>
          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>ADMINISTRACIÓN</div>
          <button onClick={onAdmins}
            style={{ marginBottom: 8, width: "100%", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", display: "flex", alignItems: "center", gap: 12, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
            <div style={{ width: 40, height: 40, borderRadius: 11, background: t.accentAlpha, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>👥</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>Gestionar administradores</div>
              <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>Crear y gestionar cuentas de admin</div>
            </div>
            <Icon n="back" s={16} style={{ transform: "rotate(180deg)", color: t.textDim }}/>
          </button>
          {onPaymentSettings && (
            <button onClick={onPaymentSettings}
              style={{ marginBottom: 8, width: "100%", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", display: "flex", alignItems: "center", gap: 12, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
              <div style={{ width: 40, height: 40, borderRadius: 11, background: t.accentAlpha, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>💼</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>Configuración de pagos</div>
                <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>Destinatarios y formas de pago</div>
              </div>
              <Icon n="back" s={16} style={{ transform: "rotate(180deg)", color: t.textDim }}/>
            </button>
          )}
        </>
      )}

      {/* GENERAL */}
      <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8, marginTop: isSuperAdmin ? 18 : 0 }}>GENERAL</div>
      {onChangelog && (
        <button onClick={onChangelog}
          style={{ marginBottom: 8, width: "100%", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", display: "flex", alignItems: "center", gap: 12, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
          <div style={{ width: 40, height: 40, borderRadius: 11, background: t.accentAlpha, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>📋</div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>Historial de actualizaciones</div>
            <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>Ver todos los cambios por versión</div>
          </div>
          <Icon n="back" s={16} style={{ transform: "rotate(180deg)", color: t.textDim }}/>
        </button>
      )}
      <button onClick={logout}
        style={{ marginBottom: 8, width: "100%", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", display: "flex", alignItems: "center", gap: 12, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
        <div style={{ width: 40, height: 40, borderRadius: 11, background: t.dangerAlpha, display: "flex", alignItems: "center", justifyContent: "center", color: t.danger }}>
          <Icon n="logout" s={18}/>
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>Cerrar sesión</div>
          <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>Salir de la aplicación</div>
        </div>
        <Icon n="back" s={16} style={{ transform: "rotate(180deg)", color: t.textDim }}/>
      </button>
    </div>
  );
};

// ─── AdminBaseDiets — manage editable base diets ─────────────────────────────
const AdminBaseDiets = ({ onBack }) => {
  const { currentUser, customFoods } = useApp();
  const [selectedId, setSelectedId] = useState(null);
  const [diets, setDiets] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const ALL_FOODS = [...FOOD_DB, ...(customFoods || []).map(f => ({
    name: f.name, emoji: f.emoji || "🍽️",
    prot: +f.prot, carb: +f.carb, fat: +f.fat, kcal: +f.kcal,
    cat: f.cat, custom: true,
  }))];

  const load = async () => {
    setLoading(true);
    const rows = await sb.select("base_diets", "?order=id");
    if (!Array.isArray(rows)) { setLoadError(true); setLoading(false); return; }
    setLoadError(false);
    const map = {};
    rows.forEach(r => { map[r.id] = r; });
    setDiets(map);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  if (selectedId) {
    return <BaseDietEditor baseDietId={selectedId} initialMeals={diets[selectedId]?.meals || []}
      baseDietName={diets[selectedId]?.name || selectedId}
      allFoods={ALL_FOODS} currentUser={currentUser}
      onBack={() => { setSelectedId(null); load(); }}/>;
  }

  const diet1800 = diets["female-1800"];
  const diet3000 = diets["male-3000"];
  const countMeals = d => d?.meals?.length || 0;

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>
      <div style={{ fontSize: 20, fontWeight: 900, color: t.text, marginBottom: 6 }}>Dietas base</div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 20 }}>Estas son las plantillas que se aplican con "Generar dieta base"</div>

      {loading && <div style={{ textAlign:"center", color:t.textSub, padding:40, animation:"pulse 1.5s infinite" }}>Cargando...</div>}

      {!loading && loadError && (
        <LoadErrorBox text="No se pudieron cargar las dietas base. Editar ahora podría sobrescribir la personalizada con la de fábrica, así que la edición queda bloqueada hasta reintentar." onRetry={load}/>
      )}

      {!loading && !loadError && (
        <>
          <button onClick={() => setSelectedId("female-1800")}
            style={{ width: "100%", background: t.bgCard, border: `1.5px solid rgba(224,90,138,0.25)`, borderRadius: 14, padding: "16px 18px", marginBottom: 12, display: "flex", alignItems: "center", gap: 14, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
            <div style={{ width: 48, height: 48, borderRadius: 12, background: "linear-gradient(135deg, #e05a8a, #c04070)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, color: "white", fontWeight: 900 }}>♀</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 15, fontWeight: 800, color: t.text }}>Mujer · 1800 kcal</div>
              <div style={{ fontSize: 12, color: t.textSub, marginTop: 3 }}>
                {countMeals(diet1800) === 0 ? "Usando plantilla por defecto" : `${countMeals(diet1800)} comida${countMeals(diet1800) !== 1 ? "s" : ""} · Personalizada`}
              </div>
            </div>
            <Icon n="back" s={16} style={{ transform: "rotate(180deg)", color: t.textDim }}/>
          </button>

          <button onClick={() => setSelectedId("male-3000")}
            style={{ width: "100%", background: t.bgCard, border: `1.5px solid rgba(229,140,196,0.25)`, borderRadius: 14, padding: "16px 18px", marginBottom: 12, display: "flex", alignItems: "center", gap: 14, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
            <div style={{ width: 48, height: 48, borderRadius: 12, background: `linear-gradient(135deg, ${t.accent}, ${t.accentDim})`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, color: "white", fontWeight: 900 }}>♂</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 15, fontWeight: 800, color: t.text }}>Hombre · 3000 kcal</div>
              <div style={{ fontSize: 12, color: t.textSub, marginTop: 3 }}>
                {countMeals(diet3000) === 0 ? "Usando plantilla por defecto" : `${countMeals(diet3000)} comida${countMeals(diet3000) !== 1 ? "s" : ""} · Personalizada`}
              </div>
            </div>
            <Icon n="back" s={16} style={{ transform: "rotate(180deg)", color: t.textDim }}/>
          </button>

          <div style={{ fontSize: 11, color: t.textDim, marginTop: 14, lineHeight: 1.6, padding: "12px 14px", background: t.bgElevated, borderRadius: 10 }}>
            💡 Al editar una dieta base, cuando el admin pulse "Generar dieta base" en el perfil de una clienta se aplicará la versión guardada aquí. Si no se edita ninguna, se usa la plantilla por defecto del código.
          </div>
        </>
      )}
    </div>
  );
};

// ─── BaseDietEditor — same editor as AEditDiet but saves to base_diets ───────
const BaseDietEditor = ({ baseDietId, initialMeals, baseDietName, allFoods, currentUser, onBack }) => {
  const normalizeMeals = ms => asArray(ms).filter(Boolean).map(m => ({ ...m,
    sections: asArray(m.sections).filter(Boolean).map(sec => ({ ...sec,
      items: asArray(sec.items).filter(Boolean).map(i => ({ ...i,
        components: Array.isArray(i.components) ? i.components.filter(Boolean) : i.components })) })) }));
  const [meals, setMeals] = useState(() => normalizeMeals(initialMeals));
  const [openMeal, setOpenMeal] = useState(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  // Re-load meals if initialMeals reference changes (async loads)
  useEffect(() => { setMeals(normalizeMeals(initialMeals)); }, [initialMeals]);

  // Defaults helper (reused)
  const mkDefaultMeals = () => {
    if (baseDietId === "female-1800") {
      return [
        { id:"m1", title:"Comida 1", subtitle:"Desayuno", time:"08:00", sections:[
          {id:"s-p-m1",type:"protein",title:"Proteínas",items:[mkItem2("Claras de huevo",200,allFoods),mkItem2("Huevos enteros",100,allFoods)].filter(Boolean)},
          {id:"s-c-m1",type:"carbs",title:"Hidratos",items:[mkItem2("Avena",50,allFoods),mkItem2("Pan",60,allFoods)].filter(Boolean)},
          {id:"s-f-m1",type:"fat",title:"Grasas",items:[mkItem2("Crema cacahuete",15,allFoods),mkItem2("Aguacate",50,allFoods)].filter(Boolean)},
        ]},
        { id:"m2", title:"Comida 2", subtitle:"Almuerzo", time:"14:00", sections:[
          {id:"s-p-m2",type:"protein",title:"Proteínas",items:[mkItem2("Pollo / Pavo",130,allFoods),mkItem2("Ternera (magra)",120,allFoods)].filter(Boolean)},
          {id:"s-c-m2",type:"carbs",title:"Hidratos",items:[mkItem2("Arroz (seco)",70,allFoods),mkItem2("Pasta (seca)",65,allFoods)].filter(Boolean)},
          {id:"s-f-m2",type:"fat",title:"Grasas",items:[mkItem2("AOVE (Aceite)",10,allFoods),mkItem2("Aguacate",60,allFoods)].filter(Boolean)},
        ]},
        { id:"m3", title:"Comida 3", subtitle:"Cena", time:"21:00", sections:[
          {id:"s-p-m3",type:"protein",title:"Proteínas",items:[mkItem2("Pescado blanco",180,allFoods),mkItem2("Salmón ahumado",120,allFoods)].filter(Boolean)},
          {id:"s-c-m3",type:"carbs",title:"Hidratos",items:[mkItem2("Patata",250,allFoods),mkItem2("Boniato",220,allFoods)].filter(Boolean)},
          {id:"s-f-m3",type:"fat",title:"Grasas",items:[mkItem2("AOVE (Aceite)",10,allFoods),mkItem2("Queso Havarti",25,allFoods)].filter(Boolean)},
        ]},
        { id:"m4", title:"Comida Post-Entreno", subtitle:"Después del entrenamiento", time:"18:00", sections:[
          {id:"s-p-m4",type:"protein",title:"Proteínas",items:[mkItem2("Whey Protein",30,allFoods),mkItem2("Yogur de proteína",200,allFoods)].filter(Boolean)},
          {id:"s-c-m4",type:"carbs",title:"Hidratos",items:[mkItem2("Crema de arroz",50,allFoods),mkItem2("Corn Flakes 0%",50,allFoods)].filter(Boolean)},
          {id:"s-f-m4",type:"fat",title:"Grasas",items:[mkItem2("Frutos secos",30,allFoods),mkItem2("Chocolate 85%",20,allFoods)].filter(Boolean)},
        ]},
      ];
    }
    return [
      { id:"m1", title:"Comida 1", subtitle:"Desayuno", time:"08:00", sections:[
        {id:"s-p-m1",type:"protein",title:"Proteínas",items:[mkItem2("Claras de huevo",250,allFoods),mkItem2("Huevos enteros",150,allFoods)].filter(Boolean)},
        {id:"s-c-m1",type:"carbs",title:"Hidratos",items:[mkItem2("Avena",80,allFoods),mkItem2("Pan",100,allFoods)].filter(Boolean)},
        {id:"s-f-m1",type:"fat",title:"Grasas",items:[mkItem2("Crema cacahuete",20,allFoods),mkItem2("Aguacate",70,allFoods)].filter(Boolean)},
      ]},
      { id:"m2", title:"Comida 2", subtitle:"Almuerzo", time:"14:00", sections:[
        {id:"s-p-m2",type:"protein",title:"Proteínas",items:[mkItem2("Pollo / Pavo",250,allFoods),mkItem2("Ternera (magra)",230,allFoods)].filter(Boolean)},
        {id:"s-c-m2",type:"carbs",title:"Hidratos",items:[mkItem2("Arroz (seco)",110,allFoods),mkItem2("Pasta (seca)",100,allFoods)].filter(Boolean)},
        {id:"s-f-m2",type:"fat",title:"Grasas",items:[mkItem2("AOVE (Aceite)",12,allFoods),mkItem2("Aguacate",80,allFoods)].filter(Boolean)},
      ]},
      { id:"m3", title:"Comida 3", subtitle:"Cena", time:"21:00", sections:[
        {id:"s-p-m3",type:"protein",title:"Proteínas",items:[mkItem2("Pescado blanco",300,allFoods),mkItem2("Salmón ahumado",200,allFoods)].filter(Boolean)},
        {id:"s-c-m3",type:"carbs",title:"Hidratos",items:[mkItem2("Patata",450,allFoods),mkItem2("Boniato",400,allFoods)].filter(Boolean)},
        {id:"s-f-m3",type:"fat",title:"Grasas",items:[mkItem2("AOVE (Aceite)",12,allFoods),mkItem2("Queso Havarti",35,allFoods)].filter(Boolean)},
      ]},
      { id:"m4", title:"Comida Post-Entreno", subtitle:"Después del entrenamiento", time:"18:00", sections:[
        {id:"s-p-m4",type:"protein",title:"Proteínas",items:[mkItem2("Whey Protein",60,allFoods),mkItem2("Yogur de proteína",400,allFoods)].filter(Boolean)},
        {id:"s-c-m4",type:"carbs",title:"Hidratos",items:[mkItem2("Crema de arroz",80,allFoods),mkItem2("Corn Flakes 0%",80,allFoods)].filter(Boolean)},
        {id:"s-f-m4",type:"fat",title:"Grasas",items:[mkItem2("Frutos secos",30,allFoods),mkItem2("Chocolate 85%",25,allFoods)].filter(Boolean)},
      ]},
    ];
  };

  useEffect(() => {
    if (!meals || meals.length === 0) {
      setMeals(mkDefaultMeals());
    }
  }, []);

  // Auto-calculate totals — only first option (A) of each section
  const totals = (() => {
    let kcal = 0, prot = 0, carb = 0, fat = 0;
    (meals || []).forEach(m => {
      (m.sections || []).forEach(s => {
        const firstItem = s.items?.[0];
        if (firstItem?.macros) {
          kcal += +firstItem.macros.kcal || 0;
          prot += +firstItem.macros.prot || 0;
          carb += +firstItem.macros.carb || 0;
          fat  += +firstItem.macros.fat  || 0;
        }
      });
    });
    return { kcal: Math.round(kcal), prot: prot.toFixed(0), carb: carb.toFixed(0), fat: fat.toFixed(0) };
  })();

  const save = async () => {
    setSaving(true);
    // Strip empty veggies/fruits sections before persisting
    const cleanedMeals = (meals || []).map(m => ({
      ...m,
      sections: (m.sections || []).filter(s => {
        if ((s.type === "veggies" || s.type === "fruits") && (!s.items || s.items.length === 0)) return false;
        return true;
      }),
    }));
    const res = await sb.upsert("base_diets", {
      id: baseDietId, name: baseDietName, gender: baseDietId.startsWith("female") ? "female" : "male",
      meals: cleanedMeals, updated_by: currentUser.id, updated_at: new Date().toISOString(),
    });
    setSaving(false);
    if (!res) { alert(sbErr("No se pudo guardar la plantilla")); return; }
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const resetToDefault = () => {
    if (!confirm("Esto eliminará tus cambios y restaurará la plantilla original. ¿Continuar?")) return;
    setMeals(mkDefaultMeals());
  };

  const updMeal = (id, k, v) => setMeals(p => p.map(m => m.id === id ? { ...m, [k]: v } : m));
  const rmMeal = id => setMeals(p => p.filter(m => m.id !== id));
  const addMeal = () => {
    const id = newId("m-");
    setMeals(p => [...p, {
      id, title: `Comida ${p.length + 1}`, subtitle: "", time: "",
      sections: [
        { id: "s-p-" + id, type: "protein", title: "Proteínas", items: [] },
        { id: "s-c-" + id, type: "carbs",   title: "Hidratos",  items: [] },
        { id: "s-f-" + id, type: "fat",     title: "Grasas",    items: [] },
        { id: "s-v-" + id, type: "veggies", title: "Verduras",  items: [] },
        { id: "s-r-" + id, type: "fruits",  title: "Frutas",    items: [] },
      ],
    }]);
    setOpenMeal(id);
  };

  const rmItem = (mealId, secId, iid) => setMeals(p => p.map(m => m.id !== mealId ? m : { ...m, sections: m.sections.map(s => s.id !== secId ? s : { ...s, items: s.items.filter(i => i.id !== iid) }) }));

  const updItemGrams = (mealId, secId, iid, newGrams) => {
    setMeals(p => p.map(m => m.id !== mealId ? m : { ...m, sections: m.sections.map(s => s.id !== secId ? s : { ...s, items: s.items.map(i => {
      if (i.id !== iid) return i;
      const food = allFoods.find(f => f.name === i.foodName);
      if (!food) return { ...i, amount: `${newGrams}g`, grams: +newGrams };
      const g = +newGrams || 0;
      return { ...i, amount: `${g}g`, grams: g, macros: {
        kcal: Math.round((food.kcal * g) / 100),
        prot: ((food.prot * g) / 100).toFixed(1),
        carb: ((food.carb * g) / 100).toFixed(1),
        fat:  ((food.fat  * g) / 100).toFixed(1),
      } };
    }) }) }));
  };

  const addFoodItem = (mealId, secId, food, grams) => {
    const g = +grams || 100;
    const macros = {
      kcal: Math.round((food.kcal * g) / 100),
      prot: ((food.prot * g) / 100).toFixed(1),
      carb: ((food.carb * g) / 100).toFixed(1),
      fat:  ((food.fat  * g) / 100).toFixed(1),
    };
    const iid = newId("i-");
    const newItem = { id: iid, name: food.name, emoji: food.emoji, amount: `${g}g`, grams: g, foodName: food.name, macros };

    setMeals(p => p.map(m => {
      if (m.id !== mealId) return m;
      const sections = m.sections || [];
      // If section exists, just append item
      if (sections.find(s => s.id === secId)) {
        return { ...m, sections: sections.map(s => s.id !== secId ? s : { ...s, items: [...s.items, newItem] }) };
      }
      // Section doesn't exist (placeholder being materialized)
      // secId format: "s-{type}-{mealId}-placeholder"
      const match = secId.match(/^s-(\w+)-/);
      if (match) {
        const type = match[1];
        const titleMap = { protein: "Proteínas", carbs: "Hidratos", fat: "Grasas", veggies: "Verduras", fruits: "Frutas" };
        return { ...m, sections: [...sections, { id: "s-" + type + "-" + mealId, type, title: titleMap[type] || type, items: [newItem] }] };
      }
      return m;
    }));
  };

  const secConfig = {
    protein: { label: "🥩 Proteínas", cat: "proteina",     color: "#e05a5a", border: "rgba(224,90,90,0.25)" },
    carbs:   { label: "🍚 Hidratos",  cat: "carbohidrato", color: "#f0a030", border: "rgba(240,160,48,0.25)" },
    fat:     { label: "🥑 Grasas",    cat: "grasa",        color: "#8ac942", border: "rgba(138,201,66,0.25)" },
    veggies: { label: "🥗 Verduras",  cat: "verdura",      color: "#5fb98e", border: "rgba(95,185,142,0.25)" },
    fruits:  { label: "🍓 Frutas",    cat: "fruta",        color: "#e58cc4", border: "rgba(229,140,196,0.25)" },
  };
  const letters = ["A","B","C","D","E","F","G","H"];
  const si = { background:t.bg, border:`1px solid ${t.border}`, borderRadius:8, padding:"8px 10px", color:t.text, fontSize:12, fontFamily:"inherit", outline:"none" };

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver a dietas base
      </button>
      <div style={{ fontSize: 20, fontWeight: 900, color: t.text, marginBottom: 16 }}>{baseDietName}</div>

      {/* Totals */}
      <div style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 16 }}>
        <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 4 }}>MACROS TOTALES (Opción A)</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 6, textAlign: "center", marginTop: 10 }}>
          {[["🔥","Kcal",totals.kcal,""],["💪","Prot",totals.prot,"g"],["🌾","Carbs",totals.carb,"g"],["🥑","Grasas",totals.fat,"g"]].map(([ico,lbl,val,unit]) => (
            <div key={lbl} style={{ background: t.bgElevated, borderRadius: 10, padding: "10px 4px" }}>
              <div style={{ fontSize: 16 }}>{ico}</div>
              <div style={{ fontSize: 17, fontWeight: 900, color: t.text }}>{val}{unit}</div>
              <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700 }}>{lbl}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Meals */}
      {(meals || []).map(meal => {
        const isOpen = openMeal === meal.id;
        return (
          <div key={meal.id} style={{ border: `1.5px solid ${isOpen ? "rgba(229,140,196,0.3)" : t.border}`, borderRadius: 14, marginBottom: 10, overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 14px", background: isOpen ? "rgba(229,140,196,0.06)" : "transparent" }}>
              <button onClick={() => setOpenMeal(isOpen ? null : meal.id)}
                style={{ flex: 1, background: "none", border: "none", cursor: "pointer", textAlign: "left", fontFamily: "inherit", display: "flex", alignItems: "center", gap: 10 }}>
                <div style={{ color: isOpen ? t.accent : t.textDim, transform: isOpen ? "rotate(180deg)" : "none" }}><Icon n="down" s={15}/></div>
                <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>{meal.title}</div>
              </button>
              <button onClick={() => rmMeal(meal.id)} aria-label="Eliminar comida" style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, padding: "0 10px", minWidth: 40, height: 40, cursor: "pointer", color: t.danger, display: "flex", alignItems: "center" }}><Icon n="trash" s={13}/></button>
            </div>

            {isOpen && (
              <div style={{ padding: "0 14px 14px" }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 14 }}>
                  <div>
                    <div style={{ color: t.textSub, fontSize: 10, fontWeight: 700, marginBottom: 4 }}>TÍTULO</div>
                    <input aria-label="Título de la comida" value={meal.title ?? ""} onChange={e => updMeal(meal.id, "title", e.target.value)} style={{ ...si, width: "100%", boxSizing: "border-box" }}/>
                  </div>
                  <div>
                    <div style={{ color: t.textSub, fontSize: 10, fontWeight: 700, marginBottom: 4 }}>SUBTÍTULO</div>
                    <input aria-label="Subtítulo de la comida" value={meal.subtitle || ""} onChange={e => updMeal(meal.id, "subtitle", e.target.value)} style={{ ...si, width: "100%", boxSizing: "border-box" }}/>
                  </div>
                  <div>
                    <div style={{ color: t.textSub, fontSize: 10, fontWeight: 700, marginBottom: 4 }}>HORA</div>
                    <input aria-label="Hora de la comida" value={meal.time || ""} onChange={e => updMeal(meal.id, "time", e.target.value)} style={{ ...si, width: "100%", boxSizing: "border-box" }}/>
                  </div>
                </div>

                {/* Build full sections list — always include all 5 types */}
                {(() => {
                  const existing = meal.sections || [];
                  const allTypes = ["protein", "carbs", "fat", "veggies", "fruits"];
                  const fullSections = allTypes.map(typ => {
                    const found = existing.find(s => s.type === typ);
                    if (found) return found;
                    // Placeholder section that will be persisted on first save
                    return { id: `s-${typ}-${meal.id}-placeholder`, type: typ, title: secConfig[typ].label.replace(/^[^\s]+\s/, ""), items: [], _placeholder: true };
                  });
                  return fullSections;
                })().map(sec => {
                  const cfg = secConfig[sec.type] || secConfig.protein;
                  const foodOptions = allFoods.filter(f => f.cat === cfg.cat);
                  return (
                    <div key={sec.id} style={{ background: "rgba(255,255,255,0.02)", border: `1px solid ${cfg.border}`, borderRadius: 10, padding: 10, marginBottom: 8 }}>
                      <div style={{ fontSize: 12, fontWeight: 800, color: cfg.color, marginBottom: 8 }}>{cfg.label}</div>
                      {asArray(sec?.items).filter(Boolean).map((item, idx) => (
                        <div key={item.id} style={{ background: t.bg, border: `1px solid ${t.border}`, borderRadius: 10, padding: "10px 12px", marginBottom: 8 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                            <div style={{ background: cfg.color, color: "white", borderRadius: 8, width: 26, height: 26, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 900 }}>{letters[idx] || "?"}</div>
                            <span style={{ fontSize: 16 }}>{item.emoji || "🍽️"}</span>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 13, color: t.text, fontWeight: 700 }}>Opción {letters[idx]}: {item.name}</div>
                              {item.macros && <div style={{ fontSize: 10, color: t.textDim, marginTop: 2 }}>{item.macros.kcal} kcal · {item.macros.prot}P · {item.macros.carb}C · {item.macros.fat}G</div>}
                            </div>
                            <button onClick={() => rmItem(meal.id, sec.id, item.id)} aria-label="Eliminar opción" style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, width: 40, height: 40, cursor: "pointer", color: t.danger, display: "flex", alignItems: "center", justifyContent: "center" }}><Icon n="x" s={13}/></button>
                          </div>
                          <div style={{ background: t.bgElevated, borderRadius: 8, padding: "8px 16px", textAlign: "center", marginBottom: 8 }}>
                            <div style={{ fontSize: 20, fontWeight: 900, color: cfg.color }}>{item.grams || 100}<span style={{ fontSize: 12, color: t.textSub, marginLeft: 3 }}>g</span></div>
                          </div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr 1fr 1fr", gap: 4 }}>
                            {[-100, -10, -5, 5, 10, 100].map(step => (
                              <button key={step} onClick={() => updItemGrams(meal.id, sec.id, item.id, Math.max(0, (item.grams || 100) + step))}
                                style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 8, padding: "8px 2px", cursor: "pointer", color: step > 0 ? cfg.color : t.textSub, fontSize: 12, fontWeight: 800, fontFamily: "inherit" }}>
                                {step > 0 ? `+${step}` : step}
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                      <FoodSelector foods={foodOptions} onAdd={(food, grams) => addFoodItem(meal.id, sec.id, food, grams)} accentColor={cfg.color} nextLetter={letters[sec.items?.length || 0] || "?"}/>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      <div style={{ display: "flex", gap: 10, marginTop: 6, marginBottom: 16 }}>
        <Btn onClick={addMeal} variant="ghost" size="sm"><Icon n="plus" s={14}/> Comida</Btn>
        <Btn onClick={save} disabled={saving} size="sm">
          {saving ? "Guardando..." : saved ? <><Icon n="check" s={14}/> Guardado</> : <><Icon n="edit" s={14}/> Guardar plantilla</>}
        </Btn>
      </div>

      <button onClick={resetToDefault}
        style={{ background: "none", border: `1px solid ${t.border}`, borderRadius: 10, padding: "10px 16px", cursor: "pointer", color: t.textSub, fontSize: 12, fontFamily: "inherit", width: "100%" }}>
        🔄 Restaurar plantilla original
      </button>
    </div>
  );
};

// Helper for BaseDietEditor (similar to mkItem in AEditDiet)
const mkItem2 = (foodName, grams, foods) => {
  const food = foods.find(f => f.name === foodName);
  if (!food) return null;
  const g = +grams;
  return {
    id: newId("i-"),
    name: food.name, emoji: food.emoji, amount: `${g}g`, grams: g, foodName: food.name,
    macros: {
      kcal: Math.round((food.kcal * g) / 100),
      prot: ((food.prot * g) / 100).toFixed(1),
      carb: ((food.carb * g) / 100).toFixed(1),
      fat:  ((food.fat  * g) / 100).toFixed(1),
    },
  };
};

// ─── AdminErrors — view app errors captured automatically ───────────────────
const AdminErrors = ({ onBack }) => {
  const [errors, setErrors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [loadError, setLoadError] = useState(false);

  const load = async () => {
    setLoading(true);
    const filter = showAll ? "" : "&resolved=eq.false";
    const rows = await sb.select("error_logs", `?order=created_at.desc&limit=200${filter}`);
    if (!Array.isArray(rows)) { setLoadError(true); setLoading(false); return; }
    setLoadError(false);
    setErrors(rows);
    setLoading(false);
  };

  useEffect(() => { load(); }, [showAll]);

  const markResolved = async (id) => {
    try {
      const r = await fetchWithTimeout(`${SB_URL}/rest/v1/error_logs?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { ...SB_H, "Prefer": "return=minimal" },
        body: JSON.stringify({ resolved: true }),
      });
      if (!r.ok) { sb._fail("error_logs", r.status, await r.text()); return alert(sbErr("No se pudo marcar como resuelto")); }
      setErrors(p => p.map(e => e.id === id ? { ...e, resolved: true } : e));
      if (!showAll) setErrors(p => p.filter(e => e.id !== id));
    } catch { alert("No se pudo marcar como resuelto"); }
  };

  const deleteError = async (id) => {
    if (!confirm("¿Eliminar este error del log?")) return;
    const ok = await sb.remove("error_logs", "id", id);
    if (!ok) return alert(sbErr("No se pudo eliminar el error"));
    setErrors(p => p.filter(e => e.id !== id));
  };

  const clearAllResolved = async () => {
    if (!confirm("¿Eliminar TODOS los errores resueltos? Esto no se puede deshacer.")) return;
    try {
      const r = await fetchWithTimeout(`${SB_URL}/rest/v1/error_logs?resolved=eq.true`, {
        method: "DELETE",
        headers: SB_H,
      });
      if (!r.ok) { sb._fail("error_logs", r.status, await r.text()); return alert(sbErr("No se pudieron eliminar los errores")); }
      await load();
    } catch { alert("No se pudieron eliminar los errores"); }
  };

  const fmtDate = d => {
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return "—";
    const now = new Date();
    const diff = (now - dt) / 1000;
    if (diff < 60) return diff < 0 ? dt.toLocaleString("es-ES", { day:"numeric", month:"short", hour:"2-digit", minute:"2-digit" }) : "hace segundos";
    if (diff < 3600) return `hace ${Math.floor(diff/60)}m`;
    if (diff < 86400) return `hace ${Math.floor(diff/3600)}h`;
    return dt.toLocaleString("es-ES", { day:"numeric", month:"short", hour:"2-digit", minute:"2-digit" });
  };

  const unresolvedCount = errors.filter(e => !e.resolved).length;

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>

      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
        <div style={{ fontSize: 20, fontWeight: 900, color: t.text }}>🐛 Errores de la app</div>
      </div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 16 }}>
        {loadError ? "No se pudo comprobar si hay errores" : unresolvedCount > 0 ? `${unresolvedCount} error${unresolvedCount !== 1 ? "es" : ""} sin resolver` : "Todo en orden ✓"}
      </div>

      {/* Filter tabs */}
      <div style={{ display: "flex", gap: 6, marginBottom: 16 }}>
        <button onClick={() => setShowAll(false)}
          style={{ flex: 1, background: !showAll ? t.accentAlpha : t.bgCard, border: `1.5px solid ${!showAll ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 10, padding: "9px", cursor: "pointer", color: !showAll ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
          Pendientes ({unresolvedCount})
        </button>
        <button onClick={() => setShowAll(true)}
          style={{ flex: 1, background: showAll ? t.accentAlpha : t.bgCard, border: `1.5px solid ${showAll ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 10, padding: "9px", cursor: "pointer", color: showAll ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
          Todos ({errors.length})
        </button>
      </div>

      {loading && <div style={{ textAlign: "center", color: t.textSub, padding: 40, animation: "pulse 1.5s infinite" }}>Cargando...</div>}

      {!loading && loadError && <LoadErrorBox text="No se pudieron cargar los errores. No significa que esté todo en orden." onRetry={load}/>}
      {!loading && !loadError && errors.length === 0 && (
        <Empty icon="check" text={showAll ? "No hay errores registrados" : "Todo resuelto 🎉"}/>
      )}

      {!loading && errors.map(e => {
        const isExpanded = expandedId === e.id;
        return (
          <Card key={e.id} style={{ marginBottom: 10, opacity: e.resolved ? 0.55 : 1 }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 8 }}>
              <div style={{ width: 36, height: 36, borderRadius: 10, background: e.resolved ? t.bgElevated : "rgba(224,90,90,0.15)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16, flexShrink: 0 }}>
                {e.resolved ? "✓" : "🐛"}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 3 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: t.accent, background: t.accentAlpha, padding: "2px 7px", borderRadius: 6 }}>{e.error_type}</span>
                  {e.user_role && <span style={{ fontSize: 10, color: t.textDim, fontWeight: 600 }}>{e.user_role}</span>}
                  {e.client_name && <span style={{ fontSize: 11, color: t.text, fontWeight: 600 }}>· {e.client_name}</span>}
                </div>
                <div style={{ fontSize: 13, color: t.text, fontWeight: 500, lineHeight: 1.4, wordBreak: "break-word" }}>{e.error_message}</div>
                <div style={{ fontSize: 11, color: t.textDim, marginTop: 4 }}>{fmtDate(e.created_at)}</div>
              </div>
            </div>

            {/* Actions */}
            <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
              <button onClick={() => setExpandedId(isExpanded ? null : e.id)}
                style={{ flex: 1, background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, padding: "7px", cursor: "pointer", color: t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                {isExpanded ? "Ocultar detalles" : "Ver detalles"}
              </button>
              {!e.resolved && (
                <button onClick={() => markResolved(e.id)}
                  style={{ background: "rgba(138,201,66,0.15)", border: `1px solid rgba(138,201,66,0.3)`, borderRadius: 8, padding: "7px 12px", cursor: "pointer", color: "#8ac942", fontSize: 11, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap" }}>
                  ✓ Resolver
                </button>
              )}
              <button onClick={() => deleteError(e.id)}
                style={{ background: t.dangerAlpha, border: `1px solid rgba(224,90,90,0.2)`, borderRadius: 8, padding: "7px 10px", cursor: "pointer", color: t.danger, fontSize: 11, fontFamily: "inherit" }}>
                <Icon n="trash" s={12}/>
              </button>
            </div>

            {/* Details expanded */}
            {isExpanded && (
              <div style={{ marginTop: 10, padding: "10px 12px", background: t.bgElevated, borderRadius: 8, fontSize: 11, color: t.textSub, fontFamily: "monospace", lineHeight: 1.5 }}>
                {e.context && <div style={{ marginBottom: 6 }}><span style={{ color: t.accent, fontWeight: 700 }}>Contexto:</span> {e.context}</div>}
                {e.url && <div style={{ marginBottom: 6, wordBreak: "break-all" }}><span style={{ color: t.accent, fontWeight: 700 }}>URL:</span> {e.url}</div>}
                {e.user_agent && <div style={{ marginBottom: 6, wordBreak: "break-all" }}><span style={{ color: t.accent, fontWeight: 700 }}>Dispositivo:</span> {e.user_agent}</div>}
                {e.error_stack && <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}><span style={{ color: t.accent, fontWeight: 700 }}>Stack:</span>{"\n"}{e.error_stack}</div>}
              </div>
            )}
          </Card>
        );
      })}

      {showAll && errors.some(e => e.resolved) && (
        <button onClick={clearAllResolved}
          style={{ width: "100%", background: "none", border: `1px dashed ${t.border}`, borderRadius: 10, padding: "11px", cursor: "pointer", color: t.textDim, fontSize: 11, fontFamily: "inherit", marginTop: 10 }}>
          🗑️ Eliminar todos los errores resueltos
        </button>
      )}
    </div>
  );
};

// ─── AdminPaymentSummary — resumen de pagos del periodo ─────────────────────
const AdminPaymentSummary = ({ onBack, db }) => {
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth()); // 0-11
  const [annualMode, setAnnualMode] = useState(false);
  const [tab, setTab] = useState("summary"); // "summary" | "chart"
  const [payments, setPayments] = useState([]);
  const [chartData, setChartData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const monthNames = ["Enero","Febrero","Marzo","Abril","Mayo","Junio","Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre"];
  const monthAbbr = ["Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic"];

  const load = async () => {
    setLoading(true);
    try {
      let from, to;
      if (annualMode) {
        from = `${year}-01-01`;
        to   = `${year}-12-31`;
      } else {
        const lastDay = new Date(year, month + 1, 0).getDate();
        from = `${year}-${String(month+1).padStart(2,'0')}-01`;
        to   = `${year}-${String(month+1).padStart(2,'0')}-${String(lastDay).padStart(2,'0')}`;
      }
      const rows = await sb.selectAll("payment_history",
        `?payment_date=gte.${from}&payment_date=lte.${to}&order=payment_date.desc,id`);
      if (!rows) { setLoadError(true); setPayments([]); setChartData([]); setLoading(false); return; }
      setLoadError(false);
      setPayments(rows);

      // Build chart data
      if (annualMode) {
        // 12 months
        const totals = Array(12).fill(0);
        (rows || []).forEach(p => {
          if (!isValidDateStr(p.payment_date)) return;
          const m = new Date(p.payment_date + "T00:00:00").getMonth();
          totals[m] += parseNum(p.amount) || 0;
        });
        setChartData(totals.map((v, i) => ({ label: monthAbbr[i], value: v })));
      } else {
        // Days of the month
        const lastDay = new Date(year, month + 1, 0).getDate();
        const totals = Array(lastDay).fill(0);
        (rows || []).forEach(p => {
          if (!isValidDateStr(p.payment_date)) return;
          const d = new Date(p.payment_date + "T00:00:00").getDate();
          if (totals[d - 1] !== undefined) totals[d - 1] += parseNum(p.amount) || 0;
        });
        setChartData(totals.map((v, i) => ({ label: String(i + 1), value: v })));
      }
    } catch {}
    setLoading(false);
  };

  useEffect(() => { load(); }, [year, month, annualMode]);

  const clientMap = {};
  (db.clients || []).forEach(c => { clientMap[c.id] = c.name; });

  // Un solo total de ingresos del periodo (sin reparto)
  let totalIncome = 0;
  let firstSales = 0, renewals = 0;
  payments.forEach(p => {
    totalIncome += parseNum(p.amount) || 0;
    if (p.is_first_payment) firstSales++; else renewals++;
  });

  const round = n => Math.round(n * 100) / 100;
  const fmtDate = fmtDateShort;

  const navigate = dir => {
    if (annualMode) {
      setYear(y => y + dir);
    } else {
      let m = month + dir;
      let y = year;
      if (m < 0) { m = 11; y -= 1; }
      if (m > 11) { m = 0; y += 1; }
      setMonth(m); setYear(y);
    }
  };

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>

      <div style={{ fontSize: 22, fontWeight: 900, color: t.text, marginBottom: 14 }}>📊 Resumen de pagos</div>

      {/* Toggle annual / monthly */}
      <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
        <button onClick={() => setAnnualMode(false)}
          style={{ flex: 1, background: !annualMode ? t.accentAlpha : t.bgCard, border: `1.5px solid ${!annualMode ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 10, padding: "10px", cursor: "pointer", color: !annualMode ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
          Mensual
        </button>
        <button onClick={() => setAnnualMode(true)}
          style={{ flex: 1, background: annualMode ? t.accentAlpha : t.bgCard, border: `1.5px solid ${annualMode ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 10, padding: "10px", cursor: "pointer", color: annualMode ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
          Anual
        </button>
      </div>

      {/* Period navigation */}
      <Card accent style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <button onClick={() => navigate(-1)}
            style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, width: 40, height: 40, cursor: "pointer", color: t.text, fontSize: 18, fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center" }}>‹</button>
          <div style={{ textAlign: "center", flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 900, color: t.text }}>
              {annualMode ? year : `${monthNames[month]} ${year}`}
            </div>
            <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>{payments.length} pago{payments.length === 1 ? "" : "s"}</div>
          </div>
          <button onClick={() => navigate(1)}
            style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, width: 40, height: 40, cursor: "pointer", color: t.text, fontSize: 18, fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center" }}>›</button>
        </div>
      </Card>

      {/* TABS: Resumen / Gráfica */}
      <div style={{ display: "flex", gap: 4, marginBottom: 14, background: t.bgCard, borderRadius: 10, padding: 4 }}>
        {[
          { k: "summary", label: "📋 Resumen" },
          { k: "chart",   label: "📈 Gráfica" },
        ].map(opt => (
          <button key={opt.k} onClick={() => setTab(opt.k)}
            style={{ flex: 1, background: tab === opt.k ? t.accentAlpha : "transparent", border: "none", borderRadius: 8, padding: "9px 4px", cursor: "pointer", color: tab === opt.k ? t.accent : t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
            {opt.label}
          </button>
        ))}
      </div>

      {loading && <div style={{ textAlign: "center", color: t.textSub, padding: 30 }}>Cargando...</div>}

      {!loading && loadError && (
        <div style={{ textAlign: "center", color: t.danger, padding: 30, fontSize: 14, fontWeight: 700 }}>
          No se pudieron cargar los pagos. <button onClick={load} style={{ background: "none", border: "none", color: t.accent, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", fontSize: 14, minHeight: 40 }}>Reintentar</button>
        </div>
      )}
      {!loading && !loadError && payments.length === 0 && (
        <Empty icon="check" text="No hay pagos en este periodo"/>
      )}

      {!loading && payments.length > 0 && tab === "summary" && (
        <>
          {/* Total */}
          <Card style={{ marginBottom: 14, background: "linear-gradient(135deg, rgba(229,140,196,0.12), rgba(229,140,196,0.04))", border: "1.5px solid rgba(229,140,196,0.25)" }}>
            <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>💰 INGRESOS TOTALES</div>
            <div style={{ fontSize: 36, fontWeight: 900, color: t.text, letterSpacing: "-0.02em" }}>{fmtEUR(round(totalIncome))}</div>
            <div style={{ fontSize: 12, color: t.textSub, marginTop: 6 }}>
              {firstSales} alta{firstSales !== 1 ? "s" : ""} · {renewals} renovación{renewals !== 1 ? "es" : ""}
            </div>
          </Card>

          {/* Detail of payments */}
          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>📋 DETALLE</div>
          {payments.map(p => (
            <Card key={p.id} style={{ marginBottom: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>
                    {clientMap[p.client_id] || "Clienta eliminada"}
                    {p.is_first_payment && <span style={{ marginLeft: 6, fontSize: 9, color: t.accent, background: t.accentAlpha, padding: "1px 5px", borderRadius: 4, fontWeight: 700 }}>1ª</span>}
                  </div>
                  <div style={{ fontSize: 10, color: t.textSub, marginTop: 2 }}>
                    {fmtDate(p.payment_date)} · {PLAN_LABELS[p.plan_type] || p.plan_type}
                    {p.paid_to && ` · 💼 ${p.paid_to}`}
                    {p.payment_method && ` · 💳 ${p.payment_method}`}
                  </div>
                </div>
                <div style={{ fontSize: 14, fontWeight: 900, color: t.accent, marginLeft: 8 }}>{fmtEUR(round(parseNum(p.amount) || 0))}</div>
              </div>
            </Card>
          ))}
        </>
      )}

      {/* TAB: GRÁFICA */}
      {!loading && payments.length > 0 && tab === "chart" && (
        <Card style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 14 }}>
            📈 INGRESOS POR {annualMode ? "MES" : "DÍA"}
          </div>
          {(() => {
            const maxVal = Math.max(...chartData.map(d => d.value), 1);
            const totalChart = chartData.reduce((a, b) => a + b.value, 0);
            const chartW = 320;
            const chartH = 180;
            const padL = 32;
            const padB = 28;
            const innerW = chartW - padL - 8;
            const innerH = chartH - padB - 12;
            const barCount = chartData.length;
            const barW = (innerW / barCount) - 2;
            return (
              <>
                <div style={{ overflowX: "auto", marginBottom: 12 }}>
                  <svg width={chartW} height={chartH} style={{ display: "block" }}>
                    {[0, 0.5, 1].map((p, i) => {
                      const y = 12 + innerH * (1 - p);
                      const val = Math.round(maxVal * p);
                      return (
                        <g key={i}>
                          <line x1={padL} y1={y} x2={chartW - 8} y2={y} stroke={t.border} strokeWidth="0.5"/>
                          <text x={padL - 4} y={y + 3} fill={t.textDim} fontSize="9" textAnchor="end" fontFamily="inherit">{val}</text>
                        </g>
                      );
                    })}
                    {chartData.map((d, i) => {
                      const x = padL + (i * (innerW / barCount));
                      const h = maxVal > 0 ? (d.value / maxVal) * innerH : 0;
                      const y = 12 + innerH - h;
                      const isHigh = d.value > 0;
                      return (
                        <g key={i}>
                          {isHigh && (
                            <rect x={x + 1} y={y} width={Math.max(barW, 2)} height={h}
                              fill="#e58cc4" rx="2"/>
                          )}
                          {(barCount <= 12 || i % Math.ceil(barCount / 12) === 0) && (
                            <text x={x + barW/2 + 1} y={chartH - 8} fill={t.textDim} fontSize="9" textAnchor="middle" fontFamily="inherit">
                              {d.label}
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </svg>
                </div>
                <div style={{ background: t.bgElevated, borderRadius: 8, padding: "10px 12px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 12, color: t.textSub, fontWeight: 600 }}>Total {annualMode ? "del año" : "del mes"}</span>
                  <strong style={{ fontSize: 18, color: t.accent }}>{fmtEUR(Math.round(totalChart * 100) / 100)}</strong>
                </div>
                {(() => {
                  const sortedTop = [...chartData].map((d, i) => ({ ...d, idx: i })).sort((a, b) => b.value - a.value).slice(0, 3).filter(d => d.value > 0);
                  if (sortedTop.length === 0) return null;
                  return (
                    <div style={{ marginTop: 14 }}>
                      <div style={{ fontSize: 10, color: t.textDim, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>🏆 MEJORES {annualMode ? "MESES" : "DÍAS"}</div>
                      {sortedTop.map((d, i) => (
                        <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", fontSize: 12, borderBottom: i < sortedTop.length - 1 ? `1px solid ${t.border}` : "none" }}>
                          <span style={{ color: t.textSub }}>
                            {i === 0 ? "🥇" : i === 1 ? "🥈" : "🥉"} {annualMode ? monthNames[d.idx] : `Día ${d.label}`}
                          </span>
                          <strong style={{ color: t.text }}>{fmtEUR(Math.round(d.value * 100) / 100)}</strong>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </>
            );
          })()}
        </Card>
      )}

    </div>
  );
};

// ─── AdminPayments — list of clients and their subscription status ───────────
const AdminPayments = ({ onBack, db, onSelClient, onSummary }) => {
  const { currentUser, setSubscriptions: setCtxSubs } = useApp();
  const [subs, setSubs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState(null); // { client, sub }
  const [loadError, setLoadError] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const rows = await sb.selectAll("client_subscriptions", "?order=next_renewal_date,client_id");
      if (!rows) { setLoadError(true); setLoading(false); return; }
      setLoadError(false);
      setSubs(rows);
      if (setCtxSubs) setCtxSubs(rows);
    } catch {}
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  // Build a list combining clients + their subscription
  const items = (db.clients || []).map(c => {
    const sub = subs.find(s => s.client_id === c.id);
    const status = getSubStatus(sub);
    return { client: c, sub, status };
  });

  const filtered = items.filter(it => {
    if (filter === "all") return true;
    if (filter === "overdue") return it.status.status === "overdue";
    if (filter === "warning") return it.status.status === "warning";
    if (filter === "active")  return it.status.status === "active";
    if (filter === "none")    return it.status.status === "none";
    return true;
  });

  const counts = {
    overdue: items.filter(it => it.status.status === "overdue").length,
    warning: items.filter(it => it.status.status === "warning").length,
    active:  items.filter(it => it.status.status === "active").length,
    none:    items.filter(it => it.status.status === "none").length,
  };

  const fmtDate = fmtDateShort;

  if (editing) {
    return (
      <PaymentEditor
        client={editing.client}
        existingSub={editing.sub}
        onClose={() => { setEditing(null); load(); }}
        currentUser={currentUser}
      />
    );
  }

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
        <div style={{ fontSize: 22, fontWeight: 900, color: t.text }}>💰 Pagos</div>
        <button onClick={onSummary}
          style={{ background: t.accentAlpha, border: `1.5px solid rgba(229,140,196,0.3)`, borderRadius: 10, padding: "7px 12px", cursor: "pointer", color: t.accent, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
          📊 Resumen
        </button>
      </div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 18 }}>Gestión de suscripciones y renovaciones.</div>

      {/* Summary stats — quick view */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 6, marginBottom: 16 }}>
        <button onClick={() => setFilter("overdue")}
          style={{ background: filter === "overdue" ? "rgba(224,90,90,0.15)" : t.bgCard, border: `1.5px solid ${filter === "overdue" ? "rgba(224,90,90,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: "#e05a5a" }}>{counts.overdue}</div>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginTop: 2 }}>Vencidos</div>
        </button>
        <button onClick={() => setFilter("warning")}
          style={{ background: filter === "warning" ? "rgba(240,160,48,0.15)" : t.bgCard, border: `1.5px solid ${filter === "warning" ? "rgba(240,160,48,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: "#f0a030" }}>{counts.warning}</div>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginTop: 2 }}>Por vencer</div>
        </button>
        <button onClick={() => setFilter("active")}
          style={{ background: filter === "active" ? "rgba(138,201,66,0.15)" : t.bgCard, border: `1.5px solid ${filter === "active" ? "rgba(138,201,66,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: "#8ac942" }}>{counts.active}</div>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginTop: 2 }}>Al día</div>
        </button>
        <button onClick={() => setFilter("none")}
          style={{ background: filter === "none" ? t.accentAlpha : t.bgCard, border: `1.5px solid ${filter === "none" ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: t.textSub }}>{counts.none}</div>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginTop: 2 }}>Sin plan</div>
        </button>
      </div>

      {/* Show all button when filtered */}
      {filter !== "all" && (
        <button onClick={() => setFilter("all")}
          style={{ width: "100%", background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, padding: "8px", cursor: "pointer", color: t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit", marginBottom: 12 }}>
          Ver todas ({items.length})
        </button>
      )}

      {loading && <div style={{ textAlign: "center", color: t.textSub, padding: 30 }}>Cargando...</div>}
      {!loading && loadError && (
        <div style={{ textAlign: "center", color: t.danger, padding: 24, fontSize: 14, fontWeight: 700 }}>
          No se pudieron cargar las cuotas (no significa que no haya planes). <button onClick={load} style={{ background: "none", border: "none", color: t.accent, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", fontSize: 14, minHeight: 40 }}>Reintentar</button>
        </div>
      )}

      {/* List */}
      {!loading && filtered.map(({ client, sub, status }) => (
        <Card key={client.id} style={{ marginBottom: 10, borderLeft: status.status === "none" ? `1px solid ${t.border}` : `3px solid ${status.color}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ width: 40, height: 40, borderRadius: 10, background: t.bgElevated, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 800, color: t.text, flexShrink: 0 }}>
              {client.avatar || (client.name || "??").slice(0, 2).toUpperCase()}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 800, color: t.text, marginBottom: 2 }}>{client.name}</div>
              {sub ? (
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: t.accent, background: t.accentAlpha, padding: "2px 7px", borderRadius: 5 }}>
                    {PLAN_LABELS[sub.plan_type] || sub.plan_type || "Plan"}
                  </span>
                  {sub.price != null && sub.price !== "" && <span style={{ fontSize: 11, color: t.textSub }}>{fmtEUR(sub.price)}</span>}
                  <span style={{ fontSize: 11, fontWeight: 700, color: status.color }}>{status.label}</span>
                </div>
              ) : (
                <div style={{ fontSize: 11, color: t.textSub, fontStyle: "italic" }}>Sin plan asignado</div>
              )}
              {sub && (
                <div style={{ fontSize: 10, color: t.textDim, marginTop: 3 }}>
                  Próxima renovación: {fmtDate(sub.next_renewal_date)}
                </div>
              )}
            </div>
            <button onClick={() => setEditing({ client, sub })}
              style={{ background: t.accent, color: "white", border: "none", borderRadius: 8, padding: "8px 12px", cursor: "pointer", fontSize: 11, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap" }}>
              {sub ? "Gestionar" : "Asignar"}
            </button>
          </div>
        </Card>
      ))}

      {!loading && filtered.length === 0 && (
        <Empty icon="check" text={filter === "all" ? "No hay clientas" : "Ninguna clienta en este filtro"}/>
      )}
    </div>
  );
};

// ─── AdminPaymentSettings — manage recipients and methods ────────────────────
const AdminPaymentSettings = ({ onBack }) => {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(null); // "recipient" | "method" | null
  const [newLabel, setNewLabel] = useState("");
  const [loadError, setLoadError] = useState(false);

  const load = async () => {
    setLoading(true);
    const rows = await sb.selectAll("payment_settings", "?order=type,display_order,id");
    if (!Array.isArray(rows)) { setLoadError(true); setLoading(false); return; }
    setLoadError(false);
    setItems(rows);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const addItem = async () => {
    if (!newLabel.trim()) return;
    if (loadError) return alert("Primero reintenta cargar la configuración, para no crear duplicados.");
    const label = newLabel.trim().toUpperCase();
    if (items.some(i => i.type === showAdd && normName(i.label) === normName(label))) return alert("Esa opción ya existe");
    const sameType = items.filter(i => i.type === showAdd);
    const id = newId(showAdd === "recipient" ? "rec-" : "met-");
    const res = await sb.insert("payment_settings", {
      id, type: showAdd, label,
      display_order: sameType.length + 1, active: true,
    });
    if (!res) return alert(sbErr("No se pudo añadir"));
    setNewLabel("");
    setShowAdd(null);
    await load();
  };

  const toggleActive = async (item) => {
    const res = await sb.patch("payment_settings", `id=eq.${encodeURIComponent(item.id)}`, { active: !item.active });
    if (!res) return alert(sbErr("No se pudo guardar el cambio"));
    await load();
  };

  const renameItem = async (item) => {
    const newName = prompt("Nuevo nombre:", item.label);
    if (!newName || !newName.trim() || newName.trim().toUpperCase() === item.label) return;
    if (items.some(i => i.id !== item.id && i.type === item.type && normName(i.label) === normName(newName)))
      return alert("Esa opción ya existe con ese nombre");
    const res = await sb.patch("payment_settings", `id=eq.${encodeURIComponent(item.id)}`, { label: newName.trim().toUpperCase() });
    if (!res) return alert(sbErr("No se pudo renombrar"));
    await load();
  };

  const deleteItem = async (item) => {
    if (!confirm(`¿Eliminar "${item.label}"? Los pagos antiguos que lo usen mantendrán el nombre, pero ya no aparecerá como opción.`)) return;
    const ok = await sb.remove("payment_settings", "id", item.id);
    if (!ok) return alert(sbErr("No se pudo eliminar"));
    await load();
  };

  const recipients = items.filter(i => i.type === "recipient");
  const methods    = items.filter(i => i.type === "method");

  const renderList = (list, type) => (
    <>
      {list.length === 0 && (
        <div style={{ background: t.bgElevated, borderRadius: 10, padding: "14px", textAlign: "center", fontSize: 12, color: t.textSub, marginBottom: 8 }}>
          No hay opciones configuradas todavía.
        </div>
      )}
      {list.map(item => (
        <Card key={item.id} style={{ marginBottom: 6, opacity: item.active ? 1 : 0.5 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ flex: 1, fontSize: 14, fontWeight: 700, color: t.text }}>
              {item.label}
              {!item.active && <span style={{ marginLeft: 8, fontSize: 10, color: t.textDim, fontWeight: 600 }}>(desactivado)</span>}
            </div>
            <button onClick={() => toggleActive(item)}
              style={{ background: item.active ? t.bgElevated : t.accentAlpha, border: `1px solid ${t.border}`, borderRadius: 8, padding: "6px 10px", cursor: "pointer", color: item.active ? t.textSub : t.accent, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
              {item.active ? "Desactivar" : "Activar"}
            </button>
            <button onClick={() => renameItem(item)} aria-label={`Renombrar ${item.label}`}
              style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, width: 40, height: 40, cursor: "pointer", color: t.textSub, display: "flex", alignItems: "center", justifyContent: "center" }}>
              ✏️
            </button>
            <button onClick={() => deleteItem(item)} aria-label={`Eliminar ${item.label}`}
              style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, width: 40, height: 40, cursor: "pointer", color: t.danger, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <Icon n="trash" s={12}/>
            </button>
          </div>
        </Card>
      ))}
      {showAdd === type ? (
        <Card accent style={{ marginBottom: 6 }}>
          <div style={{ display: "flex", gap: 6 }}>
            <input value={newLabel} onChange={e => setNewLabel(e.target.value)} aria-label="Nombre de la nueva opción" placeholder={type === "recipient" ? "Nombre (ej: ESPAIUP)" : "Método (ej: BIZUM)"}
              autoFocus
              onKeyDown={e => e.key === "Enter" && addItem()}
              style={{ flex: 1, background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 10, padding: "10px 12px", color: t.text, fontSize: 13, fontFamily: "inherit", outline: "none", textTransform: "uppercase" }}/>
            <button onClick={addItem}
              style={{ background: t.accent, color: "white", border: "none", borderRadius: 10, padding: "0 14px", cursor: "pointer", fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
              Añadir
            </button>
            <button onClick={() => { setShowAdd(null); setNewLabel(""); }}
              style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 10, padding: "0 12px", cursor: "pointer", color: t.textSub, fontSize: 12, fontFamily: "inherit" }}>
              ✕
            </button>
          </div>
        </Card>
      ) : (
        <button onClick={() => setShowAdd(type)}
          style={{ width: "100%", background: "none", border: `1px dashed ${t.border}`, borderRadius: 10, padding: "10px", cursor: "pointer", color: t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
          + Añadir {type === "recipient" ? "destinatario" : "método"}
        </button>
      )}
    </>
  );

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>

      <div style={{ fontSize: 22, fontWeight: 900, color: t.text, marginBottom: 4 }}>⚙️ Configuración de pagos</div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 22 }}>Personaliza los destinatarios y métodos de pago disponibles al registrar un cobro.</div>

      {loading && <div style={{ textAlign: "center", color: t.textSub, padding: 30 }}>Cargando...</div>}
      {!loading && loadError && <LoadErrorBox text="No se pudo cargar la configuración de pagos. Añadir opciones ahora podría crear duplicados." onRetry={load}/>}

      {!loading && !loadError && (
        <>
          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>💼 PAGADO A</div>
          <div style={{ marginBottom: 22 }}>
            {renderList(recipients, "recipient")}
          </div>

          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>💳 FORMAS DE PAGO</div>
          <div>
            {renderList(methods, "method")}
          </div>
        </>
      )}
    </div>
  );
};

// ─── PaymentEditor — assign / manage a client subscription ───────────────────
const PaymentEditor = ({ client, existingSub, onClose, currentUser, onClientUpdated }) => {
  const { setDb, setSubscriptions } = useApp();
  const today = localToday();
  // Local state for editable assignments — persisted on change
  const [assign, setAssign] = useState({
    service_type: client.service_type || "full",
  });
  const [savingAssign, setSavingAssign] = useState(false);
  const [form, setForm] = useState(existingSub ? {
    plan_type: existingSub.plan_type || "mensual",
    // 0 es una cuota válida (clienta gratis): no usar ||, que lo convertiría en el precio por defecto
    price: existingSub.price != null && existingSub.price !== "" ? existingSub.price : (PLAN_PRICES[existingSub.plan_type] ?? 50),
    start_date: existingSub.start_date || today,
    last_payment_date: existingSub.last_payment_date || today,
    amount: existingSub.price != null && existingSub.price !== "" ? existingSub.price : (PLAN_PRICES[existingSub.plan_type] ?? 50),
    next_renewal_date: existingSub.next_renewal_date || "",
    paid_to: "",
    payment_method: "",
  } : {
    plan_type: "mensual",
    price: PLAN_PRICES.mensual,
    start_date: today,
    last_payment_date: today,
    amount: PLAN_PRICES.mensual,
    next_renewal_date: "",
    paid_to: "",
    payment_method: "",
  });
  const [history, setHistory] = useState([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsError, setSettingsError] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [recipients, setRecipients] = useState([]);
  const [methods, setMethods] = useState([]);

  const loadHistoryAndSettings = useCallback(async () => {
    setHistoryError(false);
    setSettingsError(false);
    const rows = await sb.selectAll("payment_history", `?client_id=eq.${encodeURIComponent(client.id)}&order=payment_date.desc,id`);
    if (Array.isArray(rows)) { setHistory(rows); setHistoryLoaded(true); }
    else { setHistoryLoaded(false); setHistoryError(true); }
    const settings = await sb.select("payment_settings", "?active=eq.true&order=display_order");
    if (Array.isArray(settings)) {
      setRecipients(settings.filter(x => x.type === "recipient"));
      setMethods(settings.filter(x => x.type === "method"));
      setSettingsLoaded(true);
    } else { setSettingsLoaded(false); setSettingsError(true); }
  }, [client.id]);

  useEffect(() => { loadHistoryAndSettings(); }, [loadHistoryAndSettings]);

  const setField = (k, v) => setForm(p => {
    // Si el importe seguía a la cuota, que la siga también al ponerla a 0 (gratis);
    // si ya se editó a mano un importe distinto, no se pisa.
    if (k === "price" && String(p.amount) === String(p.price)) return { ...p, price: v, amount: v };
    return { ...p, [k]: v };
  });
  const onPlanChange = pt => setForm(p => ({ ...p, plan_type: pt })); // la cuota personalizada no se sobrescribe

  const next_renewal = form.next_renewal_date || calcNextRenewal(form.last_payment_date || form.start_date, form.plan_type);

  // Save / update subscription (no payment register)
  const validateForm = ({ needAmount = false } = {}) => {
    const price = parseNum(form.price);
    if (!isFinite(price) || price < 0) return "Pon una cuota válida (0 o más)";
    if (needAmount) {
      const amount = parseNum(form.amount);
      if (!isFinite(amount) || amount < 0) return "Pon un importe de pago válido (0 o más)";
      if (!isValidDateStr(form.last_payment_date)) return "Pon la fecha del pago";
      if (recipients.length > 0 && !form.paid_to) return "Elige a quién se ha pagado (destinatario)";
      if (methods.length > 0 && !form.payment_method) return "Elige la forma de pago";
    }
    if (form.start_date && !isValidDateStr(form.start_date)) return "La fecha de inicio no es válida";
    if (form.next_renewal_date && !isValidDateStr(form.next_renewal_date)) return "La fecha de renovación no es válida";
    if (!next_renewal) return "Falta una fecha válida para calcular la renovación";
    return null;
  };

  const saveSubscription = async () => {
    const vErr = validateForm();
    if (vErr) return alert(vErr);
    setSaving(true);
    try {
      const sub = {
        client_id: client.id,
        plan_type: form.plan_type,
        price: parseNum(form.price) || 0,
        start_date: form.start_date || null,
        next_renewal_date: next_renewal || null,
        last_payment_date: form.last_payment_date || null,
        active: true,
        updated_at: new Date().toISOString(),
      };
      const res = await sb.upsert("client_subscriptions", sub);
      if (!res) { alert(sbErr("No se pudo guardar la cuota")); setSaving(false); return; }
      setSubscriptions(p => [...p.filter(x => x.client_id !== client.id), sub]);
      onClose();
    } catch (e) {
      alert("Error al guardar: " + (e?.message || ""));
    }
    setSaving(false);
  };

  // Periodo que cubre un pago nuevo. Si la renovacion estaba vencida hace
  // meses, avanza periodo a periodo hasta que la renovacion quede en el
  // futuro (si no, pagaria y seguiria vencida).
  const computePeriod = (isFirst) => {
    let periodStart = isFirst
      ? (form.start_date || form.last_payment_date)
      : (existingSub?.next_renewal_date || form.start_date || form.last_payment_date);
    if (!isValidDateStr(periodStart)) periodStart = form.last_payment_date || today;
    let periodEnd = calcNextRenewal(periodStart, form.plan_type);
    const reference = isValidDateStr(form.last_payment_date) && form.last_payment_date > today
      ? form.last_payment_date : today;
    let guard = 0;
    while (periodEnd && periodEnd <= reference && guard < 240) {
      periodStart = periodEnd;
      periodEnd = calcNextRenewal(periodStart, form.plan_type);
      guard++;
    }
    return { periodStart, periodEnd };
  };

  // Register a new payment (creates payment_history + advances next_renewal).
  // Sin transaccion real: si el upsert de la suscripcion falla tras insertar
  // el pago, se borra el pago recien insertado (compensacion) para que
  // reintentar no duplique.
  const registerPayment = async () => {
    if (savingRef.current) return;
    if (!historyLoaded) return alert(historyError
      ? "No se pudo cargar el historial de pagos. Pulsa Reintentar en el historial antes de registrar, para no duplicar el primer pago."
      : "Aún no se ha cargado el historial de pagos. Espera o vuelve a entrar para no duplicar el primer pago.");
    if (!settingsLoaded) return alert(settingsError
      ? "No se pudieron cargar los destinatarios/métodos de pago. Pulsa Reintentar antes de registrar el pago."
      : "Aún se están cargando los destinatarios/métodos de pago. Espera un momento.");
    const vErr = validateForm({ needAmount: true });
    if (vErr) return alert(vErr);
    savingRef.current = true;
    setSaving(true);
    let insertedPayment = null;
    try {
      const isFirst = history.length === 0;
      const { periodStart, periodEnd } = computePeriod(isFirst);
      if (!periodEnd) { alert("Falta una fecha válida para calcular la renovación"); return; }

      const payAmount = parseNum(form.amount);

      // Insert payment history (las columnas split_* antiguas quedan sin usar)
      const payRes = await sb.insert("payment_history", {
        client_id: client.id,
        plan_type: form.plan_type,
        amount: payAmount,
        payment_date: form.last_payment_date,
        period_start: periodStart,
        period_end: periodEnd,
        is_first_payment: isFirst,
        paid_to: form.paid_to || null,
        payment_method: form.payment_method || null,
        created_by: currentUser?.id || null,
      });
      if (!payRes) { alert(sbErr("No se pudo registrar el pago")); return; }
      insertedPayment = payRes[0] || null;

      // Update subscription with new renewal
      const subRes = await sb.upsert("client_subscriptions", {
        client_id: client.id,
        plan_type: form.plan_type,
        price: parseNum(form.price) || 0,
        start_date: existingSub?.start_date || form.start_date,
        next_renewal_date: periodEnd,
        last_payment_date: form.last_payment_date,
        active: true,
        updated_at: new Date().toISOString(),
      });
      if (!subRes) {
        // Compensacion: borrar el pago recien insertado
        if (insertedPayment?.id && await sb.remove("payment_history", "id", insertedPayment.id)) {
          insertedPayment = null;
          alert("No se pudo actualizar la renovación, así que el pago NO se ha registrado (se ha deshecho). Puedes reintentarlo sin duplicar.");
        } else {
          // No se pudo deshacer: que conste en el historial local para que un
          // reintento no lo trate como primer pago ni lo duplique a ciegas.
          if (insertedPayment) setHistory(h => [insertedPayment, ...h]);
          alert(`⚠️ El pago de ${fmtEUR(payAmount)} del ${fmtDateShort(form.last_payment_date)} SÍ quedó registrado, pero no se pudo actualizar la renovación ni deshacer el pago. NO lo registres otra vez: revisa el historial y ajusta la renovación con "Solo guardar cuota y fechas".`);
        }
        return;
      }
      insertedPayment = null; // confirmado: ya no hay nada que compensar
      setSubscriptions(p => [...p.filter(x => x.client_id !== client.id), subRes[0] || { client_id: client.id, plan_type: form.plan_type, price: parseNum(form.price) || 0, next_renewal_date: periodEnd, last_payment_date: form.last_payment_date, start_date: existingSub?.start_date || form.start_date, active: true }]);
      onClose();
    } catch (e) {
      if (insertedPayment?.id) {
        const undone = await sb.remove("payment_history", "id", insertedPayment.id).catch(() => false);
        if (undone) {
          alert("Error al registrar el pago: se ha deshecho el pago insertado, puedes reintentarlo sin duplicar.");
        } else {
          setHistory(h => [insertedPayment, ...h]);
          alert("⚠️ Error al registrar el pago y no se pudo deshacer el pago insertado. Revisa el historial antes de reintentar para no duplicarlo.");
        }
      } else {
        alert("Error al registrar el pago. Inténtalo de nuevo.");
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const deletePayment = async (pay) => {
    if (savingRef.current) return;
    if (!confirm(`¿Borrar el pago del ${fmtDate(pay.payment_date)} de ${fmtEUR(pay.amount)}? Si era el primer pago, el siguiente pasará a ser la 1ª venta, y la renovación se recalculará si ese pago era el que la marcaba.`)) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const ok = await sb.remove("payment_history", "id", pay.id);
      if (!ok) { alert(sbErr("No se pudo borrar el pago")); return; }
      const remaining = history.filter(x => x.id !== pay.id);
      const byDate = [...remaining].sort((a, b) =>
        String(a.payment_date || "").localeCompare(String(b.payment_date || "")) ||
        String(a.created_at || "").localeCompare(String(b.created_at || "")));
      const problems = [];
      let nextHistory = remaining;

      // Promover el siguiente pago a 1ª venta si el borrado era el primero
      // (o si ninguno quedaba marcado como primero)
      const needsPromotion = byDate.length > 0 &&
        (pay.is_first_payment || !byDate.some(x => x.is_first_payment));
      if (needsPromotion && !byDate[0].is_first_payment) {
        const promoted = await sb.patch("payment_history", `id=eq.${encodeURIComponent(byDate[0].id)}`, { is_first_payment: true });
        if (promoted) {
          nextHistory = remaining.map(x => x.id === byDate[0].id ? { ...x, is_first_payment: true } : x);
        } else {
          problems.push(`no se pudo marcar el pago del ${fmtDate(byDate[0].payment_date)} como 1ª venta`);
        }
      }

      // Recalcular la renovacion solo si el pago borrado era el que la
      // marcaba (ultimo periodo / coincide con next_renewal_date)
      const maxPeriodEnd = remaining.reduce((m, x) =>
        isValidDateStr(x.period_end) && x.period_end > m ? x.period_end : m, "");
      const markedRenewal = existingSub && (
        pay.period_end === existingSub.next_renewal_date ||
        (isValidDateStr(pay.period_end) && pay.period_end >= (maxPeriodEnd || ""))
      );
      if (markedRenewal) {
        const newRenewal = maxPeriodEnd || existingSub.start_date || pay.period_start || null;
        const newLastPayment = byDate.length ? byDate[byDate.length - 1].payment_date : null;
        const subRes = await sb.patch("client_subscriptions", `client_id=eq.${encodeURIComponent(client.id)}`, {
          next_renewal_date: newRenewal,
          last_payment_date: newLastPayment,
          updated_at: new Date().toISOString(),
        });
        if (subRes) {
          setSubscriptions(p => p.map(x => x.client_id === client.id
            ? { ...x, next_renewal_date: newRenewal, last_payment_date: newLastPayment } : x));
        } else {
          problems.push(`la renovación sigue en ${fmtDate(existingSub.next_renewal_date)} (ajústala con "Solo guardar cuota y fechas")`);
        }
      }

      setHistory(nextHistory);
      if (problems.length) {
        alert(`Pago borrado, pero quedó pendiente: ${problems.join("; ")}.`);
      }
    } catch { alert("Error al borrar el pago. Revisa el historial antes de reintentarlo."); }
    finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const cancelSub = async () => {
    if (!confirm(`¿Cancelar la suscripción de ${client.name}? El historial de pagos se conservará.`)) return;
    try {
      const ok = await sb.remove("client_subscriptions", "client_id", client.id);
      if (!ok) return alert(sbErr("No se pudo cancelar"));
      setSubscriptions(p => p.filter(x => x.client_id !== client.id));
      onClose();
    } catch (e) {
      alert("Error al cancelar");
    }
  };

  const fmtDate = fmtDateShort;

  // Save assignments to clients table + sync local db so other views update too.
  // Called automatically when modality changes.
  const assignTokenRef = useRef(0);
  const saveAssign = async (field, value) => {
    if (savingAssign || assign[field] === value) return;
    const prevValue = assign[field];
    const token = ++assignTokenRef.current;
    setAssign(prev => ({ ...prev, [field]: value }));
    setSavingAssign(true);
    setDb(p => ({ ...p, clients: p.clients.map(c => c.id === client.id ? { ...c, [field]: value } : c) }));
    // Patch SOLO del campo cambiado: dos cambios seguidos no se pisan entre sí
    const res = await sb.patch("clients", `id=eq.${encodeURIComponent(client.id)}`, {
      [field]: value || "full",
    });
    if (token !== assignTokenRef.current) return; // llegó otro cambio después: manda el último
    setSavingAssign(false);
    if (!res) {
      setAssign(prev => ({ ...prev, [field]: prevValue }));
      setDb(p => ({ ...p, clients: p.clients.map(c => c.id === client.id ? { ...c, [field]: prevValue } : c) }));
      alert(sbErr("No se pudo guardar la asignación"));
    }
  };

  return (
    <div>
      <button onClick={onClose} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:14, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>

      <div style={{ fontSize: 18, fontWeight: 900, color: t.text, marginBottom: 18 }}>
        💰 {existingSub ? "Gestionar plan" : "Asignar plan"}: {client.name}
      </div>

      {/* Servicio */}
      <Card style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 14, display: "flex", alignItems: "center", gap: 6 }}>
          💼 SERVICIO
          {savingAssign && <span style={{ fontSize: 10, color: t.textDim, fontWeight: 500, fontStyle: "italic" }}>guardando…</span>}
        </div>

        <div style={{ marginBottom: 14 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>MODALIDAD</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 4 }}>
            {[["training", "💪", "Solo entreno"], ["nutrition", "🥗", "Solo nutrición"], ["full", "⭐", "Completo"]].map(([val, em, lbl]) => (
              <button key={val} disabled={savingAssign} onClick={() => saveAssign("service_type", val)}
                style={{ background: assign.service_type === val ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${assign.service_type === val ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", color: assign.service_type === val ? t.accent : t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit", display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
                <span style={{ fontSize: 18 }}>{em}</span>
                {lbl}
              </button>
            ))}
          </div>
        </div>

      </Card>

      {/* Form */}
      <Card style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, marginBottom: 14 }}>📋 PLAN</div>

        {/* Plan type */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>TIPO DE PLAN</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            {Object.entries(PLAN_LABELS).map(([k, l]) => (
              <button key={k} onClick={() => onPlanChange(k)}
                style={{ background: form.plan_type === k ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${form.plan_type === k ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 8, padding: "10px", cursor: "pointer", color: form.plan_type === k ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
                {l}
              </button>
            ))}
          </div>
        </div>

        {/* Price */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>CUOTA PERSONALIZADA (€)</div>
          <input type="number" inputMode="decimal" min="0" aria-label="Cuota personalizada en euros" value={form.price} onChange={e => setField("price", e.target.value)}
            style={{ width: "100%", background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "12px 14px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}/>
        </div>

        {/* Start date */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>FECHA DE INICIO DEL SERVICIO</div>
          <input type="date" aria-label="Fecha de inicio del servicio" value={form.start_date} onChange={e => setField("start_date", e.target.value)}
            style={{ width: "100%", background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "12px 14px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}/>
        </div>

        {/* Payment date */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>FECHA DEL PAGO</div>
          <input type="date" aria-label="Fecha del pago" value={form.last_payment_date} onChange={e => setField("last_payment_date", e.target.value)}
            style={{ width: "100%", background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "12px 14px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}/>
        </div>

        {/* Importe del pago a registrar */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>IMPORTE DEL PAGO (€)</div>
          <input type="number" inputMode="decimal" min="0" aria-label="Importe del pago en euros" value={form.amount} onChange={e => setField("amount", e.target.value)}
            style={{ width: "100%", background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "12px 14px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}/>
          <div style={{ fontSize: 11, color: t.textDim, marginTop: 4 }}>Por defecto, su cuota. Cámbialo si este pago es distinto.</div>
        </div>

        {/* Próxima renovación editable */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>PRÓXIMA RENOVACIÓN</div>
          <input type="date" aria-label="Próxima renovación" value={form.next_renewal_date || next_renewal} onChange={e => setField("next_renewal_date", e.target.value)}
            style={{ width: "100%", background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "12px 14px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}/>
          <div style={{ fontSize: 11, color: t.textDim, marginTop: 4 }}>Al registrar un pago avanza según el plan (+{PLAN_MONTHS[form.plan_type] || 1} mes/es). Puedes ajustarla a mano y guardar sin registrar pago.</div>
        </div>

        {/* Paid to */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>💼 PAGADO A{recipients.length > 0 ? " *" : ""}</div>
          {settingsError ? (
            <div style={{ background: t.dangerAlpha, border: "1.5px solid rgba(224,90,90,0.3)", borderRadius: 10, padding: "10px 12px", fontSize: 12, color: t.danger, fontWeight: 600 }}>
              No se pudieron cargar los destinatarios/métodos. <button onClick={loadHistoryAndSettings} style={{ background: "none", border: "none", color: t.accent, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", fontSize: 12, minHeight: 40 }}>Reintentar</button>
            </div>
          ) : recipients.length === 0 ? (
            <div style={{ background: "rgba(240,160,48,0.08)", border: "1.5px solid rgba(240,160,48,0.25)", borderRadius: 10, padding: "10px 12px", fontSize: 11, color: "#f0a030" }}>
              ⚠️ No hay destinatarios configurados. Configúralos en Ajustes → Configuración de pagos.
            </div>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {recipients.map(r => (
                <button key={r.id} onClick={() => setField("paid_to", form.paid_to === r.label ? "" : r.label)}
                  style={{ background: form.paid_to === r.label ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${form.paid_to === r.label ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 8, padding: "9px 14px", cursor: "pointer", color: form.paid_to === r.label ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
                  {r.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Payment method */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>💳 FORMA DE PAGO{methods.length > 0 ? " *" : ""}</div>
          {settingsError ? null : methods.length === 0 ? (
            <div style={{ background: "rgba(240,160,48,0.08)", border: "1.5px solid rgba(240,160,48,0.25)", borderRadius: 10, padding: "10px 12px", fontSize: 11, color: "#f0a030" }}>
              ⚠️ No hay métodos de pago configurados. Configúralos en Ajustes → Configuración de pagos.
            </div>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {methods.map(m => (
                <button key={m.id} onClick={() => setField("payment_method", form.payment_method === m.label ? "" : m.label)}
                  style={{ background: form.payment_method === m.label ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${form.payment_method === m.label ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 8, padding: "9px 14px", cursor: "pointer", color: form.payment_method === m.label ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
                  {m.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div style={{ background: t.bgElevated, borderRadius: 8, padding: "10px 12px", fontSize: 12, color: t.textSub, marginBottom: 4 }}>
          📅 Al registrar el pago, próxima renovación: <strong style={{ color: t.text }}>{fmtDate(historyLoaded ? computePeriod(history.length === 0).periodEnd : next_renewal)}</strong>
        </div>
      </Card>

      {/* Actions */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <Btn onClick={registerPayment} disabled={saving}>
          {saving ? "Guardando..." : (existingSub ? "✓ Marcar como pagado (renovar)" : "✓ Registrar pago y activar")}
        </Btn>
        <Btn onClick={saveSubscription} variant="ghost" disabled={saving}>
          Solo guardar cuota y fechas (sin registrar pago)
        </Btn>
        {existingSub && (
          <Btn onClick={cancelSub} variant="ghost" style={{ color: t.danger }}>
            Cancelar suscripción
          </Btn>
        )}
      </div>

      {/* History */}
      {historyError && (
        <div style={{ marginTop: 22, background: t.dangerAlpha, border: "1.5px solid rgba(224,90,90,0.3)", borderRadius: 10, padding: "12px 14px", fontSize: 13, color: t.danger, fontWeight: 600 }}>
          No se pudo cargar el historial de pagos. <button onClick={loadHistoryAndSettings} style={{ background: "none", border: "none", color: t.accent, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", fontSize: 13, minHeight: 40 }}>Reintentar</button>
        </div>
      )}
      {!historyLoaded && !historyError && (
        <div style={{ marginTop: 22, fontSize: 13, color: t.textSub }}>Cargando historial de pagos…</div>
      )}
      {history.length > 0 && (
        <div style={{ marginTop: 22 }}>
          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>HISTORIAL DE PAGOS ({history.length})</div>
          {history.map(p => (
            <Card key={p.id} style={{ marginBottom: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: t.text }}>
                    {fmtDate(p.payment_date)} · {PLAN_LABELS[p.plan_type] || p.plan_type}
                    {p.is_first_payment && <span style={{ marginLeft: 6, fontSize: 9, color: t.accent, background: t.accentAlpha, padding: "1px 5px", borderRadius: 4, fontWeight: 700 }}>1ª VENTA</span>}
                  </div>
                  <div style={{ fontSize: 10, color: t.textSub, marginTop: 2 }}>
                    Periodo: {fmtDate(p.period_start)} → {fmtDate(p.period_end)}
                  </div>
                  {(p.paid_to || p.payment_method) && (
                    <div style={{ fontSize: 10, color: t.textDim, marginTop: 3, display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {p.paid_to && <span>💼 {p.paid_to}</span>}
                      {p.payment_method && <span>💳 {p.payment_method}</span>}
                    </div>
                  )}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div style={{ fontSize: 14, fontWeight: 900, color: t.accent }}>{fmtEUR(p.amount)}</div>
                  <button onClick={() => deletePayment(p)} title="Borrar pago" aria-label="Borrar pago"
                    style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, width: 40, height: 40, cursor: "pointer", color: t.danger, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Icon n="trash" s={13}/>
                  </button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
};


// ─── AdminRequests — manage access requests from prospective clients ─────────
const AdminRequests = ({ onBack, onCreateClient }) => {
  const { currentUser } = useApp();
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("pending");
  const [loadError, setLoadError] = useState(false);

  const load = async () => {
    setLoading(true);
    const rows = await sb.selectAll("access_requests", "?order=created_at.desc,id");
    if (!Array.isArray(rows)) { setLoadError(true); setLoading(false); return; }
    setLoadError(false);
    setRequests(rows);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const updateStatus = async (id, status) => {
    try {
      const res = await sb.patch("access_requests", `id=eq.${encodeURIComponent(id)}`, {
        status,
        reviewed_by: currentUser?.id || null,
        reviewed_at: new Date().toISOString(),
      });
      if (!res) return alert(sbErr("No se pudo actualizar la solicitud"));
      await load();
    } catch (e) {
      alert("Error al actualizar la solicitud");
    }
  };

  const deleteRequest = async (id, name) => {
    if (!confirm(`¿Eliminar la solicitud de ${name} definitivamente?`)) return;
    const ok = await sb.remove("access_requests", "id", id);
    if (!ok) return alert(sbErr("No se pudo eliminar la solicitud"));
    await load();
  };

  const filtered = requests.filter(r => {
    if (filter === "all") return true;
    return r.status === filter;
  });

  const counts = {
    pending:  requests.filter(r => r.status === "pending").length,
    accepted: requests.filter(r => r.status === "accepted").length,
    rejected: requests.filter(r => r.status === "rejected").length,
  };

  const fmtDate = ds => {
    const d = new Date(ds);
    if (isNaN(d.getTime())) return "—";
    return `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
  };

  const statusLabel = s => s === "pending" ? "⏳ Pendiente" : s === "accepted" ? "✅ Aceptada" : "❌ Rechazada";
  const statusColor = s => s === "pending" ? "#f0a030" : s === "accepted" ? "#8ac942" : t.textDim;

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>

      <div style={{ fontSize: 22, fontWeight: 900, color: t.text, marginBottom: 4 }}>📩 Solicitudes de acceso</div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 18 }}>Personas que han solicitado entrar a la app.</div>

      {/* Filter tabs */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 4, marginBottom: 16 }}>
        <button onClick={() => setFilter("pending")}
          style={{ background: filter === "pending" ? "rgba(240,160,48,0.15)" : t.bgCard, border: `1.5px solid ${filter === "pending" ? "rgba(240,160,48,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: "#f0a030" }}>{counts.pending}</div>
          <div style={{ fontSize: 9, color: t.textSub, fontWeight: 700, marginTop: 2 }}>Pendientes</div>
        </button>
        <button onClick={() => setFilter("accepted")}
          style={{ background: filter === "accepted" ? "rgba(138,201,66,0.15)" : t.bgCard, border: `1.5px solid ${filter === "accepted" ? "rgba(138,201,66,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: "#8ac942" }}>{counts.accepted}</div>
          <div style={{ fontSize: 9, color: t.textSub, fontWeight: 700, marginTop: 2 }}>Aceptadas</div>
        </button>
        <button onClick={() => setFilter("rejected")}
          style={{ background: filter === "rejected" ? "rgba(224,90,90,0.15)" : t.bgCard, border: `1.5px solid ${filter === "rejected" ? "rgba(224,90,90,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: "#e05a5a" }}>{counts.rejected}</div>
          <div style={{ fontSize: 9, color: t.textSub, fontWeight: 700, marginTop: 2 }}>Rechazadas</div>
        </button>
        <button onClick={() => setFilter("all")}
          style={{ background: filter === "all" ? t.accentAlpha : t.bgCard, border: `1.5px solid ${filter === "all" ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: t.text }}>{requests.length}</div>
          <div style={{ fontSize: 9, color: t.textSub, fontWeight: 700, marginTop: 2 }}>Todas</div>
        </button>
      </div>

      {loading && <div style={{ textAlign: "center", color: t.textSub, padding: 30 }}>Cargando...</div>}

      {!loading && loadError && <LoadErrorBox text="No se pudieron cargar las solicitudes. Los contadores pueden no ser reales." onRetry={load}/>}
      {!loading && !loadError && filtered.length === 0 && (
        <Empty icon="check" text={filter === "pending" ? "No hay solicitudes pendientes" : "Ninguna solicitud en este filtro"}/>
      )}

      {!loading && filtered.map(r => (
        <Card key={r.id} style={{ marginBottom: 10, borderLeft: `3px solid ${statusColor(r.status)}` }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 8 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 800, color: t.text, marginBottom: 4 }}>{r.name}</div>
              <div style={{ fontSize: 11, color: t.textDim }}>{fmtDate(r.created_at)}</div>
            </div>
            <span style={{ fontSize: 10, fontWeight: 700, color: statusColor(r.status), background: `${statusColor(r.status)}22`, padding: "3px 8px", borderRadius: 5, whiteSpace: "nowrap" }}>
              {statusLabel(r.status)}
            </span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: r.message ? 10 : 0 }}>
            {r.instagram && (
              <a href={`https://instagram.com/${encodeURIComponent(String(r.instagram).replace(/^@+/, "").replace(/[^A-Za-z0-9._]/g, ""))}`} target="_blank" rel="noreferrer"
                onClick={e => e.stopPropagation()}
                style={{ fontSize: 12, color: t.accent, textDecoration: "none", display: "flex", alignItems: "center", gap: 6 }}>
                📸 @{r.instagram}
              </a>
            )}
            {r.phone && (
              <a href={`tel:${String(r.phone).replace(/[^+0-9]/g, "")}`}
                onClick={e => e.stopPropagation()}
                style={{ fontSize: 12, color: t.accent, textDecoration: "none", display: "flex", alignItems: "center", gap: 6 }}>
                📞 {r.phone}
              </a>
            )}
          </div>

          {r.message && (
            <div style={{ background: t.bgElevated, borderRadius: 8, padding: "8px 10px", fontSize: 12, color: t.textSub, marginBottom: 10, lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
              {r.message}
            </div>
          )}

          {/* Actions */}
          {r.status === "pending" ? (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginTop: 4 }}>
              <button onClick={() => onCreateClient(r)}
                style={{ background: t.accent, color: "white", border: "none", borderRadius: 8, padding: "8px", cursor: "pointer", fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                ✅ Crear clienta
              </button>
              <button onClick={() => updateStatus(r.id, "rejected")}
                style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, padding: "8px", cursor: "pointer", color: t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                ❌ Rechazar
              </button>
              <button onClick={() => deleteRequest(r.id, r.name)}
                style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, padding: "8px", cursor: "pointer", color: t.danger, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                🗑️ Eliminar
              </button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
              {r.status === "rejected" && (
                <button onClick={() => updateStatus(r.id, "pending")}
                  style={{ flex: 1, background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, padding: "8px", cursor: "pointer", color: t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                  Volver a pendiente
                </button>
              )}
              <button onClick={() => deleteRequest(r.id, r.name)}
                style={{ flex: 1, background: t.dangerAlpha, border: "none", borderRadius: 8, padding: "8px", cursor: "pointer", color: t.danger, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                🗑️ Eliminar
              </button>
            </div>
          )}
        </Card>
      ))}
    </div>
  );
};

// ─── AdminLibrary — hub for all reusable resources ────────────────────────────
const AdminLibrary = ({ onBack, onRoutineTpls, onExercises, onBaseDiets, onFoods }) => {
  const tile = (icon, label, desc, onClick, color = t.accent) => (
    <button onClick={onClick}
      style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", display: "flex", alignItems: "center", gap: 12, cursor: "pointer", fontFamily: "inherit", textAlign: "left", width: "100%" }}>
      <div style={{ width: 42, height: 42, borderRadius: 11, background: `${color}22`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>{icon}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 800, color: t.text }}>{label}</div>
        <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>{desc}</div>
      </div>
      <Icon n="back" s={16} style={{ transform: "rotate(180deg)", color: t.textDim }}/>
    </button>
  );

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>

      <div style={{ fontSize: 22, fontWeight: 900, color: t.text, marginBottom: 4 }}>📚 Biblioteca</div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 24 }}>Recursos reutilizables para crear rutinas.</div>

      {/* Rutinas y ejercicios */}
      <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>RUTINAS Y EJERCICIOS</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 22 }}>
        {tile("📋", "Plantillas de rutinas", "Rutinas base hombre/mujer y plantillas reutilizables", onRoutineTpls)}
        {tile("💪", "Ejercicios personalizados", "Tu biblioteca de ejercicios custom", onExercises)}
      </div>


    </div>
  );
};

// ─── AdminRoutineTemplates — manage routine templates (base + custom) ─────────
const AdminRoutineTemplates = ({ onBack, db, setDb }) => {
  const { currentUser } = useApp();
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // template row being edited
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [newGender, setNewGender] = useState("any");
  const [loadError, setLoadError] = useState(false);

  const load = async () => {
    setLoading(true);
    const rows = await sb.selectAll("routine_templates", "?order=is_base.desc,name,id");
    if (!Array.isArray(rows)) { setLoadError(true); setLoading(false); return; }
    setLoadError(false);
    setTemplates(rows);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const createNew = async () => {
    if (loadError) return alert("Primero reintenta cargar las plantillas.");
    if (!newName.trim()) return alert("Pon un nombre a la plantilla");
    try {
      const id = newId("rt-");
      const insRes = await sb.insert("routine_templates", {
        id,
        name: newName.trim(),
        is_base: false,
        gender: newGender,
        routine_json: { name: newName.trim(), days: [] },
        created_by: currentUser?.id || null,
        created_by_name: currentUser?.name || null,
      });
      if (!insRes) return alert(sbErr("No se pudo crear la plantilla"));
      setNewName(""); setNewGender("any"); setShowCreate(false);
      await load();
      // Open the editor right away
      const row = (await sb.select("routine_templates", `?id=eq.${id}`))?.[0];
      if (row) setEditing(row);
    } catch (e) {
      alert("Error al crear: " + (e?.message || "desconocido"));
    }
  };

  const deleteTpl = async (tpl) => {
    if (tpl.is_base) {
      alert("No se pueden eliminar las rutinas base. Edita su contenido en su lugar.");
      return;
    }
    if (!confirm(`¿Eliminar la plantilla "${tpl.name}"?`)) return;
    const ok = await sb.remove("routine_templates", "id", tpl.id);
    if (!ok) return alert(sbErr("No se pudo eliminar la plantilla"));
    await load();
  };

  const renameTpl = async (tpl) => {
    const newName = prompt("Nuevo nombre:", tpl.name);
    if (!newName || !newName.trim() || newName === tpl.name) return;
    try {
      const res = await sb.patch("routine_templates", `id=eq.${encodeURIComponent(tpl.id)}`, {
        name: newName.trim(),
        routine_json: { ...stripPdfFields(tpl.routine_json || {}), name: newName.trim() },
        updated_at: new Date().toISOString(),
      });
      if (!res) return alert(sbErr("No se pudo renombrar la plantilla"));
      await load();
    } catch (e) {
      alert("Error al renombrar");
    }
  };

  // Editor view
  if (editing) {
    const fakeClient = { id: "tpl-" + editing.id, gender: editing.gender, name: editing.name };
    return (
      <div>
        <button onClick={() => { setEditing(null); load(); }}
          style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:14, padding:0 }}>
          <Icon n="back" s={16}/> Volver a plantillas
        </button>
        <div style={{ fontSize: 18, fontWeight: 900, color: t.text, marginBottom: 4 }}>
          {editing.is_base ? (editing.gender === "female" ? "♀ Rutina base mujer" : "♂ Rutina base hombre") : `📋 ${editing.name}`}
        </div>
        <div style={{ fontSize: 12, color: t.textSub, marginBottom: 16 }}>
          {editing.is_base ? "Plantilla por defecto que se carga al asignar a una clienta nueva." : "Plantilla personalizada"}
        </div>
        <AEditRoutine
          client={fakeClient}
          routine={editing.routine_json || { name: editing.name, days: [] }}
          db={db}
          setDb={setDb}
          templateMode={true}
          templateRow={editing}
          onTemplateSaved={(rt) => {
            setEditing(prev => prev ? { ...prev, routine_json: rt } : prev);
            load();
          }}
        />
      </div>
    );
  }

  // List view
  const baseTpls = templates.filter(t => t.is_base);
  const customTpls = templates.filter(t => !t.is_base);

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>

      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
        <div style={{ fontSize: 20, fontWeight: 900, color: t.text }}>📋 Plantillas de rutinas</div>
        <button onClick={() => setShowCreate(s => !s)}
          style={{ background: t.accentAlpha, border:`1.5px solid rgba(229,140,196,0.3)`, borderRadius:10, padding:"7px 14px", cursor:"pointer", color:t.accent, fontSize:12, fontWeight:700, fontFamily:"inherit" }}>
          {showCreate ? "Cancelar" : "+ Nueva"}
        </button>
      </div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 20 }}>
        Edita las rutinas base y crea plantillas reutilizables.
      </div>

      {showCreate && (
        <Card accent style={{ marginBottom: 20 }}>
          <div style={{ fontSize: 12, color: t.accent, fontWeight: 700, marginBottom: 12 }}>NUEVA PLANTILLA</div>
          <Field label="NOMBRE" value={newName} onChange={setNewName} placeholder="ej: PPL 4 días intermedio"/>
          <div style={{ marginBottom: 12 }}>
            <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>GÉNERO</div>
            <div style={{ display: "flex", gap: 6 }}>
              {[["any","Ambos"],["male","Hombre"],["female","Mujer"]].map(([k,l]) => (
                <button key={k} onClick={() => setNewGender(k)}
                  style={{ flex:1, background: newGender === k ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${newGender === k ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 8, padding: "8px", cursor: "pointer", color: newGender === k ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <Btn onClick={createNew} size="sm">Crear y editar</Btn>
        </Card>
      )}

      {loading && <div style={{ textAlign: "center", color: t.textSub, padding: 30, animation: "pulse 1.5s infinite" }}>Cargando...</div>}
      {!loading && loadError && <LoadErrorBox text="No se pudieron cargar las plantillas. No se muestra una lista vacía falsa." onRetry={load}/>}

      {!loading && !loadError && (
        <>
          {/* Base routines */}
          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8, marginTop: 4 }}>RUTINAS BASE</div>
          {baseTpls.map(tpl => (
            <Card key={tpl.id} style={{ marginBottom: 10, borderLeft: `3px solid ${tpl.gender === "female" ? "#e05a8a" : t.accent}` }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <div style={{ width: 44, height: 44, borderRadius: 11, background: tpl.gender === "female" ? "rgba(224,90,138,0.15)" : t.accentAlpha, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>
                  {tpl.gender === "female" ? "♀" : "♂"}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 800, color: t.text }}>{tpl.name}</div>
                  <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>
                    {tpl.routine_json?.days?.length || 0} días configurados
                  </div>
                </div>
                <button onClick={() => setEditing(tpl)}
                  style={{ background: t.accent, color: "white", border: "none", borderRadius: 8, padding: "8px 12px", cursor: "pointer", fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                  Editar
                </button>
              </div>
            </Card>
          ))}

          {/* Custom templates */}
          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8, marginTop: 20 }}>PLANTILLAS PERSONALIZADAS</div>
          {customTpls.length === 0 && (
            <Empty icon="dumbbell" text="No hay plantillas personalizadas. Crea una con el botón +"/>
          )}
          {customTpls.map(tpl => (
            <Card key={tpl.id} style={{ marginBottom: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <div style={{ width: 44, height: 44, borderRadius: 11, background: t.bgElevated, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>
                  {tpl.gender === "female" ? "♀" : tpl.gender === "male" ? "♂" : "💪"}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 800, color: t.text }}>{tpl.name}</div>
                  <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>
                    {tpl.routine_json?.days?.length || 0} días · {tpl.created_by_name || "admin"}
                  </div>
                </div>
                <button onClick={() => renameTpl(tpl)}
                  style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, width: 36, height: 36, cursor: "pointer", color: t.textSub, fontSize: 14, fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  ✏️
                </button>
                <button onClick={() => setEditing(tpl)}
                  style={{ background: t.accent, color: "white", border: "none", borderRadius: 8, padding: "8px 12px", cursor: "pointer", fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                  Editar
                </button>
                <button onClick={() => deleteTpl(tpl)}
                  style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, width: 36, height: 36, cursor: "pointer", color: t.danger, display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <Icon n="trash" s={13}/>
                </button>
              </div>
            </Card>
          ))}
        </>
      )}
    </div>
  );
};

// ─── AdminExercises — manage custom exercises library ────────────────────────
const AdminExercises = ({ onBack }) => {
  const { currentUser, customExercises, loadCustomExercises } = useApp();
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ name: "", emoji: "💪", muscle_group: "pecho", default_sets: "3", default_reps: "10", default_rest: "90s", video_url: "" });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [search, setSearch] = useState("");
  const [muscleFilter, setMuscleFilter] = useState("all");
  const [loadError, setLoadError] = useState(false);
  const reload = async () => setLoadError(!(await loadCustomExercises()));
  useEffect(() => { reload(); }, []);

  const resetForm = () => {
    setForm({ name: "", emoji: "💪", muscle_group: "pecho", default_sets: "3", default_reps: "10", default_rest: "90s", video_url: "" });
    setErr("");
  };

  const saveEx = async () => {
    if (!form.name.trim()) { setErr("Nombre obligatorio"); return; }
    if (loadError) { setErr("No se pudo cargar la biblioteca; reintenta antes de añadir para no duplicar."); return; }
    const dupName = normName(form.name);
    if (asArray(customExercises).some(e => normName(e.name) === dupName) || EXERCISE_DB.some(e => normName(e.name) === dupName)) {
      setErr("Ya existe un ejercicio con ese nombre (la búsqueda por nombre lo haría inalcanzable)."); return;
    }
    const videoUrl = String(form.video_url || "").trim();
    if (videoUrl && !safeHttpsUrl(videoUrl)) { setErr("El enlace de vídeo debe empezar por https://"); return; }
    setSaving(true); setErr("");
    try {
      const res = await sb.insert("custom_exercises", {
        name: form.name.trim(),
        emoji: form.emoji || "💪",
        muscle_group: form.muscle_group,
        default_sets: form.default_sets || "3",
        default_reps: form.default_reps || "10",
        default_rest: form.default_rest || "90s",
        video_url: videoUrl || null,
        created_by: currentUser.id,
      });
      if (!res) { setErr(sbErr("No se pudo guardar el ejercicio")); setSaving(false); return; }
      await loadCustomExercises();
      resetForm();
      setShowAdd(false);
    } catch (e) {
      setErr("Error al guardar: " + (e?.message || "desconocido"));
    }
    setSaving(false);
  };

  const deleteEx = async (id, name) => {
    if (!confirm(`¿Eliminar "${name}"?`)) return;
    const ok = await sb.remove("custom_exercises", "id", id);
    if (!ok) return alert(sbErr("No se pudo eliminar el ejercicio"));
    await loadCustomExercises();
  };

  const filtered = asArray(customExercises).filter(e => {
    if (muscleFilter !== "all" && e.muscle_group !== muscleFilter) return false;
    if (search && !String(e.name || "").toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const fld = k => ({ value: form[k] || "", onChange: v => setForm(p => ({ ...p, [k]: v })) });

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
        <div style={{ fontSize: 20, fontWeight: 900, color: t.text }}>Ejercicios personalizados</div>
        <button onClick={() => { setShowAdd(s => !s); resetForm(); }}
          style={{ background: t.accentAlpha, border:`1.5px solid rgba(229,140,196,0.3)`, borderRadius:10, padding:"7px 14px", cursor:"pointer", color:t.accent, fontSize:12, fontWeight:700, fontFamily:"inherit" }}>
          {showAdd ? "Cancelar" : "+ Añadir"}
        </button>
      </div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 20 }}>Añade ejercicios propios para usarlos en rutinas (los {EXERCISE_DB.length} predefinidos ya están disponibles)</div>

      {/* Add form */}
      {showAdd && (
        <Card accent style={{ marginBottom: 20 }}>
          <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 14 }}>NUEVO EJERCICIO</div>

          <div style={{ display: "grid", gridTemplateColumns: "60px 1fr", gap: "0 12px" }}>
            <Field label="EMOJI" {...fld("emoji")} placeholder="💪"/>
            <Field label="NOMBRE" {...fld("name")} placeholder="ej: Press banca inclinado 30°"/>
          </div>

          <div style={{ marginBottom: 14 }}>
            <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>GRUPO MUSCULAR</div>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              {MUSCLE_GROUPS.map(mg => (
                <button key={mg.key} onClick={() => setForm(p => ({ ...p, muscle_group: mg.key }))}
                  style={{ background: form.muscle_group === mg.key ? `${mg.color}22` : t.bgElevated, border: `1.5px solid ${form.muscle_group === mg.key ? mg.color : t.border}`, borderRadius: 8, padding: "7px 10px", cursor: "pointer", color: form.muscle_group === mg.key ? mg.color : t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                  {mg.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>VALORES POR DEFECTO</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
            <Field label="SERIES" {...fld("default_sets")} placeholder="3"/>
            <Field label="REPS" {...fld("default_reps")} placeholder="10"/>
            <Field label="DESCANSO" {...fld("default_rest")} placeholder="90s"/>
          </div>

          <Field label="VÍDEO (enlace https, opcional)" {...fld("video_url")} placeholder="https://…"/>

          {err && <div style={{ color: t.danger, fontSize: 13, marginBottom: 12 }}>{err}</div>}

          <Btn onClick={saveEx} disabled={saving} size="sm">
            {saving ? "Guardando..." : "💾 Guardar ejercicio"}
          </Btn>
        </Card>
      )}

      {loadError && <LoadErrorBox text="No se pudo cargar la biblioteca de ejercicios." onRetry={reload}/>}

      {/* Search */}
      {asArray(customExercises).length > 0 && (
        <>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar ejercicio..." aria-label="Buscar ejercicio"
            style={{ width: "100%", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "11px 14px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box", marginBottom: 10 }}/>
          <div style={{ display: "flex", gap: 4, overflowX: "auto", paddingBottom: 8, marginBottom: 14, scrollbarWidth: "none" }}>
            <button onClick={() => setMuscleFilter("all")}
              style={{ background: muscleFilter === "all" ? t.accentAlpha : t.bgCard, border: `1.5px solid ${muscleFilter === "all" ? "rgba(229,140,196,0.35)" : t.border}`, borderRadius: 8, padding: "6px 11px", cursor: "pointer", color: muscleFilter === "all" ? t.accent : t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap", flexShrink: 0 }}>
              Todos
            </button>
            {MUSCLE_GROUPS.map(mg => (
              <button key={mg.key} onClick={() => setMuscleFilter(mg.key)}
                style={{ background: muscleFilter === mg.key ? `${mg.color}22` : t.bgCard, border: `1.5px solid ${muscleFilter === mg.key ? mg.color : t.border}`, borderRadius: 8, padding: "6px 11px", cursor: "pointer", color: muscleFilter === mg.key ? mg.color : t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap", flexShrink: 0 }}>
                {mg.label}
              </button>
            ))}
          </div>
        </>
      )}

      {/* List */}
      {asArray(customExercises).length === 0 && !showAdd && !loadError && (
        <Empty icon="dumbbell" text="Aún no has añadido ejercicios personalizados"/>
      )}

      {filtered.map(ex => {
        const mg = MUSCLE_GROUPS.find(m => m.key === ex.muscle_group);
        return (
          <Card key={ex.id} style={{ marginBottom: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ width: 44, height: 44, borderRadius: 11, background: t.bgElevated, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0, borderLeft: mg ? `3px solid ${mg.color}` : "none" }}>{ex.emoji || "💪"}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 3, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 14, fontWeight: 800, color: t.text }}>{ex.name}</span>
                  {mg && <span style={{ fontSize: 10, fontWeight: 700, color: mg.color, background: `${mg.color}22`, padding: "2px 6px", borderRadius: 6 }}>{mg.label}</span>}
                </div>
                <div style={{ fontSize: 11, color: t.textSub }}>
                  {ex.default_sets}×{ex.default_reps} · descanso {ex.default_rest}
                  {safeHttpsUrl(ex.video_url) && <> · <a href={safeHttpsUrl(ex.video_url)} target="_blank" rel="noopener noreferrer" style={{ color: t.accent, fontWeight: 700, textDecoration: "none" }}>▶ Vídeo</a></>}
                </div>
              </div>
              <button onClick={() => deleteEx(ex.id, ex.name)}
                style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, width: 36, height: 36, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.danger, flexShrink: 0 }}>
                <Icon n="trash" s={14}/>
              </button>
            </div>
          </Card>
        );
      })}
    </div>
  );
};

// ─── AdminFoods — manage custom food database ────────────────────────────────
const AdminFoods = ({ onBack }) => {
  const { currentUser, customFoods, loadCustomFoods } = useApp();
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ name: "", emoji: "🍽️", cat: "proteina", prot: "", carb: "", fat: "", kcal: "" });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [search, setSearch] = useState("");
  const [loadError, setLoadError] = useState(false);
  const reload = async () => setLoadError(!(await loadCustomFoods()));
  useEffect(() => { reload(); }, []);

  const resetForm = () => {
    setForm({ name: "", emoji: "🍽️", cat: "proteina", prot: "", carb: "", fat: "", kcal: "" });
    setErr("");
  };

  const saveFood = async () => {
    if (!form.name.trim()) { setErr("Nombre obligatorio"); return; }
    if (loadError) { setErr("No se pudo cargar la biblioteca; reintenta antes de añadir para no duplicar."); return; }
    const dupName = normName(form.name);
    if (asArray(customFoods).some(f => normName(f.name) === dupName) || FOOD_DB.some(f => normName(f.name) === dupName)) {
      setErr("Ya existe un alimento con ese nombre (la búsqueda por nombre lo haría inalcanzable)."); return;
    }
    if (!form.kcal) { setErr("Calorías obligatorias"); return; }
    if (["prot","carb","fat","kcal"].some(k => form[k] !== "" && (!isFinite(parseNum(form[k])) || parseNum(form[k]) < 0))) { setErr("Los valores nutricionales deben ser números de 0 en adelante"); return; }
    setSaving(true); setErr("");
    try {
      const res = await sb.insert("custom_foods", {
        name: form.name.trim(),
        emoji: form.emoji || "🍽️",
        cat: form.cat,
        prot: parseNum(form.prot) || 0,
        carb: parseNum(form.carb) || 0,
        fat: parseNum(form.fat) || 0,
        kcal: parseNum(form.kcal) || 0,
        created_by: currentUser.id,
      });
      if (!res) { setErr(sbErr("No se pudo guardar el alimento")); setSaving(false); return; }
      await loadCustomFoods();
      resetForm();
      setShowAdd(false);
    } catch (e) {
      setErr("Error al guardar. ¿Quizá el nombre ya existe?");
    }
    setSaving(false);
  };

  const deleteFood = async (id, name) => {
    if (!confirm(`¿Eliminar "${name}"?`)) return;
    const ok = await sb.remove("custom_foods", "id", id);
    if (!ok) return alert(sbErr("No se pudo eliminar el alimento"));
    await loadCustomFoods();
  };

  const catColor = cat => cat === "proteina" ? "#e05a5a" : cat === "carbohidrato" ? "#f0a030" : cat === "grasa" ? "#8ac942" : cat === "verdura" ? "#5fb98e" : cat === "fruta" ? "#e58cc4" : "#888";
  const catLabel = cat => cat === "proteina" ? "🥩 Proteína" : cat === "carbohidrato" ? "🍚 Hidrato" : cat === "grasa" ? "🥑 Grasa" : cat === "verdura" ? "🥗 Verdura" : cat === "fruta" ? "🍓 Fruta" : cat;

  const filtered = asArray(customFoods).filter(f =>
    !search || String(f.name || "").toLowerCase().includes(search.toLowerCase())
  );

  const fld = k => ({ value: form[k] || "", onChange: v => setForm(p => ({ ...p, [k]: v })) });

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
        <div style={{ fontSize: 20, fontWeight: 900, color: t.text }}>Alimentos personalizados</div>
        <button onClick={() => { setShowAdd(s => !s); resetForm(); }}
          style={{ background: t.accentAlpha, border:`1.5px solid rgba(229,140,196,0.3)`, borderRadius:10, padding:"7px 14px", cursor:"pointer", color:t.accent, fontSize:12, fontWeight:700, fontFamily:"inherit" }}>
          {showAdd ? "Cancelar" : "+ Añadir"}
        </button>
      </div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 20 }}>Se añadirán a la base de datos para usarlos en las dietas</div>

      {/* Add form */}
      {showAdd && (
        <Card accent style={{ marginBottom: 20 }}>
          <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 14 }}>NUEVO ALIMENTO</div>

          <div style={{ display: "grid", gridTemplateColumns: "60px 1fr", gap: "0 12px" }}>
            <Field label="EMOJI" {...fld("emoji")} placeholder="🍽️"/>
            <Field label="NOMBRE" {...fld("name")} placeholder="ej: Atún natural"/>
          </div>

          <div style={{ marginBottom: 14 }}>
            <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>CATEGORÍA</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 }}>
              {[["proteina","🥩 Proteína"],["carbohidrato","🍚 Hidrato"],["grasa","🥑 Grasa"],["verdura","🥗 Verdura"],["fruta","🍓 Fruta"]].map(([val, lbl]) => (
                <button key={val} onClick={() => setForm(p => ({ ...p, cat: val }))}
                  style={{ background: form.cat === val ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${form.cat === val ? "rgba(229,140,196,0.3)" : t.border}`, borderRadius: 10, padding: "10px 6px", cursor: "pointer", color: form.cat === val ? t.accent : t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>VALORES POR 100g</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 8 }}>
            <Field label="PROT (g)" {...fld("prot")} type="number"/>
            <Field label="CARB (g)" {...fld("carb")} type="number"/>
            <Field label="GRASA (g)" {...fld("fat")} type="number"/>
            <Field label="KCAL" {...fld("kcal")} type="number"/>
          </div>

          {err && <div style={{ color: t.danger, fontSize: 13, marginBottom: 12 }}>{err}</div>}

          <Btn onClick={saveFood} disabled={saving} size="sm">
            {saving ? "Guardando..." : "💾 Guardar alimento"}
          </Btn>
        </Card>
      )}

      {loadError && <LoadErrorBox text="No se pudo cargar la biblioteca de alimentos." onRetry={reload}/>}

      {/* Search */}
      {asArray(customFoods).length > 0 && (
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar alimento..." aria-label="Buscar alimento"
          style={{ width: "100%", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "11px 14px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box", marginBottom: 14 }}/>
      )}

      {/* List */}
      {asArray(customFoods).length === 0 && !showAdd && !loadError && (
        <Empty icon="food" text="Aún no has añadido ningún alimento personalizado"/>
      )}

      {filtered.map(f => (
        <Card key={f.id} style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ width: 44, height: 44, borderRadius: 11, background: t.bgElevated, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>{f.emoji || "🍽️"}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 3 }}>
                <span style={{ fontSize: 14, fontWeight: 800, color: t.text }}>{f.name}</span>
                <span style={{ fontSize: 10, fontWeight: 700, color: catColor(f.cat), background: `${catColor(f.cat)}22`, padding: "2px 6px", borderRadius: 6 }}>{catLabel(f.cat)}</span>
              </div>
              <div style={{ fontSize: 11, color: t.textSub }}>
                {f.prot}g P · {f.carb}g C · {f.fat}g G · {f.kcal} kcal <span style={{ color: t.textDim }}>/100g</span>
              </div>
            </div>
            <button onClick={() => deleteFood(f.id, f.name)}
              style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, width: 36, height: 36, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.danger, flexShrink: 0 }}>
              <Icon n="trash" s={14}/>
            </button>
          </div>
        </Card>
      ))}
    </div>
  );
};

// ─── AdminManagement — superadmin only ────────────────────────────────────────
const AdminManagement = ({ onBack }) => {
  const { currentUser, loadAdmins } = useApp();
  const [admins, setAdmins] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [creating, setCreating] = useState(false);

  const load = async () => {
    setLoading(true);
    // Sin traer contraseñas: la lista nunca las muestra
    const rows = await sb.selectAll("admins", "?select=id,name,email,role,password_changed,created_at&order=created_at,id");
    if (!Array.isArray(rows)) { setLoadError(true); setLoading(false); return; }
    setLoadError(false);
    setAdmins(rows);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const create = async () => {
    if (!name.trim() || !email.trim() || !password) return alert("Todos los campos son obligatorios");
    if (password.length < 6) return alert("La contraseña debe tener al menos 6 caracteres");
    const cleanEmail = cleanEmailOf(email);
    if (admins.some(a => cleanEmailOf(a.email) === cleanEmail))
      return alert("Ese correo ya tiene un usuario");
    setCreating(true);
    const taken = await emailTakenOnServer(cleanEmail);
    if (taken === null) { setCreating(false); return alert(sbErr("No se pudo comprobar el usuario")); }
    if (taken) { setCreating(false); return alert("Ese correo ya tiene un usuario"); }
    const id = newId("admin-");
    const newAdmin = { id, name: name.trim(), email: cleanEmail, password, role: "admin", created_by: currentUser.id };
    const res = await sb.insert("admins", newAdmin);
    setCreating(false);
    if (!res) return alert(sbErr("No se pudo crear el usuario"));
    setAdmins(p => [...p, { id, name: newAdmin.name, email: cleanEmail, role: "admin", password_changed: false }]);
    setName(""); setEmail(""); setPassword("");
    loadAdmins(); // contexto admins al día tras crear
  };

  const remove = async (id) => {
    if (id === currentUser.id) return alert("No puedes eliminarte a ti mismo");
    if (!confirm("¿Eliminar este administrador?")) return;
    const ok = await sb.remove("admins", "id", id);
    if (!ok) return alert(sbErr("No se pudo eliminar"));
    setAdmins(p => p.filter(a => a.id !== id));
    loadAdmins(); // contexto admins al día tras borrar
  };

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>
      <div style={{ fontSize: 20, fontWeight: 900, color: t.text, marginBottom: 20 }}>Gestionar admins</div>

      {/* Create new admin */}
      <Card style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 16 }}>NUEVO ADMINISTRADOR</div>
        <Field label="NOMBRE" value={name} onChange={setName}/>
        <Field label="USUARIO (login)" value={email} onChange={setEmail}/>
        <div style={{ marginBottom: 16 }}>
          <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>CONTRASEÑA</div>
          <div style={{ display: "flex", gap: 8 }}>
            <input aria-label="Contraseña del nuevo administrador" value={password} onChange={e => setPassword(e.target.value)}
              style={{ flex: 1, background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "13px 16px", color: t.text, fontSize: 15, fontFamily: "inherit", outline: "none" }}/>
            <button onClick={() => setPassword(genPassword())}
              style={{ background: t.accentAlpha, border: `1.5px solid rgba(229,140,196,0.3)`, borderRadius: 12, padding: "0 14px", cursor: "pointer", color: t.accent, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
              🔀 Generar
            </button>
          </div>
        </div>
        <Btn onClick={create} disabled={creating}><Icon n="plus" s={14}/> Crear admin</Btn>
      </Card>

      {/* Admins list */}
      <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 10 }}>
        ADMINISTRADORES ({admins.length})
      </div>
      {!loading && loadError && <LoadErrorBox text="No se pudo cargar la lista de administradores." onRetry={load}/>}
      {loading ? <div style={{ color: t.textSub, fontSize: 14 }}>Cargando...</div> : !loadError && admins.map(a => (
        <Card key={a.id} style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Av initials={initialsOf(a.name)} size={40}/>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: t.text }}>{a.name}</div>
              <div style={{ fontSize: 12, color: t.textSub }}>@{a.email}</div>
              <div style={{ fontSize: 11, color: t.textDim, marginTop: 2 }}>
                {a.password_changed ? "🔒 Contraseña personalizada" : "🔒 Contraseña oculta (resetea para generar una)"}
              </div>
            </div>
            <Pill color={a.role === "superadmin" ? "accent" : "default"}>
              {a.role === "superadmin" ? "⭐ Super" : "Admin"}
            </Pill>
            {a.id !== currentUser.id && (
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={async () => {
                  if (!confirm(`¿Resetear la contraseña de ${a.name}? La actual dejará de funcionar.`)) return;
                  const pwd = genPassword();
                  const res = await sb.patch("admins", `id=eq.${encodeURIComponent(a.id)}`, { password: pwd, password_changed: false });
                  if (!res) return alert(sbErr("No se pudo cambiar la contraseña"));
                  setAdmins(p => p.map(x => x.id === a.id ? { ...x, password_changed: false } : x));
                  const copied = await copyText(pwd);
                  alert(`Nueva contraseña: ${pwd}${copied ? "\n(Ya copiada al portapapeles)" : "\n(No se pudo copiar: apúntala ahora)"}`);
                }}
                  style={{ background: t.accentAlpha, border: `1px solid rgba(229,140,196,0.3)`, borderRadius: 8, minWidth: 36, minHeight: 36, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.accent, fontSize: 14 }}>
                  🔄
                </button>
                <button onClick={() => remove(a.id)}
                  style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, minWidth: 36, minHeight: 36, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.danger }}>
                  <Icon n="trash" s={14}/>
                </button>
              </div>
            )}
          </div>
        </Card>
      ))}
    </div>
  );
};

// ═══════════════════════════════════════════════════════════════════════════════

// ─── AdminNotifications ───────────────────────────────────────────────────────
const AdminNotifications = ({ onBack, onSel, onGoToErrors, onRead }) => {
  const { currentUser } = useApp();
  const [notifs, setNotifs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [markError, setMarkError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    setMarkError(false);
    const rows = await sb.select("admin_notifications",
      `?admin_id=eq.${encodeURIComponent(currentUser.id)}&order=created_at.desc&limit=50`);
    if (!Array.isArray(rows)) {
      // Si no cargan, no se marca nada como leido
      setLoadError(true);
      setLoading(false);
      return;
    }
    setNotifs(rows);
    setLoading(false);
    // Marcar leidas SOLO las cargadas/mostradas (por ID): las que lleguen
    // despues o queden fuera del limite siguen sin leer.
    const unreadIds = rows.filter(n => !n.read && n.id != null).map(n => n.id);
    if (!unreadIds.length) return;
    let marked = 0;
    for (let i = 0; i < unreadIds.length; i += 100) {
      const chunk = unreadIds.slice(i, i + 100);
      const inList = chunk.map(id => encodeURIComponent(String(id))).join(",");
      const ok = await sbPatchWhere("admin_notifications",
        `admin_id=eq.${encodeURIComponent(currentUser.id)}&id=in.(${inList})`,
        { read: true }, { allowZero: true });
      if (ok) marked += chunk.length;
      else setMarkError(true);
    }
    if (marked && onRead) onRead(marked);
  }, [currentUser.id]);

  useEffect(() => { load(); }, [load]);

  const fmtTime = ts => {
    try {
      const d = new Date(ts);
      if (isNaN(d.getTime())) return "";
      const now = new Date();
      const diff = now - d;
      if (diff < 60000) return "Ahora mismo";
      if (diff < 3600000) return `Hace ${Math.floor(diff/60000)} min`;
      if (diff < 86400000) return `Hace ${Math.floor(diff/3600000)}h`;
      return `${d.getDate()}/${d.getMonth()+1}`;
    } catch { return ""; }
  };

  const iconFor = type => {
    if (type === "chat") return "💬";
    if (type === "changelog") return "📋";
    if (type === "admin_chat") return "👥";
    if (type === "error") return "🐛";
    if (type === "questionnaire") return "📝";
    return "🔔";
  };

  const handleClick = n => {
    if (n.type === "error" && onGoToErrors) { onGoToErrors(); return; }
    if (n.link_type === "client" && n.link_id && onSel) { onSel(n.link_id); return; }
  };

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>
      {loading && <div style={{ textAlign:"center", color:t.textSub, padding:40, animation:"pulse 1.5s infinite" }}>Cargando...</div>}
      {!loading && loadError && (
        <div style={{ textAlign:"center", color:t.danger, padding:40, fontSize:14, fontWeight:700 }}>
          No se pudieron cargar las notificaciones. <button onClick={load} style={{ background:"none", border:"none", color:t.accent, fontWeight:800, cursor:"pointer", fontFamily:"inherit", fontSize:14, minHeight:40 }}>Reintentar</button>
        </div>
      )}
      {!loading && !loadError && markError && (
        <div style={{ background: t.dangerAlpha, border: "1.5px solid rgba(224,90,90,0.3)", borderRadius: 10, padding: "10px 12px", fontSize: 12, color: t.danger, fontWeight: 600, marginBottom: 12 }}>
          Se han cargado, pero no se pudieron marcar como leídas; seguirán apareciendo como nuevas.
        </div>
      )}
      {!loading && !loadError && notifs.length === 0 && <Empty icon="alert" text="Sin notificaciones nuevas"/>}
      {notifs.map(n => {
        const clickable = n.type === "error" || (n.link_type === "client" && n.link_id);
        return (
          <div key={n.id} onClick={() => handleClick(n)}
            role={clickable ? "button" : undefined} tabIndex={clickable ? 0 : undefined}
            onKeyDown={clickable ? e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleClick(n); } } : undefined}
            style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 10, display: "flex", gap: 12, alignItems: "flex-start", cursor: clickable ? "pointer" : "default" }}>
            <div style={{ fontSize: 24, flexShrink: 0 }}>{iconFor(n.type)}</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 2 }}>{n.title}</div>
              <div style={{ fontSize: 13, color: t.textSub, lineHeight: 1.5 }}>{n.body}</div>
              <div style={{ fontSize: 11, color: t.textDim, marginTop: 4 }}>{fmtTime(n.created_at)}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
};

// ─── AdminChat ────────────────────────────────────────────────────────────────
const AdminChat = () => {
  const { currentUser } = useApp();
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState(false);
  const [sending, setSending] = useState(false);
  const bottomRef = useRef(null);

  const load = async () => {
    const rows = await sb.select("admin_messages", "?order=created_at.desc&limit=100");
    if (rows) { setMessages([...rows].reverse()); setLoadErr(false); } else setLoadErr(true);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  const send = async () => {
    if (!text.trim() || sending || !currentUser) return;
    setSending(true);
    const msg = { admin_id: currentUser.id, admin_name: currentUser.name, message: text.trim() };
    const res = await sb.insert("admin_messages", msg);
    if (!res) { alert(sbErr("No se pudo enviar el mensaje")); setSending(false); return; }
    // Notify other admins
    await notifyAllAdmins(currentUser.id, "admin_chat", `${currentUser.name} en el chat`, text.trim().substring(0, 80));
    setText("");
    await load();
    setSending(false);
  };

  const fmtTime = ts => {
    try {
      const d = new Date(ts);
      return `${d.getDate()}/${d.getMonth()+1} ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`;
    } catch { return ""; }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "calc(100dvh - 140px)" }}>
      {/* Messages */}
      <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, paddingBottom: 16 }}>
        {loading && <div style={{ textAlign: "center", color: t.textSub, fontSize: 14, padding: 20, animation: "pulse 1.5s infinite" }}>Cargando mensajes...</div>}
        {!loading && loadErr && <div style={{ textAlign: "center", color: t.textSub, fontSize: 14, padding: 40 }}>No se pudieron cargar los mensajes. <button onClick={load} style={{ color: t.accent, background: "none", border: "none", cursor: "pointer", fontFamily: "inherit", fontWeight: 700 }}>Reintentar</button></div>}
        {!loading && !loadErr && messages.length === 0 && <div style={{ textAlign: "center", color: t.textSub, fontSize: 14, padding: 40 }}>Sé la primera persona en escribir 👋</div>}
        {messages.map(m => {
          const isMe = m.admin_id === currentUser.id;
          return (
            <div key={m.id} style={{ display: "flex", flexDirection: "column", alignItems: isMe ? "flex-end" : "flex-start" }}>
              {!isMe && <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, marginBottom: 3, marginLeft: 4 }}>{m.admin_name}</div>}
              <div style={{ maxWidth: "80%", background: isMe ? `linear-gradient(135deg, ${t.accent}, ${t.accentDim})` : t.bgCard, border: isMe ? "none" : `1.5px solid ${t.border}`, borderRadius: isMe ? "16px 16px 4px 16px" : "16px 16px 16px 4px", padding: "10px 14px", boxShadow: isMe ? `0 4px 14px ${t.accentGlow}` : "0 2px 8px rgba(0,0,0,0.2)" }}>
                <div style={{ fontSize: 14, color: isMe ? "white" : t.text, lineHeight: 1.5, wordBreak: "break-word", whiteSpace: "pre-wrap" }}>{m.message}</div>
              </div>
              <div style={{ fontSize: 10, color: t.textDim, marginTop: 3, marginLeft: 4, marginRight: 4 }}>{fmtTime(m.created_at)}</div>
            </div>
          );
        })}
        <div ref={bottomRef}/>
      </div>

      {/* Input */}
      <div style={{ display: "flex", gap: 10, paddingTop: 12, paddingBottom: "env(safe-area-inset-bottom, 0px)", borderTop: `1px solid ${t.border}` }}>
        <input value={text} onChange={e => setText(e.target.value)} aria-label="Escribe un mensaje"
          onKeyDown={e => e.key === "Enter" && !e.shiftKey && send()}
          placeholder="Escribe un mensaje..."
          style={{ flex: 1, minWidth: 0, background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "12px 16px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none" }}
          onFocus={e => e.target.style.borderColor = t.accent}
          onBlur={e => e.target.style.borderColor = t.border}
        />
        <button onClick={send} disabled={sending || !text.trim()} aria-label="Enviar mensaje"
          style={{ background: `linear-gradient(135deg, ${t.accent}, ${t.accentDim})`, border: "none", borderRadius: 12, width: 48, height: 48, display: "flex", alignItems: "center", justifyContent: "center", cursor: text.trim() ? "pointer" : "not-allowed", opacity: text.trim() ? 1 : 0.4, flexShrink: 0, fontSize: 20 }}>
          ➤
        </button>
      </div>
    </div>
  );
};

// ─── AdminChangelog ───────────────────────────────────────────────────────────
// ─── AdminChangelog ───────────────────────────────────────────────────────────
const AdminChangelog = ({ onBack }) => {
  const { currentUser } = useApp();
  const isSuperAdmin = currentUser?.role === "superadmin";
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [newVersion, setNewVersion] = useState(APP_VERSION);
  const [newChanges, setNewChanges] = useState("");
  const [saving, setSaving] = useState(false);

  const [loadError, setLoadError] = useState(false);
  const load = async () => {
    setLoading(true);
    const rows = await sb.selectAll("changelog", "?order=created_at.desc,id");
    if (!Array.isArray(rows)) { setLoadError(true); setLoading(false); return; }
    setLoadError(false);
    setEntries(rows);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const addEntry = async () => {
    if (!newChanges.trim()) return;
    setSaving(true);
    const now = new Date();
    const months = ["Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic"];
    const date = `${months[now.getMonth()]} ${now.getFullYear()}`;
    const res = await sb.insert("changelog", { version: newVersion, date, changes: newChanges.trim() });
    if (!res) { setSaving(false); return alert(sbErr("No se pudo publicar la actualización")); }
    // Notify all admins
    await notifyAllAdmins(currentUser.id, "changelog",
      `📋 Nueva actualización v${newVersion}`,
      newChanges.trim().substring(0, 100)
    );
    setNewChanges(""); setShowAdd(false);
    await load();
    setSaving(false);
  };

  return (
    <div>
      <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
        <Icon n="back" s={16}/> Volver
      </button>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
        <div style={{ fontSize: 20, fontWeight: 900, color: t.text }}>Historial de actualizaciones</div>
        {isSuperAdmin && (
          <button onClick={() => setShowAdd(s => !s)}
            style={{ background: t.accentAlpha, border:`1.5px solid rgba(229,140,196,0.3)`, borderRadius:10, padding:"7px 14px", cursor:"pointer", color:t.accent, fontSize:12, fontWeight:700, fontFamily:"inherit" }}>
            {showAdd ? "Cancelar" : "+ Añadir"}
          </button>
        )}
      </div>
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 20 }}>Todos los cambios de Glute Factoryy</div>

      {/* Add new entry — superadmin only */}
      {showAdd && (
        <Card accent style={{ marginBottom: 20 }}>
          <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 14 }}>NUEVA ACTUALIZACIÓN</div>
          <Field label="VERSIÓN" value={newVersion} onChange={setNewVersion}/>
          <Field label="CAMBIOS" value={newChanges} onChange={setNewChanges} multiline rows={3} placeholder="Describe los cambios de esta versión..."/>
          <Btn onClick={addEntry} disabled={saving || !newChanges.trim()} size="sm">
            {saving ? "Guardando..." : "Publicar actualización"}
          </Btn>
        </Card>
      )}

      {loading && <div style={{ textAlign:"center", color:t.textSub, padding:40, animation:"pulse 1.5s infinite" }}>Cargando...</div>}
      {!loading && loadError && <LoadErrorBox text="No se pudo cargar el historial de actualizaciones." onRetry={load}/>}
      {!loading && !loadError && entries.length === 0 && <Empty icon="notes" text="Aún no hay actualizaciones registradas"/>}
      {!loading && entries.map((item, i) => (
        <div key={item.id} style={{ display: "flex", gap: 14, marginBottom: 16 }}>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: i === 0 ? `linear-gradient(135deg, ${t.accent}, ${t.accentDim})` : t.bgCard, border: `1.5px solid ${i === 0 ? "rgba(229,140,196,0.4)" : t.border}`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <span style={{ fontSize: 9, fontWeight: 800, color: i === 0 ? "white" : t.textSub }}>v{item.version}</span>
            </div>
            {i < entries.length - 1 && <div style={{ width: 1, flex: 1, background: t.border, marginTop: 6 }}/>}
          </div>
          <div style={{ flex: 1, paddingBottom: 16 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4 }}>
              <span style={{ fontSize: 14, fontWeight: 800, color: i === 0 ? t.accent : t.text }}>v{item.version}</span>
              {i === 0 && <Pill color="accent">Actual</Pill>}
              <span style={{ fontSize: 11, color: t.textDim }}>{item.date}</span>
            </div>
            <div style={{ fontSize: 13, color: t.textSub, lineHeight: 1.6 }}>{item.changes}</div>
          </div>
        </div>
      ))}
    </div>
  );
};

// ─── AdminOnboarding — first login password change ────────────────────────────
const AdminOnboarding = ({ onDone }) => {
  const { currentUser, setCurrentUser, db, setDb } = useApp();
  const [newPass, setNewPass] = useState("");
  const [newPass2, setNewPass2] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!newPass) { setErr("Introduce una contraseña"); return; }
    if (!newPass2) { setErr("Repite la contraseña"); return; }
    if (newPass !== newPass2) { setErr("Las contraseñas no coinciden"); return; }
    if (newPass.length < 6) { setErr("Mínimo 6 caracteres"); return; }
    setSaving(true);
    // Patch SOLO de la contraseña y condicional a que siga sin cambiar
    // (si otro admin la reseteó/cambió mientras tanto, no pisarla).
    const res = await sb.patch("admins",
      `id=eq.${encodeURIComponent(currentUser.id)}&password_changed=eq.false`,
      { password: newPass, password_changed: true });
    if (!res) { setSaving(false); setErr(sbErr("No se pudo guardar la contraseña. Si ya se cambió en otro sitio, cierra sesión y vuelve a entrar.")); return; }
    const updated = { ...currentUser, passwordChanged: true };
    delete updated.password;
    persistCurrentUser(updated);
    setCurrentUser(prev => ({ ...prev, passwordChanged: true }));
    updateRemembered(currentUser.email);
    setDb(p => ({ ...p, users: p.users.map(u => u.id === currentUser.id ? { ...u, passwordChanged: true } : u) }));
    setSaving(false);
    onDone();
  };

  return (
    <div style={{ minHeight: "100vh", background: t.bg, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "24px 20px" }}>
      <div style={{ width: "100%", maxWidth: 380 }}>
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          <div style={{ fontSize: 28, fontWeight: 900, color: t.text, letterSpacing: "-0.03em", marginBottom: 8 }}>
            ¡Hola, {currentUser.name}! 👋
          </div>
          <div style={{ fontSize: 15, color: t.textSub, lineHeight: 1.6 }}>
            Es tu primera vez. Elige una contraseña personal para acceder en el futuro.
          </div>
        </div>
        <Card accent style={{ padding: "28px 24px" }}>
          <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 16 }}>ELIGE TU CONTRASEÑA</div>
          <Field label="NUEVA CONTRASEÑA" value={newPass} onChange={setNewPass} type="password" placeholder="Mínimo 6 caracteres"/>
          <Field label="REPETIR CONTRASEÑA" value={newPass2} onChange={setNewPass2} type="password" placeholder="Repite la contraseña"/>
          {err && <div style={{ color: t.danger, fontSize: 13, marginBottom: 12 }}>{err}</div>}
          <Btn onClick={save} disabled={saving} full>
            {saving ? "Guardando..." : "Continuar →"}
          </Btn>
        </Card>
      </div>
    </div>
  );
};

const AdminApp = () => {
  const { db, setDb, logout, syncing, loadFromSupabase, currentUser } = useApp();
  const [view, setView] = useState("list");
  const [selId, setSelId] = useState(null);
  const [q, setQ] = useState("");
  const [onboarded, setOnboarded] = useState(false);
  const [unreadNotifs, setUnreadNotifs] = useState(0);
  const [prefilledRequest, setPrefilledRequest] = useState(null);

  // Load unread notification count
  useEffect(() => {
    if (!currentUser) return;
    const load = async () => {
      try {
        const notifs = await sb.select("admin_notifications",
          `?admin_id=eq.${currentUser.id}&read=eq.false`);
        setUnreadNotifs(notifs?.length || 0);
      } catch {}
    };
    load();
    const interval = setInterval(load, 30000); // check every 30s
    return () => clearInterval(interval);
  }, [currentUser?.id]);

  const isSuperAdmin = currentUser?.role === "superadmin";

  // Show onboarding if admin hasn't changed password yet (except Pol/superadmin)
  const needsOnboarding = currentUser?.role === "admin" && !currentUser?.passwordChanged && !onboarded;
  if (needsOnboarding) return <AdminOnboarding onDone={() => setOnboarded(true)}/>;

  const filtered = db.clients.filter(c => (c.name || "").toLowerCase().includes(q.toLowerCase()) || (c.email||"").toLowerCase().includes(q.toLowerCase()));
  const sel = db.clients.find(c => c.id === selId);

  const del = async id => {
    if (!confirm("¿Eliminar a esta clienta? Se borrarán también sus reportes, pagos, mensajes, dieta, rutina y fotos. Esta acción no se puede deshacer.")) return;
    // Orden seguro: 1) desvincular referencias sueltas, 2) datos asociados,
    // 3) archivos, 4) la ficha al final. Si algo falla a mitad se avisa de
    // que ya se borro y de que queda; reintentar es seguro (allowZero).
    const done = [];
    const fail = (what) => {
      alert(`⚠️ Borrado incompleto.\n\nYa se limpió: ${done.length ? done.join(", ") : "nada"}.\nFalló: ${what}.\nLa ficha de la clienta sigue existiendo. Revisa la conexión y vuelve a intentarlo; lo ya borrado no se duplicará.`);
    };

    // 1) Referencias sueltas: link_id/client_id son text sin FK, se ponen a null
    if (!await sbPatchWhere("admin_notifications", `link_id=eq.${encodeURIComponent(id)}`, { link_id: null, link_type: null }, { allowZero: true })) {
      return fail("desvincular sus notificaciones de admin");
    }
    done.push("notificaciones desvinculadas");
    if (!await sbPatchWhere("access_requests", `client_id=eq.${encodeURIComponent(id)}`, { client_id: null }, { allowZero: true })) {
      return fail("desvincular su solicitud de acceso");
    }
    done.push("solicitud de acceso desvinculada");

    // 2) Datos asociados (que no haya filas no es error)
    const tables = [
      ["checkins", "reportes"], ["client_messages", "mensajes"], ["payment_history", "pagos"],
      ["payment_notifications_sent", "avisos de pago"], ["client_subscriptions", "suscripción"],
      ["client_questionnaires", "cuestionario"], ["coach_notes", "notas del coach"],
      ["weight_entries", "pesos"], ["client_data", "dieta/rutina"],
    ];
    for (const [table, label] of tables) {
      const okT = await sbRemoveWhere(table, `client_id=eq.${encodeURIComponent(id)}`, { allowZero: true });
      if (!okT) return fail(`borrar ${label}`);
      done.push(label);
    }

    // 3) Archivos de Storage
    const storageOk = await deleteClientStorage(id);
    if (!storageOk) return fail("borrar sus archivos (dieta/rutina/fotos)");
    done.push("archivos");

    // 4) La ficha, lo ultimo
    const ok = await sb.remove("clients", "id", id);
    if (!ok) {
      alert(`⚠️ Se borraron sus datos (${done.join(", ")}), pero no se pudo borrar su ficha. La clienta sigue apareciendo sin datos: vuelve a intentar eliminarla.`);
      return;
    }
    setDb(p => {
      const next = { ...p };
      next.clients = p.clients.filter(c => c.id !== id);
      next.users = p.users.filter(u => u.clientId !== id);
      const { [id]: _wh, ...restWH } = p.weightHistory;
      const { [id]: _rt, ...restRT } = p.routines;
      const { [id]: _dt, ...restDT } = p.diets;
      const { [id]: _cn, ...restCN } = p.coachNotes;
      const { [id]: _ci, ...restCI } = (p.checkins || {});
      next.weightHistory = restWH; next.routines = restRT;
      next.diets = restDT; next.coachNotes = restCN; next.checkins = restCI;
      return next;
    });
    setSelId(null);
    setView("list");
  };

  const viewTitle = () => {
    if (view === "list") return "Panel Admin";
    if (view === "new") return "Nueva clienta";
    if (view === "settings") return "Ajustes";
    if (view === "admins") return "Administradores";
    if (view === "chat") return "💬 Chat Admin";
    if (view === "changelog") return "📋 Actualizaciones";
    if (view === "notifications") return "🔔 Notificaciones";
    if (view === "foods") return "🍽️ Alimentos";
    if (view === "basediets") return "🍴 Dietas base";
    if (view === "errors") return "🐛 Errores";
    if (view === "exercises") return "💪 Ejercicios";
    if (view === "routinetpls") return "📋 Plantillas de rutinas";
    if (view === "library") return "📚 Biblioteca";
    if (view === "payments") return "💰 Pagos";
    if (view === "requests") return "📩 Solicitudes";
    if (view === "paysummary") return "📊 Resumen de pagos";
    if (view === "paysettings") return "💼 Configuración de pagos";
    return sel?.name;
  };

  // La flecha del encabezado vuelve a la vista padre, no siempre a la lista
  const parentView = {
    detail: "list", new: "list", requests: "list", payments: "list", library: "list",
    errors: "list", notifications: "list", chat: "list", settings: "list",
    paysummary: "payments",
    paysettings: "settings", admins: "settings", changelog: "settings",
    foods: "library", basediets: "library", exercises: "library", routinetpls: "library",
  }[view] || "list";
  useEffect(() => { window.scrollTo(0, 0); }, [view]);

  return (
    <div style={{ minHeight: "100vh", background: t.bg, maxWidth: 520, margin: "0 auto" }}>
      <div style={{ padding: "calc(env(safe-area-inset-top, 0px) + 16px) 16px 18px", background: `linear-gradient(180deg, rgba(229,140,196,0.08) 0%, transparent 100%)`, borderBottom: `1px solid ${t.border}` }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
            {view !== "list" && (
              <button onClick={() => setView(parentView)} aria-label="Volver" style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 10, minWidth: 44, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.textSub, marginRight: 4, flexShrink: 0 }}>
                <Icon n="back" s={17}/>
              </button>
            )}
            <div style={{ minWidth: 0 }}>
              {view === "list" && <div style={{ fontSize: 12, color: t.textSub, fontWeight: 600, letterSpacing: "0.04em", marginBottom: 2 }}><GFLogo size="sm" /></div>}
              <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.03em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>{viewTitle()}</div>
            </div>
          </div>
          <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
            <button onClick={() => loadFromSupabase()} disabled={syncing} aria-label="Actualizar datos"
              style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 12, width: 42, height: 42, display: "flex", alignItems: "center", justifyContent: "center", cursor: syncing ? "default" : "pointer", color: syncing ? t.accent : t.textSub, fontSize: 16 }}>
              ↻
            </button>
            <button onClick={() => setView("notifications")} aria-label="Notificaciones"
              style={{ background: view==="notifications"?t.accentAlpha:t.bgElevated, border: `1px solid ${view==="notifications"?"rgba(229,140,196,0.3)":t.border}`, borderRadius: 12, width: 42, height: 42, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: view==="notifications"?t.accent:t.textSub, fontSize: 18, position: "relative" }}>
              🔔
              {unreadNotifs > 0 && (
                <div style={{ position: "absolute", top: -4, right: -4, background: "#e05a5a", borderRadius: 20, minWidth: 18, height: 18, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 4px", fontSize: 10, fontWeight: 800, color: "white", border: `2px solid ${t.bg}` }}>
                  {unreadNotifs > 9 ? "9+" : unreadNotifs}
                </div>
              )}
            </button>
            <button onClick={() => setView("chat")} aria-label="Chat de administradores"
              style={{ background: view==="chat"?t.accentAlpha:t.bgElevated, border: `1px solid ${view==="chat"?"rgba(229,140,196,0.3)":t.border}`, borderRadius: 12, width: 42, height: 42, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: view==="chat"?t.accent:t.textSub, fontSize: 18 }}>
              💬
            </button>
            <button onClick={() => setView("settings")} aria-label="Ajustes"
              style={{ background: view==="settings"?t.accentAlpha:t.bgElevated, border: `1px solid ${view==="settings"?"rgba(229,140,196,0.3)":t.border}`, borderRadius: 12, width: 42, height: 42, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: view==="settings"?t.accent:t.textSub, fontSize: 18 }}>
              ⚙️
            </button>
            <button onClick={logout} aria-label="Cerrar sesión" title="Cerrar sesión" style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 12, width: 42, height: 42, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.textSub }}>
              <Icon n="logout" s={17}/>
            </button>
          </div>
        </div>
      </div>

      <div style={{ padding: "16px 16px 40px" }} className="fade-up">
        {view === "list"      && <AList clients={filtered} q={q} setQ={setQ} db={db} onSel={id=>{setSelId(id);setView("detail");}} onNew={()=>setView("new")} onDel={del} onLibrary={()=>setView("library")} onErrors={()=>setView("errors")} onPayments={()=>setView("payments")} onRequests={()=>setView("requests")}/>}
        {view === "requests"  && <AdminRequests onBack={() => setView("list")} onCreateClient={(req) => { setPrefilledRequest(req); setView("new"); }}/>}
        {view === "payments"  && <AdminPayments onBack={() => setView("list")} db={db} onSelClient={(id) => { setSelId(id); setView("detail"); }} onSummary={() => setView("paysummary")}/>}
        {view === "paysummary" && <AdminPaymentSummary onBack={() => setView("payments")} db={db}/>}
        {view === "detail"    && (sel
          ? <ADetail client={sel} db={db} setDb={setDb} onDel={()=>del(sel.id)}/>
          : <div style={{ textAlign: "center", padding: 40, color: t.textSub, fontSize: 14 }}>Esta clienta ya no existe. <button onClick={() => setView("list")} style={{ background: "none", border: "none", color: t.accent, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", fontSize: 14, minHeight: 40 }}>Volver a la lista</button></div>)}
        {view === "new"       && <ANewClient db={db} setDb={setDb} prefilled={prefilledRequest} onDone={()=>{ setPrefilledRequest(null); setView("list"); }}/>}
        {view === "settings"  && <AdminSettings onBack={() => setView("list")} onChangelog={() => setView("changelog")} onAdmins={() => setView("admins")} onPaymentSettings={() => setView("paysettings")} isSuperAdmin={isSuperAdmin}/>}
        {view === "paysettings" && isSuperAdmin && <AdminPaymentSettings onBack={() => setView("settings")}/>}
        {view === "library"   && <AdminLibrary onBack={() => setView("list")} onRoutineTpls={() => setView("routinetpls")} onExercises={() => setView("exercises")} onBaseDiets={() => setView("basediets")} onFoods={() => setView("foods")}/>}
        {view === "admins"    && isSuperAdmin && <AdminManagement onBack={() => setView("settings")}/>}
        {view === "chat"      && <AdminChat/>}
        {view === "changelog" && <AdminChangelog onBack={() => setView("settings")}/>}
        {view === "notifications" && <AdminNotifications onBack={() => setView("list")} onSel={(clientId) => { setSelId(clientId); setView("detail"); }} onGoToErrors={() => setView("errors")} onRead={(n) => setUnreadNotifs(prev => Math.max(0, prev - n))}/>}
        {view === "foods"     && <AdminFoods onBack={() => setView("library")}/>}
        {view === "basediets" && <AdminBaseDiets onBack={() => setView("library")}/>}
        {view === "errors"    && <AdminErrors onBack={() => setView("list")}/>}
        {view === "exercises" && <AdminExercises onBack={() => setView("library")}/>}
        {view === "routinetpls" && <AdminRoutineTemplates onBack={() => setView("library")} db={db} setDb={setDb}/>}
      </div>
    </div>
  );
};

const AList = ({ clients, q, setQ, db, onSel, onNew, onDel, onLibrary, onErrors, onPayments, onRequests }) => {
  const { currentUser, subscriptions } = useApp();
  const [filter, setFilter] = useState("all");
  const [unreadCounts, setUnreadCounts] = useState({});
  const [errorCount, setErrorCount] = useState(null); // null = aún no se sabe
  const [pendingRequests, setPendingRequests] = useState(null);
  const [countersError, setCountersError] = useState(false);

  const loadCounters = async () => {
    let failed = false;
    const [errRows, reqRows, adminRows] = await Promise.all([
      sb.selectAll("error_logs", "?resolved=eq.false&select=id"),
      sb.selectAll("access_requests", "?status=eq.pending&select=id"),
      sb.select("admins", `?id=eq.${encodeURIComponent(currentUser.id)}&select=last_read`),
    ]);
    if (Array.isArray(errRows)) setErrorCount(errRows.length); else failed = true;
    if (Array.isArray(reqRows)) setPendingRequests(reqRows.length); else failed = true;
    if (Array.isArray(adminRows)) {
      const lastRead = adminRows[0]?.last_read || {};
      // Solo mensajes de clientas y solo las columnas necesarias, paginado
      const msgs = await sb.selectAll("client_messages", "?sender_role=eq.client&select=client_id,created_at&order=created_at,id");
      if (Array.isArray(msgs)) {
        const counts = {};
        msgs.forEach(m => {
          const lr = lastRead[m.client_id] ? new Date(lastRead[m.client_id]) : new Date(0);
          if (new Date(m.created_at) > lr) counts[m.client_id] = (counts[m.client_id] || 0) + 1;
        });
        setUnreadCounts(counts);
      } else failed = true;
    } else failed = true;
    setCountersError(failed);
  };

  useEffect(() => { loadCounters(); }, [currentUser.id]);

  // Always check last week — checkins are done on Sundays
  const relevantWeekKey = getCalWeekKey(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));

  const filtered = clients
    .filter(c => {
      const hasCheckin = !!(db.checkins?.[c.id]?.[relevantWeekKey]);
      if (filter === "done") return hasCheckin;
      if (filter === "pending") return !hasCheckin;
      if (filter === "active") return c.status === "active";
      if (filter === "inactive") return c.status !== "active";
      return true;
    })
    .sort((a, b) => {
      if (filter === "az") return String(a.name || "").localeCompare(String(b.name || ""), "es");
      if (filter === "done" || filter === "pending") {
        const aHas = !!(db.checkins?.[a.id]?.[relevantWeekKey]);
        const bHas = !!(db.checkins?.[b.id]?.[relevantWeekKey]);
        return bHas - aHas;
      }
      return 0;
    });

  return (
  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
    {/* Stats */}
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
      {[{l:"Clientas",v:db.clients.length},{l:"Activas",v:db.clients.filter(c=>c.status==="active").length},{l:"Con Rutina",v:Object.keys(db.routines).length}].map(s=>(
        <Card key={s.l} accent={s.l==="Activas"} style={{ padding: "14px 12px", textAlign: "center" }}>
          <div style={{ fontSize: 26, fontWeight: 900, color: t.text, letterSpacing: "-0.03em" }}>{s.v}</div>
          <div style={{ fontSize: 11, color: t.textSub, marginTop: 4, fontWeight: 600 }}>{s.l}</div>
        </Card>
      ))}
    </div>

    {countersError && <LoadErrorBox text="No se pudieron cargar algunos contadores (errores, solicitudes o mensajes sin leer). No des por hecho que están a cero." onRetry={loadCounters}/>}

    {/* Search + add */}
    <div style={{ display: "flex", gap: 10 }}>
      <div style={{ flex: 1, position: "relative" }}>
        <div style={{ position: "absolute", left: 13, top: "50%", transform: "translateY(-50%)", color: t.textDim }}><Icon n="search" s={16}/></div>
        <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Buscar clienta..." aria-label="Buscar clienta"
          style={{ width: "100%", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "13px 14px 13px 40px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}
          onFocus={e=>e.target.style.borderColor=t.accent} onBlur={e=>e.target.style.borderColor=t.border}
        />
      </div>
      <Btn onClick={onNew} aria-label="Nueva clienta" style={{ paddingLeft: 16, paddingRight: 16 }}><Icon n="plus" s={18}/></Btn>
    </div>

    {/* Single filter row */}
    <div style={{ overflowX: "auto", display: "flex", gap: 8, paddingBottom: 2, scrollbarWidth: "none" }}>
      {[["all","Todas"],["done","✅ Check-in"],["pending","⏳ Pendientes"],["active","🟢 Activas"],["inactive","⚫ Inactivas"],["az","A-Z"]].map(([val, lbl]) => (
        <button key={val} onClick={() => setFilter(val)}
          style={{ background: filter===val ? t.accentAlpha : t.bgCard, border: `1.5px solid ${filter===val ? "rgba(229,140,196,0.3)" : t.border}`, borderRadius: 10, padding: "8px 14px", color: filter===val ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap", transition: "all 0.15s", flexShrink: 0 }}>
          {lbl}
        </button>
      ))}
    </div>

    {/* 4 main entry buttons: 2x2 grid */}
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
      <button onClick={onLibrary}
        style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 11, padding: "10px 8px", display: "flex", alignItems: "center", gap: 10, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
        <div style={{ fontSize: 20, flexShrink: 0 }}>📚</div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: t.text }}>Biblioteca</div>
          <div style={{ fontSize: 9, color: t.textSub, marginTop: 1 }}>Rutinas · Dietas</div>
        </div>
      </button>

      <button onClick={onPayments}
        style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 11, padding: "10px 8px", display: "flex", alignItems: "center", gap: 10, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
        <div style={{ fontSize: 20, flexShrink: 0 }}>💰</div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: t.text }}>Pagos</div>
          <div style={{ fontSize: 9, color: t.textSub, marginTop: 1 }}>Suscripciones</div>
        </div>
      </button>

      <button onClick={onRequests}
        style={{ background: t.bgCard, border: `1.5px solid ${pendingRequests > 0 ? "rgba(240,160,48,0.35)" : t.border}`, borderRadius: 11, padding: "10px 8px", display: "flex", alignItems: "center", gap: 10, cursor: "pointer", fontFamily: "inherit", textAlign: "left", position: "relative" }}>
        <div style={{ fontSize: 20, flexShrink: 0, position: "relative" }}>
          📩
          {pendingRequests > 0 && (
            <div style={{ position: "absolute", top: -4, right: -8, background: "#f0a030", color: "white", borderRadius: 10, minWidth: 16, height: 16, fontSize: 9, fontWeight: 900, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 4px", border: `2px solid ${t.bgCard}` }}>
              {pendingRequests > 99 ? "99+" : pendingRequests}
            </div>
          )}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: t.text }}>Solicitudes</div>
          <div style={{ fontSize: 9, color: pendingRequests > 0 ? "#f0a030" : t.textSub, marginTop: 1 }}>
            {pendingRequests === null ? "Comprobando…" : pendingRequests > 0 ? `${pendingRequests} pendiente${pendingRequests !== 1 ? "s" : ""}` : "Acceso a la app"}
          </div>
        </div>
      </button>

      <button onClick={onErrors}
        style={{ background: t.bgCard, border: `1.5px solid ${errorCount > 0 ? "rgba(224,90,90,0.35)" : t.border}`, borderRadius: 11, padding: "10px 8px", display: "flex", alignItems: "center", gap: 10, cursor: "pointer", fontFamily: "inherit", textAlign: "left", position: "relative" }}>
        <div style={{ fontSize: 20, flexShrink: 0, position: "relative" }}>
          🐛
          {errorCount > 0 && (
            <div style={{ position: "absolute", top: -4, right: -8, background: t.danger, color: "white", borderRadius: 10, minWidth: 16, height: 16, fontSize: 9, fontWeight: 900, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 4px", border: `2px solid ${t.bgCard}` }}>
              {errorCount > 99 ? "99+" : errorCount}
            </div>
          )}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: t.text }}>Errores</div>
          <div style={{ fontSize: 9, color: errorCount > 0 ? t.danger : t.textSub, marginTop: 1 }}>
            {errorCount === null ? "Comprobando…" : errorCount > 0 ? `${errorCount} sin resolver` : "Todo OK"}
          </div>
        </div>
      </button>
    </div>

    {/* List */}
    {filtered.length === 0 && <Empty icon="users" text={filter==="done" ? "Ninguna clienta ha hecho check-in esta semana" : filter==="pending" ? "Todas las clientas han hecho check-in 🎉" : "Sin clientas"}/>}
    {filtered.map(c => {
      const lastW = (db.weightHistory[c.id]||[]).slice(-1)[0];
      const hasCheckin = !!(db.checkins?.[c.id]?.[relevantWeekKey]);
      const unread = unreadCounts[c.id] || 0;
      // Calculate streak
      const clientCheckins = db.checkins?.[c.id] || {};
      const allDoneKeys = Object.keys(clientCheckins).filter(k => clientCheckins[k]).sort();
      let streak = 0;
      if (allDoneKeys.length) {
        const mondays = allDoneKeys.map(k => mondayOfWeekKey(k).getTime());
        // La racha solo sigue viva si el último check-in es de la semana
        // relevante (la pasada) o de esta; y cuenta semanas CONSECUTIVAS.
        if (mondays[mondays.length - 1] >= mondayOfWeekKey(relevantWeekKey).getTime()) {
          streak = 1;
          for (let i = mondays.length - 1; i > 0; i--) {
            const diffDays = Math.round((mondays[i] - mondays[i - 1]) / 86400000);
            if (diffDays === 7) streak++;
            else break;
          }
        }
      }

      // Payment subscription status
      const sub = (subscriptions || []).find(s => s.client_id === c.id);
      const subStatus = getSubStatus(sub);
      const cardBorderLeft = subStatus.status === "overdue" ? `4px solid ${subStatus.color}` :
                              subStatus.status === "warning" ? `4px solid ${subStatus.color}` :
                              undefined;

      return (
        <Card key={c.id} onClick={() => onSel(c.id)} style={{ padding: "10px 12px", marginBottom: 6, ...(cardBorderLeft ? { borderLeft: cardBorderLeft } : {}) }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ position: "relative" }}>
              <Av initials={c.avatar} size={38}/>
              <div style={{ position: "absolute", bottom: -2, right: -2, width: 13, height: 13, borderRadius: "50%", background: hasCheckin ? t.accent : t.bgElevated, border: `2px solid ${t.bg}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 7 }}>
                {hasCheckin ? "✓" : ""}
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0, flex: 1 }}>
                  {subStatus.status === "overdue" && <span style={{ fontSize: 11, flexShrink: 0 }}>⚠️</span>}
                  <div style={{ fontSize: 13, fontWeight: 800, color: t.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                  {unread > 0 && (
                    <div style={{ background: "#e05a5a", borderRadius: 20, minWidth: 17, height: 17, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 5px", fontSize: 10, fontWeight: 800, color: "white" }}>
                      {unread > 99 ? "99+" : unread}
                    </div>
                  )}
                  <span style={{ fontSize: 14 }}>{hasCheckin ? "✅" : "⏳"}</span>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2, flexWrap: "wrap" }}>
                <span style={{ fontSize: 11, color: t.textDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "60%" }}>
                  {c.goal || c.email}{lastW ? ` · ${lastW.weight}kg` : ""}
                </span>
                {streak >= 2 && (
                  <span style={{ fontSize: 10, fontWeight: 700, color: "#f0a030" }}>
                    🔥 {streak}sem
                  </span>
                )}
                {(subStatus.status === "overdue" || subStatus.status === "warning") && (
                  <span style={{ fontSize: 9, fontWeight: 700, color: subStatus.color, background: `${subStatus.color}22`, padding: "1px 5px", borderRadius: 4 }}>
                    💰 {subStatus.label}
                  </span>
                )}
              </div>
            </div>
          </div>
        </Card>
      );
    })}
  </div>
  );
};

const ADetail = ({ client, db, setDb, onDel }) => {
  const [tab, setTab] = useState("profile");
  const baseTabs = [
    { id: "profile", label: "Perfil" },
    { id: "routine", label: "Rutina", hideForService: "nutrition" },
    { id: "diet",    label: "Dieta",  hideForService: "training" },
    { id: "weight",  label: "Peso" },
    { id: "notes",   label: "Notas" },
    { id: "tracking", label: "Seguimiento" },
    { id: "chat",    label: "Chat 💬" },
    { id: "questionnaire", label: "📋 Cuestionario" },
  ];
  const visibleTabs = baseTabs.filter(t2 => t2.hideForService !== client.service_type);
  useEffect(() => { setTab("profile"); }, [client.id]);
  useEffect(() => { if (!visibleTabs.some(t2 => t2.id === tab)) setTab("profile"); }, [client.service_type]);

  return (
    <div>
      {/* Client card */}
      <Card accent style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 14 }}>
          <Av initials={client.avatar} size={56}/>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 18, fontWeight: 900, color: t.text, letterSpacing: "-0.02em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{client.name}</div>
            <div style={{ fontSize: 13, color: t.textSub, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{client.email}</div>
            <div style={{ fontSize: 13, color: t.textSub, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{client.phone}</div>
          </div>
          <button onClick={onDel} aria-label="Eliminar clienta" style={{ background: t.dangerAlpha, border: `1px solid rgba(224,90,90,0.2)`, borderRadius: 10, minWidth: 44, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.danger, flexShrink: 0 }}>
            <Icon n="trash" s={15}/>
          </button>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
          <Pill color={client.status === "active" ? "accent" : "danger"}>{client.status === "active" ? "Activa" : "Inactiva"}</Pill>
          {client.age > 0 && <Pill>{client.age} años</Pill>}
          {client.height > 0 && <Pill>{client.height} cm</Pill>}
          {(db.weightHistory[client.id]||[]).slice(-1)[0] && <Pill>{(db.weightHistory[client.id]||[]).slice(-1)[0].weight} kg</Pill>}
        </div>
        {/* Service */}
        <div style={{ borderTop: `1px solid ${t.border}`, paddingTop: 10, display: "flex", gap: 10, flexWrap: "wrap", fontSize: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <span style={{ color: t.textDim, fontWeight: 700, fontSize: 10, letterSpacing: "0.05em" }}>SERVICIO</span>
            <span style={{ color: t.text, fontWeight: 700 }}>{SERVICE_LABELS[client.service_type || "full"]}</span>
          </div>
        </div>
      </Card>

      {/* Tab scroll */}
      <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 4, marginBottom: 16, scrollbarWidth: "none", msOverflowStyle: "none" }}>
        {visibleTabs.map(t2 => (
          <button key={t2.id} onClick={()=>setTab(t2.id)}
            style={{ background: tab===t2.id?t.accentAlpha:t.bgCard, border: `1.5px solid ${tab===t2.id?"rgba(229,140,196,0.3)":t.border}`, borderRadius: 10, padding: "9px 16px", color: tab===t2.id?t.accent:t.textSub, fontSize: 13, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", fontFamily: "inherit", transition: "all 0.15s", flexShrink: 0 }}>
            {t2.label}
          </button>
        ))}
      </div>

      {tab==="profile"  && <AEditProfile client={client} db={db} setDb={setDb}/>}
      {tab==="routine"  && <AEditRoutine client={client} routine={db.routines[client.id]} db={db} setDb={setDb}/>}
      {tab==="diet"     && <AEditDiet    client={client} diet={db.diets[client.id]}       db={db} setDb={setDb}/>}
      {tab==="weight"   && <AWeightTab   client={client} weights={db.weightHistory[client.id]||[]} db={db} setDb={setDb}/>}
      {tab==="notes"    && <ANotesTab    client={client} notes={db.coachNotes[client.id]||[]}     db={db} setDb={setDb}/>}
      {tab==="tracking" && <ATrackingTab client={client} db={db}/>}
      {tab==="chat"     && <ClientChat client={client} isAdmin={true}/>}
      {tab==="questionnaire" && <AQuestionnaireTab client={client}/>}
    </div>
  );
};

// ─── AQuestionnaireTab — shows client questionnaire answers to admin ─────────
const AQuestionnaireTab = ({ client }) => {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const rows = await sb.select("client_questionnaires", `?client_id=eq.${encodeURIComponent(client.id)}`);
        if (!rows) setLoadError(true);
        else if (rows.length > 0) setData(rows[0]);
      } catch (e) {
        console.error("[AQuestionnaireTab] Error:", e);
      }
      setLoading(false);
    })();
  }, [client.id]);

  if (loading) return <div style={{ textAlign: "center", color: t.textSub, padding: 40, animation: "pulse 1.5s infinite" }}>Cargando...</div>;

  if (loadError) return <Empty icon="alert" text="No se pudo cargar el cuestionario. Recarga la app e inténtalo de nuevo."/>;
  if (!data) return (
    <Empty icon="notes" text="La clienta aún no ha rellenado el cuestionario inicial"/>
  );

  const a = (data.answers && typeof data.answers === "object" && !Array.isArray(data.answers)) ? data.answers : {};

  const Line = ({ label, value, highlight }) => (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.05em", marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 14, color: highlight ? t.accent : t.text, fontWeight: highlight ? 700 : 500, lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{(value === "" || value == null) ? <span style={{ color: t.textDim, fontWeight: 400 }}>—</span> : String(Array.isArray(value) ? value.join(", ") : value)}</div>
    </div>
  );

  const Section = ({ title, icon, children }) => (
    <Card style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 900, color: t.accent, marginBottom: 12, display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 18 }}>{icon}</span>{title}
      </div>
      {children}
    </Card>
  );

  const fmtDeadline = d => ({ "1-2m": "1-2 meses", "3-6m": "3-6 meses", "6-12m": "6-12 meses", "+1a": "+1 año" }[d] || d);
  const fmtSleep = s => ({ "<5": "menos 5h", "5-6": "5-6h", "6-7": "6-7h", "7-8": "7-8h", "8+": "más 8h" }[s] || s);
  const fmtSteps = s => ({ "<5k": "menos 5.000", "5-8k": "5.000-8.000", "8-10k": "8.000-10.000", "10k+": "más 10.000" }[s] || s);
  const fmtYN = v => v === "si" ? "Sí" : v === "no" ? "No" : v;

  const completedDate = data.completed_at ? new Date(data.completed_at) : null;
  const completedAt = completedDate && !isNaN(completedDate.getTime()) ? completedDate.toLocaleDateString("es-ES", { day: "numeric", month: "long", year: "numeric" }) : "fecha desconocida";

  const resetQuestionnaire = async () => {
    if (!confirm(`¿Eliminar el cuestionario de ${client.name}? La clienta podrá rellenarlo de nuevo desde su app.`)) return;
    try {
      const ok = await sb.remove("client_questionnaires", "client_id", client.id);
      if (!ok) return alert(sbErr("No se pudo eliminar el cuestionario"));
      setData(null);
      alert("Cuestionario eliminado. La clienta verá el banner para rellenarlo de nuevo.");
    } catch (e) {
      alert("Error al eliminar: " + e.message);
    }
  };

  return (
    <div>
      <div style={{ background: "linear-gradient(135deg, rgba(229,140,196,0.12), rgba(229,140,196,0.04))", border: "1.5px solid rgba(229,140,196,0.3)", borderRadius: 14, padding: "14px 16px", marginBottom: 16, display: "flex", alignItems: "center", gap: 12 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: t.text, marginBottom: 4 }}>📋 Cuestionario completado</div>
          <div style={{ fontSize: 12, color: t.textSub }}>Rellenado el {completedAt}</div>
        </div>
        <button onClick={resetQuestionnaire}
          style={{ background: t.dangerAlpha, border: `1px solid rgba(224,90,90,0.3)`, borderRadius: 10, padding: "8px 12px", cursor: "pointer", color: t.danger, fontSize: 11, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap" }}>
          🔄 Reset
        </button>
      </div>

      <Section title="Objetivos" icon="🎯">
        <Line label="OBJETIVO PRINCIPAL" value={a.objective} highlight/>
        <Line label="PLAZO DESEADO" value={fmtDeadline(a.deadline)}/>
      </Section>

      <Section title="Hábitos diarios" icon="⏰">
        <Line label="HORA DE DESPERTAR" value={a.wakeUp}/>
        <Line label="HORA DE ACOSTARSE" value={a.bedTime}/>
        <Line label="HORAS DE SUEÑO" value={fmtSleep(a.sleepHours)}/>
        <Line label="COMIDAS AL DÍA" value={a.mealsPerDay}/>
        <Line label="HORAS DE COMIDAS" value={a.mealTimes}/>
      </Section>

      <Section title="Entrenamiento" icon="💪">
        <Line label="¿ENTRENA ACTUALMENTE?" value={fmtYN(a.trainingNow)}/>
        {a.trainingNow === "si" && (
          <>
            <Line label="DÍAS POR SEMANA" value={a.trainingDays}/>
            <Line label="TIPO DE ENTRENAMIENTO" value={a.trainingType === "otros" ? `Otros: ${a.trainingTypeOther || "—"}` : a.trainingType}/>
          </>
        )}
        <Line label="PASOS AL DÍA" value={fmtSteps(a.steps)}/>
      </Section>

      <Section title="Alimentación actual" icon="🍽️">
        <Line label="DÍA NORMAL" value={a.typicalDay}/>
        <Line label="¿PICA ENTRE HORAS?" value={fmtYN(a.snacking)}/>
        {a.snacking === "si" && <Line label="QUÉ COME ENTRE HORAS" value={a.snackingWhat}/>}
      </Section>

      <Section title="Preferencias" icon="❤️">
        <Line label="LE GUSTAN" value={a.foodsLike}/>
        <Line label="NO LE GUSTAN" value={a.foodsDislike}/>
        <Line label="A EXCLUIR" value={a.foodsExclude}/>
      </Section>

      <Section title="Salud" icon="⚕️">
        <Line label="¿INTOLERANCIAS/ALERGIAS?" value={fmtYN(a.allergy)}/>
        {a.allergy === "si" && <Line label="DETALLES" value={a.allergyDetails} highlight/>}
        <Line label="¿PROBLEMAS DIGESTIVOS?" value={fmtYN(a.digestion)}/>
        {a.digestion === "si" && <Line label="DETALLES" value={a.digestionDetails} highlight/>}
        <Line label="¿MEDICACIÓN/PATOLOGÍA?" value={fmtYN(a.meds)}/>
        {a.meds === "si" && <Line label="DETALLES" value={a.medsDetails} highlight/>}
      </Section>

      <Section title="Historial" icon="📜">
        <Line label="¿HA HECHO DIETAS ANTES?" value={fmtYN(a.pastDiets)}/>
        {a.pastDiets === "si" && <Line label="QUÉ FUNCIONÓ Y QUÉ NO" value={a.pastDietsDetails}/>}
      </Section>

      <Section title="Contexto real" icon="💭">
        <Line label="MAYOR PROBLEMA" value={a.biggestProblem} highlight/>
        <Line label="SITUACIONES DE FALLO" value={a.failSituations}/>
      </Section>

      <Section title="Compromiso" icon="🔥">
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.05em", marginBottom: 6 }}>NIVEL DE COMPROMISO</div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ fontSize: 28, fontWeight: 900, color: t.accent, letterSpacing: "-0.03em" }}>{a.commitment || "—"}</div>
            <div style={{ fontSize: 14, color: t.textSub, fontWeight: 600 }}>/ 10</div>
          </div>
        </div>
        <Line label="NOTAS FINALES" value={a.finalNotes}/>
      </Section>
    </div>
  );
};

const SaveBtn = ({ onSave, saved }) => (
  <Btn onClick={onSave} variant={saved?"ghost":"primary"} size="sm">
    {saved ? <><Icon n="check" s={14}/> Guardado</> : <><Icon n="edit" s={14}/> Guardar</>}
  </Btn>
);

const AEditProfile = ({ client, db, setDb }) => {
  const [f, setF] = useState({...client});
  const [saved, setSaved] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [copied, setCopied] = useState(false);
  // Foto inicial del formulario: solo se parchean los campos editados aquí.
  // Rol/status/asignación/servicio NO se tocan desde este guardado (tienen
  // sus propios controles), así una copia vieja no los revierte.
  const initialRef = useRef({...client});

  useEffect(() => { setF({...client}); initialRef.current = {...client}; setSaved(false); setResetDone(false); setNewPassword(""); }, [client.id]);

  const save = async () => {
    if (!String(f.name || "").trim()) return alert("El nombre es obligatorio");
    const vErr = validateAll([
      validateEmail(f.email),
      validateAge(f.age),
      validateHeight(f.height),
      validatePhone(f.phone),
    ]);
    if (vErr) { alert(vErr); return; }
    const cleanEmail = cleanEmailOf(f.email) || null;
    const init = initialRef.current;
    const norm = v => (v === "" || v === undefined ? null : v);
    const candidates = [
      ["name", "name", String(f.name).trim(), String(init.name || "").trim()],
      ["email", "email", cleanEmail, cleanEmailOf(init.email) || null],
      ["phone", "phone", norm(f.phone), norm(init.phone)],
      ["age", "age", f.age ? parseInt(f.age) : null, init.age ? parseInt(init.age) : null],
      ["height", "height_cm", f.height ? parseInt(f.height) : null, init.height ? parseInt(init.height) : null],
      ["gender", "gender", f.gender || null, init.gender || null],
      ["goal", "goal", norm(f.goal), norm(init.goal)],
      ["personalNotes", "personal_notes", norm(f.personalNotes), norm(init.personalNotes)],
      ["injuries", "injuries", norm(f.injuries), norm(init.injuries)],
    ];
    const patch = {};
    const localPatch = {};
    candidates.forEach(([localKey, dbKey, next, prev]) => {
      if (next !== prev) { patch[dbKey] = next; localPatch[localKey] = localKey === "email" ? (next || "") : next; }
    });
    if (patch.name) { patch.avatar = initialsOf(f.name); localPatch.avatar = patch.avatar; }
    if (!Object.keys(patch).length) { setSaved(true); setTimeout(()=>setSaved(false),2000); return; }
    if (patch.email) {
      if (db.clients.some(c => c.id !== client.id && cleanEmailOf(c.email) === cleanEmail))
        return alert("Ese correo ya tiene un usuario");
      const taken = await emailTakenOnServer(cleanEmail, { excludeClientId: client.id });
      if (taken === null) return alert(sbErr("No se pudo comprobar el usuario"));
      if (taken) return alert("Ese correo ya tiene un usuario");
    }
    const res = await sb.patch("clients", `id=eq.${encodeURIComponent(client.id)}`, patch);
    if (!res) return alert(sbErr("No se pudo guardar"));
    initialRef.current = { ...initialRef.current, ...localPatch };
    setDb(p=>({...p,
      clients:p.clients.map(c=>c.id===client.id?{...c,...localPatch}:c),
      users:p.users.map(u=>u.clientId===client.id?{...u,
        ...(patch.email !== undefined ? { email: cleanEmail || "" } : {}),
        ...(patch.name ? { name: patch.name } : {})}:u),
    }));
    setSaved(true); setTimeout(()=>setSaved(false),2000);
  };

  const resetPassword = async () => {
    if (!confirm(`¿Resetear la contraseña de ${client.name}? La actual dejará de funcionar.`)) return;
    const pwd = genPassword();
    const res = await sb.patch("clients", `id=eq.${encodeURIComponent(client.id)}`, { password: pwd, password_changed: false });
    if (!res) return alert(sbErr("No se pudo cambiar la contraseña"));
    setNewPassword(pwd);
    setResetDone(true);
    setCopied(false);
    setDb(p => ({ ...p,
      clients: p.clients.map(c => c.id === client.id ? { ...c, password: pwd, passwordChanged: false } : c),
      users: p.users.map(u => u.clientId === client.id ? { ...u, password: pwd } : u),
    }));
  };

  const copyPassword = async () => {
    if (await copyText(newPassword)) { setCopied(true); setTimeout(() => setCopied(false), 2000); }
    else alert("No se pudo copiar. Apunta la contraseña manualmente.");
  };

  const fld = k => ({ value: f[k]||"", onChange: v => setF(p=>({...p,[k]:v})) });

  return (
    <div>
      {/* Active/Inactive toggle */}
      <div style={{ background: t.bgCard, border: `1.5px solid ${client.status === "active" ? "rgba(229,140,196,0.2)" : "rgba(224,90,90,0.2)"}`, borderRadius: 14, padding: "14px 18px", marginBottom: 16, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>Estado de la clienta</div>
          <div style={{ fontSize: 12, color: t.textSub, marginTop: 2 }}>
            {client.status === "active" ? "🟢 Activa — acceso completo a la app" : "⚫ Inactiva — sin acceso a la app"}
          </div>
        </div>
        <button onClick={async () => {
          const newStatus = client.status === "active" ? "inactive" : "active";
          const res = await sb.patch("clients", `id=eq.${encodeURIComponent(client.id)}`, { status: newStatus });
          if (!res) return alert(sbErr("No se pudo guardar el estado"));
          setF(prev => ({ ...prev, status: newStatus }));
          setDb(p => ({ ...p, clients: p.clients.map(c => c.id === client.id ? {...c, status: newStatus} : c) }));
        }}
          style={{ background: client.status === "active" ? t.dangerAlpha : t.accentAlpha, border: `1.5px solid ${client.status === "active" ? "rgba(224,90,90,0.3)" : "rgba(229,140,196,0.3)"}`, borderRadius: 10, padding: "8px 14px", cursor: "pointer", color: client.status === "active" ? t.danger : t.accent, fontSize: 12, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap" }}>
          {client.status === "active" ? "Desactivar" : "Activar"}
        </button>
      </div>
      <div style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 14, padding: "16px 18px", marginBottom: 16 }}>
        <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 12 }}>ACCESO DE LA CLIENTA</div>
        <div style={{ fontSize: 13, color: t.textSub, marginBottom: 4 }}>
          Usuario: <span style={{ color: t.text, fontWeight: 700 }}>{client.email}</span>
        </div>
        <div style={{ fontSize: 13, color: t.textSub, marginBottom: 14 }}>
          Contraseña: {client.passwordChanged
            ? <span style={{ color: t.textDim }}>🔒 Personalizada por la clienta</span>
            : <span style={{ color: t.textDim }}>🔒 Oculta — resetea para generar una nueva y verla aquí</span>
          }
        </div>
        {resetDone && newPassword && (
          <div style={{ background: t.accentAlpha, border: `1.5px solid rgba(229,140,196,0.3)`, borderRadius: 10, padding: "12px 14px", marginBottom: 12 }}>
            <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, marginBottom: 6 }}>✅ NUEVA CONTRASEÑA GENERADA</div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 18, fontWeight: 900, color: t.text, fontFamily: "monospace", letterSpacing: "0.1em", flex: 1 }}>{newPassword}</span>
              <button onClick={copyPassword}
                style={{ background: copied?t.accent:t.bgElevated, border: "none", borderRadius: 8, padding: "6px 12px", cursor: "pointer", color: copied?"white":t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit" }}>
                {copied ? "✓ Copiada" : "📋 Copiar"}
              </button>
            </div>
            <div style={{ fontSize: 11, color: t.textSub, marginTop: 6 }}>Envía esta contraseña a la clienta para que pueda acceder.</div>
          </div>
        )}
        <Btn onClick={resetPassword} variant="ghost" size="sm">🔄 Resetear contraseña</Btn>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 12px" }}>
        <Field label="NOMBRE" {...fld("name")}/>
        <Field label="EMAIL"  {...fld("email")} type="email"/>
        <Field label="TELÉFONO" {...fld("phone")}/>
        <Field label="EDAD"   {...fld("age")} type="number"/>
        <Field label="ALTURA (cm)" {...fld("height")} type="number"/>
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>GÉNERO</div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={() => setF(p => ({ ...p, gender: "male" }))}
            style={{ flex: 1, background: f.gender === "male" ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${f.gender === "male" ? "rgba(229,140,196,0.3)" : t.border}`, borderRadius: 10, padding: "10px 10px", cursor: "pointer", color: f.gender === "male" ? t.accent : t.textSub, fontSize: 13, fontWeight: 700, fontFamily: "inherit" }}>
            ♂ Hombre
          </button>
          <button type="button" onClick={() => setF(p => ({ ...p, gender: "female" }))}
            style={{ flex: 1, background: f.gender === "female" ? "rgba(224,90,138,0.15)" : t.bgElevated, border: `1.5px solid ${f.gender === "female" ? "rgba(224,90,138,0.4)" : t.border}`, borderRadius: 10, padding: "10px 10px", cursor: "pointer", color: f.gender === "female" ? "#e05a8a" : t.textSub, fontSize: 13, fontWeight: 700, fontFamily: "inherit" }}>
            ♀ Mujer
          </button>
          <button type="button" onClick={() => setF(p => ({ ...p, gender: "" }))}
            style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 10, padding: "10px 14px", cursor: "pointer", color: t.textDim, fontSize: 12, fontFamily: "inherit" }}>
            ✕
          </button>
        </div>
      </div>

      <Field label="OBJETIVO" {...fld("goal")}/>
      <Field label="NOTAS PERSONALES" {...fld("personalNotes")} multiline rows={3}/>
      <Field label="LESIONES / LIMITACIONES" {...fld("injuries")} multiline rows={3}/>

      <SaveBtn onSave={save} saved={saved}/>
    </div>
  );
};

// ─── AEditRoutine ─────────────────────────────────────────────────────────────
// Reused for both client routines AND template editing (when templateMode is true)
const AEditRoutine = ({ client, routine: init, db, setDb, templateMode = false, templateRow = null, onTemplateSaved = null }) => {
  const { customExercises, currentUser } = useApp();
  const normalizeRoutine = rt => ({
    name: "", days: [], ...(rt && typeof rt === "object" ? rt : {}),
    days: asArray(rt?.days).filter(Boolean).map(d => ({ name: "Día", coachTip: "", ...d,
      exercises: asArray(d.exercises).filter(Boolean).map(ex => ({ ...ex,
        setsList: Array.isArray(ex.setsList) ? ex.setsList.filter(Boolean) : (ex.setsList ?? null) })) })),
  });
  // Base GUARDADA (lo que hay en BD), distinta del editor: subir/quitar el PDF
  // persiste desde aquí para no guardar de rebote cambios sin guardar del editor.
  const savedRoutineRef = useRef(normalizeRoutine(init));
  useEffect(() => { savedRoutineRef.current = normalizeRoutine(init); }, [init]);
  const [r, setR] = useState(() => normalizeRoutine(init));
  const [saved, setSaved] = useState(false);
  const [showPickerFor, setShowPickerFor] = useState(null); // day index or null
  const [showTplList, setShowTplList] = useState(false);
  const [myTemplates, setMyTemplates] = useState([]);
  const [loadingBase, setLoadingBase] = useState(false);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [pdfError, setPdfError] = useState("");
  const pdfInputRef = useRef(null);
  useEffect(() => { setR(normalizeRoutine(init)); setSaved(false); }, [client?.id, templateRow?.id]);

  const save = async () => {
    if (templateMode && templateRow) {
      // Save back to routine_templates
      try {
        const res = await sb.upsert("routine_templates", {
          id: templateRow.id,
          name: r.name || templateRow.name,
          is_base: templateRow.is_base || false,
          gender: templateRow.gender || "any",
          routine_json: stripPdfFields(r),
          created_by: templateRow.created_by || currentUser?.id || null,
          created_by_name: templateRow.created_by_name || currentUser?.name || null,
          updated_at: new Date().toISOString(),
        });
        if (!res) return alert(sbErr("No se pudo guardar la plantilla"));
        savedRoutineRef.current = stripPdfFields(r);
        setSaved(true); setTimeout(()=>setSaved(false),2000);
        if (onTemplateSaved) onTemplateSaved(stripPdfFields(r));
      } catch (e) {
        alert("Error al guardar la plantilla: " + (e?.message || "desconocido"));
      }
      return;
    }
    const res = await sb.upsert("client_data", { client_id: client.id, routine_json: r, updated_at: new Date().toISOString() });
    if (!res) return alert(sbErr("No se pudo guardar la rutina"));
    savedRoutineRef.current = r;
    setDb(p=>({...p,routines:{...p.routines,[client.id]:r}}));
    setSaved(true); setTimeout(()=>setSaved(false),2000);
  };

  // ─── Rutina en PDF: subir a Supabase Storage (bucket checkin-photos, carpeta rutinas/) ───
  // Persiste SOLO el cambio de PDF sobre la base guardada; el editor puede
  // tener cambios sin guardar y no se cuelan. En el editor solo se refleja
  // el campo PDF, sin tocar lo demás que se esté editando.
  const persistRoutinePdf = async (pdf) => {
    const base = stripPdfFields(savedRoutineRef.current);
    const nextRoutine = pdf
      ? { ...base, name: base.name || "Rutina", days: asArray(base.days), ...pdf }
      : { ...base, days: asArray(base.days) };
    const res = await sb.upsert("client_data", { client_id: client.id, routine_json: nextRoutine, updated_at: new Date().toISOString() });
    if (!res) { setPdfError(sbErr("No se pudo guardar la rutina")); return false; }
    savedRoutineRef.current = nextRoutine;
    setDb(p=>({...p,routines:{...p.routines,[client.id]:nextRoutine}}));
    setR(prev => pdf ? { ...stripPdfFields(prev), ...pdf } : stripPdfFields(prev));
    return true;
  };
  const uploadRoutinePdf = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") { setPdfError("Solo se aceptan archivos PDF."); return; }
    if (file.size > 20 * 1024 * 1024) { setPdfError("El PDF pesa más de 20 MB."); return; }
    setPdfError(""); setPdfUploading(true);
    const path = `rutinas/${client.id}/rutina-${newId("")}.pdf`;
    try {
      const res = await fetchWithTimeout(`${SB_URL}/storage/v1/object/checkin-photos/${path}`, {
        method: "POST",
        headers: { "apikey": SB_KEY, "Authorization": `Bearer ${SB_KEY}`, "Content-Type": "application/pdf", "x-upsert": "true" },
        body: file,
      }, 120000);
      if (!res.ok) { const errText = await res.text(); throw new Error(`Storage ${res.status}: ${errText.slice(0, 200)}`); }
      const pdfUrl = `${SB_URL}/storage/v1/object/public/checkin-photos/${path}`;
      const oldUrl = savedRoutineRef.current?.pdf_url || r.pdf_url;
      const ok = await persistRoutinePdf({ pdf_url: pdfUrl, pdf_name: file.name, pdf_uploaded_at: new Date().toISOString() });
      if (!ok) { await deleteStoragePath(path); return; } // no dejar huérfano el recién subido
      if (oldUrl && oldUrl !== pdfUrl) await deleteStorageUrl(oldUrl); // borrar el sustituido
      setSaved(true); setTimeout(()=>setSaved(false),2000);
    } catch (err) {
      setPdfError("No se pudo subir el PDF. " + (err?.message || ""));
      logError("routine_pdf.upload", err?.message || String(err), `client=${client.id}`, err?.stack || "");
    } finally { setPdfUploading(false); }
  };
  const removeRoutinePdf = async () => {
    const oldUrl = savedRoutineRef.current?.pdf_url || r.pdf_url;
    if (!oldUrl) return;
    if (!confirm("¿Quitar el PDF de rutina asignado? La clienta dejará de verlo.")) return;
    setPdfError("");
    // Primero guardar sin PDF (desde la base guardada); si falla, el enlace sigue válido
    const ok = await persistRoutinePdf(null);
    if (!ok) return;
    await deleteStorageUrl(oldUrl);
  };
  const addDay = () => setR(r=>({...r,days:[...r.days,{id:newId("d-"),name:"Nuevo Día",coachTip:"",exercises:[]}]}));
  const rmDay  = i => setR(r=>({...r,days:r.days.filter((_,j)=>j!==i)}));
  const setDayName = (i,v) => setR(r=>({...r,days:r.days.map((d,j)=>j===i?{...d,name:v}:d)}));
  // Helper — generate list of detailed series from default values
  const makeSetsList = (numSets, reps, rir = "") => {
    const n = parseInt(numSets) || 3;
    const arr = [];
    for (let i = 0; i < n; i++) {
      arr.push({ id: newId("s-"), reps: String(reps || "10"), rir: rir });
    }
    return arr;
  };

  const addExFromLib = (di, exDef) => {
    const numSets = exDef.default_sets || exDef.sets || "3";
    const reps = exDef.default_reps || exDef.reps || "10";
    setR(r=>({...r,days:r.days.map((d,i)=>i===di?{...d,exercises:[...d.exercises,{
      name: exDef.name, emoji: exDef.emoji || "💪", muscle: exDef.muscle_group || exDef.muscle,
      sets: numSets, reps: reps,
      video_url: safeHttpsUrl(exDef.video_url) || null,
      rest: exDef.default_rest || exDef.rest || "90s",
      notes: exDef.notes || "",
      setsList: makeSetsList(numSets, reps, ""),
    }]}:d)}));
    setShowPickerFor(null);
  };
  const addExBlank = di => setR(r=>({...r,days:r.days.map((d,i)=>i===di?{...d,exercises:[...d.exercises,{name:"",sets:"3",reps:"10",rest:"90s",notes:"",setsList:makeSetsList("3","10","")}]}:d)}));
  const rmEx   = (di,ei) => setR(r=>({...r,days:r.days.map((d,i)=>i===di?{...d,exercises:d.exercises.filter((_,j)=>j!==ei)}:d)}));
  const setEx  = (di,ei,k,v) => setR(r=>({...r,days:r.days.map((d,i)=>i!==di?d:{...d,exercises:d.exercises.map((e,j)=>j!==ei?e:{...e,[k]:v})})}));

  // setsList operations
  const addSet = (di, ei) => setR(r=>({...r,days:r.days.map((d,i)=>i!==di?d:{...d,exercises:d.exercises.map((e,j)=>{
    if (j !== ei) return e;
    const list = e.setsList || [];
    const last = list[list.length - 1] || { reps: e.reps || "10", rir: "" };
    const newSet = { id: newId("s-"), reps: last.reps, rir: last.rir };
    return { ...e, setsList: [...list, newSet] };
  })})}));
  const rmSet = (di, ei, sid) => setR(r=>({...r,days:r.days.map((d,i)=>i!==di?d:{...d,exercises:d.exercises.map((e,j)=>{
    if (j !== ei) return e;
    return { ...e, setsList: (e.setsList || []).filter(s => s.id !== sid) };
  })})}));
  const updSet = (di, ei, sid, k, v) => setR(r=>({...r,days:r.days.map((d,i)=>i!==di?d:{...d,exercises:d.exercises.map((e,j)=>{
    if (j !== ei) return e;
    return { ...e, setsList: (e.setsList || []).map(s => s.id === sid ? { ...s, [k]: v } : s) };
  })})}));
  // Toggle between simple and detailed modes. Volver a simple descarta el
  // detalle por serie: si hay datos que se perderían, confirmar antes.
  const toggleDetailed = (di, ei) => {
    const ex = r.days?.[di]?.exercises?.[ei];
    if (ex && Array.isArray(ex.setsList) && ex.setsList.length > 0) {
      const losesData = ex.setsList.some(s2 => String(s2?.rir || "").trim() !== "" || String(s2?.reps ?? "") !== String(ex.reps ?? ""))
        || ex.setsList.length !== (parseInt(ex.sets, 10) || ex.setsList.length);
      if (losesData && !confirm("Al volver al modo simple se perderá el detalle por serie (reps/RIR de cada serie). ¿Continuar?")) return;
    }
    setR(prev=>({...prev,days:prev.days.map((d,i)=>i!==di?d:{...d,exercises:d.exercises.map((e,j)=>{
      if (j !== ei) return e;
      if (e.setsList && e.setsList.length > 0) return { ...e, setsList: null };
      return { ...e, setsList: makeSetsList(e.sets || "3", e.reps || "10", "") };
    })})}));
  };
  const si = { background: t.bg, border: `1px solid ${t.border}`, borderRadius: 8, padding: "8px 10px", color: t.text, fontSize: 12, fontFamily: "inherit", outline: "none" };

  // All exercises = built-in + custom
  // ─── Routine templates ─────────────────────────────────────────────────
  // Helper: regenerate IDs to avoid clashes when applying a template
  const cloneWithNewIds = (rt) => {
    if (!rt || !Array.isArray(rt.days)) return stripPdfFields(rt || { name: "", days: [] });
    return {
      ...stripPdfFields(rt),
      days: rt.days.filter(Boolean).map(d => ({
        ...d,
        id: newId("d-"),
        exercises: asArray(d.exercises).filter(Boolean).map(ex => ({
          ...ex,
          setsList: Array.isArray(ex.setsList)
            ? ex.setsList.filter(Boolean).map(s2 => ({ ...s2, id: newId("s-") }))
            : null,
        })),
      })),
    };
  };

  const loadBaseRoutine = async (gender) => {
    setLoadingBase(true);
    try {
      const id = gender === "female" ? "base-female" : "base-male";
      const rows = await sb.select("routine_templates", `?id=eq.${id}`);
      if (!rows || rows.length === 0) {
        alert("No se encontró la rutina base. Edítala primero desde 'Plantillas de rutinas' en el menú admin.");
        setLoadingBase(false);
        return;
      }
      const baseRt = rows[0].routine_json || { name: rows[0].name, days: [] };
      if (!baseRt.days || baseRt.days.length === 0) {
        alert("La rutina base " + (gender === "female" ? "mujer" : "hombre") + " todavía está vacía. Edítala primero desde 'Plantillas de rutinas' en el menú admin.");
        setLoadingBase(false);
        return;
      }
      const cloned = cloneWithNewIds({ ...baseRt, name: baseRt.name || rows[0].name });
      setR(prev => ({ ...cloned, ...(prev.pdf_url ? { pdf_url: prev.pdf_url, pdf_name: prev.pdf_name, pdf_uploaded_at: prev.pdf_uploaded_at } : {}) }));
    } catch (e) {
      alert("Error al cargar la rutina base: " + (e?.message || "desconocido"));
      logError("routine.load_base", e?.message || String(e), `gender=${gender}`, e?.stack || "");
    }
    setLoadingBase(false);
  };

  const loadTemplates = async () => {
    try {
      let filter = "?is_base=eq.false&order=created_at.desc";
      const rows = await sb.select("routine_templates", filter);
      if (!Array.isArray(rows)) { alert("No se pudieron cargar las plantillas. Inténtalo de nuevo."); return; }
      // Filter by client gender
      const filtered = rows.filter(t => !t.gender || t.gender === "any" || t.gender === client.gender);
      setMyTemplates(filtered);
      setShowTplList(true);
    } catch (e) {
      alert("Error al cargar plantillas");
    }
  };

  const applyTemplate = (tpl) => {
    if (r.days && r.days.length > 0) {
      if (!confirm(`Esto sustituirá la rutina actual con la plantilla "${tpl.name}". ¿Continuar?`)) return;
    }
    const cloned = cloneWithNewIds(tpl.routine_json || { name: tpl.name, days: [] });
    setR(prev => ({ ...cloned, name: cloned.name || tpl.name, ...(prev.pdf_url ? { pdf_url: prev.pdf_url, pdf_name: prev.pdf_name, pdf_uploaded_at: prev.pdf_uploaded_at } : {}) }));
    setShowTplList(false);
  };

  const deleteTemplate = async (tplId, tplName) => {
    if (!confirm(`¿Eliminar la plantilla "${tplName}"? Esta acción no se puede deshacer.`)) return;
    const ok = await sb.remove("routine_templates", "id", tplId);
    if (!ok) return alert(sbErr("No se pudo eliminar la plantilla"));
    setMyTemplates(p => p.filter(t => t.id !== tplId));
  };

  const saveAsTemplate = async () => {
    if (!r.days || r.days.length === 0) {
      alert("La rutina está vacía, no hay nada que guardar.");
      return;
    }
    const name = prompt("Nombre de la plantilla:", r.name || "");
    if (!name || !name.trim()) return;
    const genderOpt = prompt("¿Para qué género? Escribe: hombre / mujer / ambos", "ambos");
    if (genderOpt === null) return; // cancelar no guarda
    const genderKey = normName(genderOpt);
    const gender = { hombre: "male", mujer: "female", ambos: "any" }[genderKey];
    if (!gender) return alert("Género no válido: escribe hombre, mujer o ambos. No se ha guardado la plantilla.");
    try {
      const res = await sb.insert("routine_templates", {
        id: newId("rt-"),
        name: name.trim(),
        is_base: false,
        gender,
        routine_json: stripPdfFields(r),
        created_by: currentUser?.id || null,
        created_by_name: currentUser?.name || null,
      });
      if (!res) return alert(sbErr("No se pudo guardar la plantilla"));
      alert(`✓ Plantilla "${name}" guardada.`);
    } catch (e) {
      alert("Error al guardar la plantilla: " + (e?.message || "desconocido"));
      logError("routine_template.save", e?.message || String(e), "Save routine template", e?.stack || "");
    }
  };

  const ALL_EXERCISES = [
    ...EXERCISE_DB.map(e => ({ ...e, muscle_group: e.muscle, default_sets: e.sets, default_reps: e.reps, default_rest: e.rest })),
    ...(customExercises || []),
  ];

  return (
    <div>
      {/* Exercise Picker overlay */}
      {showPickerFor !== null && (
        <ExercisePicker
          exercises={ALL_EXERCISES}
          onSelect={exDef => addExFromLib(showPickerFor, exDef)}
          onAddBlank={() => { addExBlank(showPickerFor); setShowPickerFor(null); }}
          onClose={() => setShowPickerFor(null)}
        />
      )}

      {/* Template selector overlay */}
      {showTplList && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,10,10,0.92)", zIndex: 1000, display: "flex", flexDirection: "column", padding: "calc(env(safe-area-inset-top, 0px) + 20px) 20px 20px", overflow: "auto" }}>
          <div style={{ maxWidth: 430, width: "100%", margin: "0 auto" }}>
            <button onClick={() => setShowTplList(false)}
              style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:20, padding:0 }}>
              <Icon n="back" s={16}/> Cerrar
            </button>
            <div style={{ fontSize: 20, fontWeight: 900, color: t.text, marginBottom: 4 }}>📂 Plantillas de rutina</div>
            <div style={{ fontSize: 13, color: t.textSub, marginBottom: 20 }}>
              {client.gender ? `Filtradas para ${client.gender === "male" ? "hombre" : "mujer"}` : "Sin filtro de género"}
            </div>
            {myTemplates.length === 0 && (
              <Empty icon="dumbbell" text="No hay plantillas guardadas. Crea una desde el botón 💾 después de configurar una rutina."/>
            )}
            {myTemplates.map(tpl => (
              <Card key={tpl.id} style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ width: 40, height: 40, borderRadius: 10, background: t.accentAlpha, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0 }}>
                    {tpl.gender === "female" ? "♀" : tpl.gender === "male" ? "♂" : "💪"}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 800, color: t.text }}>{tpl.name}</div>
                    <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>
                      {tpl.routine_json?.days?.length || 0} días · por {tpl.created_by_name || "admin"}
                    </div>
                  </div>
                  <button onClick={() => applyTemplate(tpl)}
                    style={{ background: t.accent, color: "white", border: "none", borderRadius: 8, padding: "8px 12px", cursor: "pointer", fontSize: 11, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap" }}>
                    Usar
                  </button>
                  <button onClick={() => deleteTemplate(tpl.id, tpl.name)}
                    style={{ background: t.dangerAlpha, border: "none", borderRadius: 8, width: 32, height: 32, cursor: "pointer", color: t.danger, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Icon n="trash" s={13}/>
                  </button>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      {/* Empty state — show action buttons when routine has no days (NOT in template mode) */}
      {!templateMode && (!r.days || r.days.length === 0) && (
        <Card accent style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: t.text, marginBottom: 4 }}>📋 Empezar una rutina</div>
          <div style={{ fontSize: 12, color: t.textSub, marginBottom: 14 }}>Elige por dónde empezar. Hasta que guardes, la clienta no verá nada.</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {client.gender && (
              <button onClick={() => loadBaseRoutine(client.gender)} disabled={loadingBase}
                style={{ background: t.accentAlpha, border: `1.5px solid rgba(229,140,196,0.3)`, borderRadius: 12, padding: "14px 16px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", display: "flex", alignItems: "center", gap: 12 }}>
                <span style={{ fontSize: 20 }}>{client.gender === "female" ? "♀" : "♂"}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: t.accent }}>
                    Cargar rutina base {client.gender === "female" ? "mujer" : "hombre"}
                  </div>
                  <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>
                    {loadingBase ? "Cargando..." : "Plantilla por defecto del coach para este género"}
                  </div>
                </div>
              </button>
            )}
            <button onClick={loadTemplates}
              style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ fontSize: 20 }}>📂</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>Cargar de plantillas</div>
                <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>Elegir una plantilla guardada anteriormente</div>
              </div>
            </button>
            <button onClick={addDay}
              style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ fontSize: 20 }}>✏️</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>Crear desde cero</div>
                <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>Empezar con un día vacío y construir manualmente</div>
              </div>
            </button>
          </div>
          {!client.gender && (
            <div style={{ marginTop: 12, fontSize: 11, color: t.textDim, fontStyle: "italic" }}>
              💡 Define el género de la clienta en su perfil para poder cargar la rutina base.
            </div>
          )}
        </Card>
      )}


      {/* Rutina en PDF */}
      {!templateMode && (
      <div style={{ background: t.bgCard, border: `1.5px solid ${r.pdf_url ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 16 }}>
        <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>📄 RUTINA EN PDF</div>
        {r.pdf_url ? (
          <div>
            <div style={{ fontSize: 13, color: t.text, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.pdf_name || "rutina.pdf"}</div>
            {r.pdf_uploaded_at && (
              <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>
                Subido el {fmtDateEs(String(r.pdf_uploaded_at).slice(0, 10))}
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginTop: 12 }}>
              <a href={safeHttpsUrl(r.pdf_url) || "#"} target="_blank" rel="noopener noreferrer"
                style={{ background: `linear-gradient(135deg, ${t.accent}, ${t.accentDim})`, color: "#fff", borderRadius: 10, padding: "10px", fontSize: 12, fontWeight: 700, textDecoration: "none", display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center" }}>
                Ver PDF
              </a>
              <button onClick={() => pdfInputRef.current && pdfInputRef.current.click()} disabled={pdfUploading}
                style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 10, padding: "10px", cursor: pdfUploading ? "not-allowed" : "pointer", color: t.text, fontSize: 12, fontWeight: 700, fontFamily: "inherit", opacity: pdfUploading ? 0.5 : 1 }}>
                {pdfUploading ? "Subiendo…" : "Sustituir PDF"}
              </button>
              <button onClick={removeRoutinePdf} disabled={pdfUploading}
                style={{ background: t.dangerAlpha, border: "1.5px solid rgba(224,90,90,0.2)", borderRadius: 10, padding: "10px", cursor: pdfUploading ? "not-allowed" : "pointer", color: t.danger, fontSize: 12, fontWeight: 700, fontFamily: "inherit", opacity: pdfUploading ? 0.5 : 1 }}>
                Quitar PDF
              </button>
            </div>
          </div>
        ) : (
          <div>
            <div style={{ fontSize: 12, color: t.textSub, marginBottom: 12, lineHeight: 1.5 }}>
              Sube la rutina en PDF y la clienta la verá en su apartado de rutina.
            </div>
            <button onClick={() => pdfInputRef.current && pdfInputRef.current.click()} disabled={pdfUploading}
              style={{ width: "100%", background: `linear-gradient(135deg, ${t.accent}, ${t.accentDim})`, border: "none", borderRadius: 12, padding: "13px 22px", cursor: pdfUploading ? "not-allowed" : "pointer", color: "#fff", fontSize: 14, fontWeight: 700, fontFamily: "inherit", opacity: pdfUploading ? 0.5 : 1, boxShadow: `0 4px 16px ${t.accentGlow}` }}>
              {pdfUploading ? "Subiendo PDF…" : "Subir rutina en PDF"}
            </button>
          </div>
        )}
        {pdfError && <div style={{ fontSize: 12, color: t.danger, marginTop: 10, lineHeight: 1.5 }}>{pdfError}</div>}
        <input ref={pdfInputRef} type="file" accept="application/pdf,.pdf" onChange={uploadRoutinePdf} style={{ display: "none" }}/>
      </div>
      )}

      <Field label="NOMBRE DE LA RUTINA" value={r.name} onChange={v=>setR(r=>({...r,name:v}))}/>
      {asArray(r.days).filter(Boolean).map((day,di)=>(
        <Card key={day.id} style={{marginBottom:12}}>
          <div style={{display:"flex",gap:8,marginBottom:8}}>
            <input value={day.name ?? ""} aria-label="Nombre del día" onChange={e=>setDayName(di,e.target.value)} style={{...si,flex:1,padding:"10px 12px",fontSize:14}}/>
            <button onClick={()=>rmDay(di)} style={{background:t.dangerAlpha,border:"none",borderRadius:8,minWidth:44,minHeight:44,display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",color:t.danger,flexShrink:0}}><Icon n="trash" s={14}/></button>
          </div>
          {/* Coach tip */}
          <textarea value={day.coachTip||""} onChange={e=>setR(r=>({...r,days:r.days.map((d,j)=>j===di?{...d,coachTip:e.target.value}:d)}))}
            placeholder="💡 Recomendaciones del coach para este día..." rows={2}
            style={{...si,width:"100%",boxSizing:"border-box",resize:"vertical",marginBottom:10,padding:"8px 10px",fontSize:12,lineHeight:1.5}}/>
          {asArray(day.exercises).filter(Boolean).map((ex,ei)=>{
            const muscleCfg = MUSCLE_GROUPS.find(m => m.key === ex.muscle);
            const detailed = asArray(ex.setsList).filter(Boolean).length > 0;
            return (
              <div key={ei} style={{background:t.bgElevated,borderRadius:10,padding:10,marginBottom:8,borderLeft:muscleCfg?`3px solid ${muscleCfg.color}`:"none"}}>
                <div style={{display:"flex",gap:8,marginBottom:8,alignItems:"center"}}>
                  {ex.emoji && <span style={{fontSize:18}}>{ex.emoji}</span>}
                  <input value={ex.name ?? ""} aria-label="Nombre del ejercicio" onChange={e=>setEx(di,ei,"name",e.target.value)} placeholder="Nombre del ejercicio" style={{...si,flex:1}}/>
                  <button onClick={()=>rmEx(di,ei)} style={{background:"none",border:"none",cursor:"pointer",color:t.textDim,minWidth:40,minHeight:40,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}} aria-label="Eliminar ejercicio"><Icon n="x" s={14}/></button>
                </div>

                {detailed ? (
                  // Detailed mode: per-set reps/RIR
                  <>
                    <div style={{ display: "grid", gridTemplateColumns: "36px 1fr 1fr 32px", gap: 6, marginBottom: 4, fontSize: 9, color: t.textDim, fontWeight: 700, letterSpacing: "0.05em", textAlign: "center", alignItems: "center" }}>
                      <div>Nº</div><div>REPS</div><div>RIR/PESO</div><div></div>
                    </div>
                    {asArray(ex.setsList).filter(Boolean).map((s, idx) => (
                      <div key={s.id} style={{ display: "grid", gridTemplateColumns: "36px 1fr 1fr 32px", gap: 6, marginBottom: 5, alignItems: "center" }}>
                        <div style={{ background: muscleCfg ? `${muscleCfg.color}22` : t.accentAlpha, color: muscleCfg ? muscleCfg.color : t.accent, borderRadius: 6, padding: "10px 0", textAlign: "center", fontSize: 13, fontWeight: 900, height: 40, display: "flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box" }}>{idx + 1}</div>
                        <input value={s.reps ?? ""} aria-label="Repeticiones" onChange={e => updSet(di, ei, s.id, "reps", e.target.value)} placeholder="10"
                          style={{ background: t.bg, border: `1px solid ${t.border}`, borderRadius: 8, padding: "0 6px", color: t.text, fontFamily: "inherit", outline: "none", textAlign: "center", height: 40, width: "100%", boxSizing: "border-box", minWidth: 0 }}/>
                        <input aria-label="RIR o peso" value={s.rir || ""} onChange={e => updSet(di, ei, s.id, "rir", e.target.value)} placeholder="—"
                          style={{ background: t.bg, border: `1px solid ${t.border}`, borderRadius: 8, padding: "0 6px", color: t.text, fontFamily: "inherit", outline: "none", textAlign: "center", height: 40, width: "100%", boxSizing: "border-box", minWidth: 0 }}/>
                        <button onClick={() => rmSet(di, ei, s.id)} disabled={asArray(ex.setsList).length <= 1}
                          style={{ background: "none", border: "none", cursor: asArray(ex.setsList).length <= 1 ? "not-allowed" : "pointer", color: t.textDim, padding: 0, opacity: asArray(ex.setsList).length <= 1 ? 0.3 : 1, display: "flex", alignItems: "center", justifyContent: "center", height: 40 }}>
                          <Icon n="x" s={13}/>
                        </button>
                      </div>
                    ))}
                    <button onClick={() => addSet(di, ei)}
                      style={{ width: "100%", background: "none", border: `1px dashed ${t.border}`, borderRadius: 8, padding: "9px", cursor: "pointer", color: t.textSub, fontSize: 12, fontWeight: 700, fontFamily: "inherit", marginTop: 6, marginBottom: 8 }}>
                      + Añadir serie
                    </button>
                    {/* Rest */}
                    <div style={{ marginBottom: 4 }}>
                      <div style={{fontSize:9,color:t.textDim,fontWeight:700,marginBottom:4,textAlign:"center",letterSpacing:"0.05em"}}>DESCANSO ENTRE SERIES</div>
                      <input value={ex.rest ?? ""} aria-label="Descanso entre series" onChange={e=>setEx(di,ei,"rest",e.target.value)} placeholder="90s"
                        style={{ background: t.bg, border: `1px solid ${t.border}`, borderRadius: 8, padding: "0 6px", color: t.text, fontFamily: "inherit", outline: "none", textAlign: "center", height: 40, width: "100%", boxSizing: "border-box" }}/>
                    </div>
                    <button onClick={() => toggleDetailed(di, ei)}
                      style={{ background: "none", border: "none", cursor: "pointer", color: t.accent, fontSize: 11, fontWeight: 700, fontFamily: "inherit", marginTop: 6, padding: "4px 0" }}>
                      ← Modo simple
                    </button>
                  </>
                ) : (
                  // Simple mode: classic 3 fields
                  <>
                    <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:6}}>
                      {[["Series","sets"],["Reps","reps"],["Descanso","rest"]].map(([lbl,k])=>(
                        <div key={k}>
                          <div style={{fontSize:9,color:t.textDim,fontWeight:700,marginBottom:3,textAlign:"center",letterSpacing:"0.05em"}}>{lbl.toUpperCase()}</div>
                          <input value={ex[k] ?? ""} aria-label={lbl} onChange={e=>setEx(di,ei,k,e.target.value)} style={{...si,textAlign:"center",width:"100%",boxSizing:"border-box"}}/>
                        </div>
                      ))}
                    </div>
                    <button onClick={() => toggleDetailed(di, ei)}
                      style={{ background: "none", border: "none", cursor: "pointer", color: t.accent, fontSize: 10, fontWeight: 700, fontFamily: "inherit", marginTop: 6, padding: "4px 0" }}>
                      ✎ Detallar cada serie →
                    </button>
                  </>
                )}

                {/* Optional notes */}
                <input aria-label="Nota del ejercicio" value={ex.notes || ""} onChange={e => setEx(di,ei,"notes",e.target.value)}
                  placeholder="Nota general del ejercicio (técnica, recordatorio...)"
                  style={{...si, width: "100%", boxSizing: "border-box", marginTop: 6, fontSize: 11}}/>
              </div>
            );
          })}
          <div style={{display:"flex",gap:6,marginTop:6}}>
            <Btn onClick={()=>setShowPickerFor(di)} variant="ghost" size="sm" style={{flex: 1}}>
              <Icon n="plus" s={13}/> Añadir ejercicio
            </Btn>
          </div>
        </Card>
      ))}
      {!templateMode && r.days && r.days.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 4, marginBottom: 8 }}>
          <button onClick={loadTemplates}
            style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 10, padding: "10px", cursor: "pointer", color: t.text, fontSize: 12, fontWeight: 700, fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
            📂 Plantillas
          </button>
          <button onClick={saveAsTemplate}
            style={{ background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 10, padding: "10px", cursor: "pointer", color: t.text, fontSize: 12, fontWeight: 700, fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
            💾 Guardar plantilla
          </button>
        </div>
      )}
      <div style={{display:"flex",gap:10,marginTop:4}}>
        <Btn onClick={addDay} variant="ghost" size="sm"><Icon n="plus" s={14}/> Día</Btn>
        <SaveBtn onSave={save} saved={saved}/>
      </div>
    </div>
  );
};

// ─── ExercisePicker — search + filter by muscle group ────────────────────────
const ExercisePicker = ({ exercises, onSelect, onAddBlank, onClose }) => {
  const [search, setSearch] = useState("");
  const [muscleFilter, setMuscleFilter] = useState("all");

  const filtered = asArray(exercises).filter(e => {
    if (!e) return false;
    if (muscleFilter !== "all" && e.muscle_group !== muscleFilter) return false;
    if (search && !String(e.name || "").toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(10,10,10,0.94)", zIndex: 1000, display: "flex", flexDirection: "column", padding: "calc(env(safe-area-inset-top, 0px) + 20px) 16px 16px" }}>
      <div style={{ maxWidth: 430, width: "100%", margin: "0 auto", display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}>
        <button onClick={onClose}
          style={{ display: "flex", alignItems: "center", gap: 8, background: "none", border: "none", cursor: "pointer", color: t.textSub, fontFamily: "inherit", fontSize: 13, fontWeight: 600, marginBottom: 14, padding: 0, alignSelf: "flex-start" }}>
          <Icon n="back" s={16}/> Cerrar
        </button>
        <div style={{ fontSize: 20, fontWeight: 900, color: t.text, marginBottom: 12 }}>💪 Elegir ejercicio</div>

        {/* Search */}
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar..." aria-label="Buscar ejercicio" autoFocus
          style={{ width: "100%", boxSizing: "border-box", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "12px 16px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", marginBottom: 10 }}/>

        {/* Muscle group filter */}
        <div style={{ display: "flex", gap: 4, overflowX: "auto", paddingBottom: 8, marginBottom: 10, scrollbarWidth: "none" }}>
          <button onClick={() => setMuscleFilter("all")}
            style={{ background: muscleFilter === "all" ? t.accentAlpha : t.bgCard, border: `1.5px solid ${muscleFilter === "all" ? "rgba(229,140,196,0.35)" : t.border}`, borderRadius: 8, padding: "7px 12px", cursor: "pointer", color: muscleFilter === "all" ? t.accent : t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap", flexShrink: 0 }}>
            Todos
          </button>
          {MUSCLE_GROUPS.map(mg => (
            <button key={mg.key} onClick={() => setMuscleFilter(mg.key)}
              style={{ background: muscleFilter === mg.key ? `${mg.color}22` : t.bgCard, border: `1.5px solid ${muscleFilter === mg.key ? mg.color : t.border}`, borderRadius: 8, padding: "7px 12px", cursor: "pointer", color: muscleFilter === mg.key ? mg.color : t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap", flexShrink: 0 }}>
              {mg.label}
            </button>
          ))}
        </div>

        {/* List */}
        <div style={{ flex: 1, overflowY: "auto", paddingBottom: 16 }}>
          {filtered.length === 0 && (
            <div style={{ textAlign: "center", color: t.textSub, padding: 30, fontSize: 13 }}>
              Sin resultados para "{search}"
            </div>
          )}
          {filtered.map((e, i) => {
            const mg = MUSCLE_GROUPS.find(m => m.key === e.muscle_group);
            return (
              <button key={i} onClick={() => onSelect(e)}
                style={{ width: "100%", background: t.bgCard, border: `1.5px solid ${t.border}`, borderRadius: 10, padding: "11px 13px", marginBottom: 6, display: "flex", alignItems: "center", gap: 10, cursor: "pointer", fontFamily: "inherit", textAlign: "left", borderLeft: mg ? `3px solid ${mg.color}` : `1.5px solid ${t.border}` }}>
                <span style={{ fontSize: 18 }}>{e.emoji || "💪"}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: t.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.name}</div>
                  <div style={{ fontSize: 10, color: t.textDim, marginTop: 2 }}>
                    {e.default_sets || e.sets}×{e.default_reps || e.reps} · {e.default_rest || e.rest}
                  </div>
                </div>
                {mg && <span style={{ fontSize: 9, color: mg.color, background: `${mg.color}22`, padding: "2px 6px", borderRadius: 5, fontWeight: 700, whiteSpace: "nowrap" }}>{mg.label.split(" ")[1] || mg.label}</span>}
              </button>
            );
          })}
        </div>

        {/* Manual blank */}
        <button onClick={onAddBlank}
          style={{ width: "100%", background: "none", border: `1px dashed ${t.border}`, borderRadius: 10, padding: "12px", cursor: "pointer", color: t.textSub, fontSize: 12, fontWeight: 600, fontFamily: "inherit", marginTop: 8 }}>
          ✏️ Ejercicio personalizado (en blanco)
        </button>
      </div>
    </div>
  );
};

// ─── Food database (per 100g) ─────────────────────────────────────────────────
const FOOD_DB = [
  // Proteínas
  { name:"Whey Protein",       emoji:"🥛", prot:78, fat:4,  carb:6,  kcal:370, cat:"proteina" },
  { name:"Claras de huevo",    emoji:"🥚", prot:11, fat:0,  carb:1,  kcal:52,  cat:"proteina" },
  { name:"Huevos enteros",     emoji:"🍳", prot:13, fat:11, carb:1,  kcal:155, cat:"proteina" },
  { name:"Pollo / Pavo",       emoji:"🍗", prot:23, fat:2,  carb:0,  kcal:110, cat:"proteina" },
  { name:"Ternera (magra)",    emoji:"🥩", prot:21, fat:6,  carb:0,  kcal:160, cat:"proteina" },
  { name:"Pescado blanco",     emoji:"🐟", prot:18, fat:1,  carb:0,  kcal:82,  cat:"proteina" },
  { name:"Gambas",             emoji:"🍤", prot:20, fat:1,  carb:1,  kcal:95,  cat:"proteina" },
  { name:"Salmón ahumado",     emoji:"🐠", prot:21, fat:10, carb:0,  kcal:180, cat:"proteina" },
  { name:"Jamón serrano",      emoji:"🥓", prot:28, fat:8,  carb:0,  kcal:190, cat:"proteina" },
  { name:"Yogur de proteína",  emoji:"🥛", prot:10, fat:0,  carb:5,  kcal:60,  cat:"proteina" },
  // Carbohidratos
  { name:"Arroz (seco)",       emoji:"🍚", prot:7,  fat:1,  carb:78, kcal:350, cat:"carbohidrato" },
  { name:"Pasta (seca)",       emoji:"🍝", prot:12, fat:2,  carb:72, kcal:355, cat:"carbohidrato" },
  { name:"Avena",              emoji:"🌾", prot:13, fat:7,  carb:60, kcal:365, cat:"carbohidrato" },
  { name:"Pan",                emoji:"🍞", prot:8,  fat:2,  carb:48, kcal:240, cat:"carbohidrato" },
  { name:"Patata",             emoji:"🥔", prot:2,  fat:0,  carb:17, kcal:77,  cat:"carbohidrato" },
  { name:"Boniato",            emoji:"🍠", prot:2,  fat:0,  carb:20, kcal:86,  cat:"carbohidrato" },
  { name:"Crema de arroz",     emoji:"🍚", prot:7,  fat:1,  carb:80, kcal:360, cat:"carbohidrato" },
  { name:"Corn Flakes 0%",     emoji:"🌽", prot:7,  fat:1,  carb:84, kcal:370, cat:"carbohidrato" },
  { name:"Tortitas de trigo",  emoji:"🫓", prot:9,  fat:7,  carb:45, kcal:280, cat:"carbohidrato" },
  { name:"Fruta (media)",      emoji:"🍎", prot:1,  fat:0,  carb:15, kcal:65,  cat:"carbohidrato" },
  { name:"Frutos rojos",       emoji:"🫐", prot:1,  fat:0,  carb:10, kcal:45,  cat:"carbohidrato" },
  // Grasas
  { name:"AOVE (Aceite)",      emoji:"🫒", prot:0,  fat:100,carb:0,  kcal:884, cat:"grasa" },
  { name:"Crema cacahuete",    emoji:"🥜", prot:24, fat:50, carb:15, kcal:600, cat:"grasa" },
  { name:"Frutos secos",       emoji:"🥜", prot:20, fat:54, carb:7,  kcal:600, cat:"grasa" },
  { name:"Aguacate",           emoji:"🥑", prot:2,  fat:15, carb:8,  kcal:160, cat:"grasa" },
  { name:"Chocolate 85%",      emoji:"🍫", prot:9,  fat:45, carb:19, kcal:580, cat:"grasa" },
  { name:"Queso Havarti",      emoji:"🧀", prot:20, fat:30, carb:1,  kcal:350, cat:"grasa" },
];

// ─── Exercise database ────────────────────────────────────────────────────────
const EXERCISE_DB = [
  // Pecho
  { name:"Press banca con barra",          emoji:"🏋️", muscle:"pecho",   sets:"4", reps:"8-10", rest:"90s" },
  { name:"Press banca con mancuernas",     emoji:"🏋️", muscle:"pecho",   sets:"4", reps:"8-12", rest:"90s" },
  { name:"Press inclinado con mancuernas", emoji:"🏋️", muscle:"pecho",   sets:"4", reps:"8-12", rest:"90s" },
  { name:"Press declinado",                emoji:"🏋️", muscle:"pecho",   sets:"3", reps:"10",   rest:"90s" },
  { name:"Aperturas en banca",             emoji:"💪", muscle:"pecho",   sets:"3", reps:"12",   rest:"60s" },
  { name:"Aperturas en polea",             emoji:"💪", muscle:"pecho",   sets:"3", reps:"12-15", rest:"60s" },
  { name:"Fondos en paralelas",            emoji:"💪", muscle:"pecho",   sets:"4", reps:"8-12", rest:"90s" },
  { name:"Peck Deck (contractora)",        emoji:"💪", muscle:"pecho",   sets:"3", reps:"12-15", rest:"60s" },
  { name:"Press en máquina Smith",         emoji:"🏋️", muscle:"pecho",   sets:"4", reps:"10",   rest:"90s" },
  // Espalda
  { name:"Dominadas",                      emoji:"🤸", muscle:"espalda", sets:"4", reps:"6-10", rest:"120s" },
  { name:"Jalón al pecho polea alta",      emoji:"💪", muscle:"espalda", sets:"4", reps:"10-12", rest:"90s" },
  { name:"Remo con barra",                 emoji:"🏋️", muscle:"espalda", sets:"4", reps:"8-10", rest:"90s" },
  { name:"Remo con mancuerna a una mano",  emoji:"💪", muscle:"espalda", sets:"3", reps:"10-12", rest:"60s" },
  { name:"Remo en polea baja",             emoji:"💪", muscle:"espalda", sets:"4", reps:"10-12", rest:"90s" },
  { name:"Peso muerto convencional",       emoji:"🏋️", muscle:"espalda", sets:"4", reps:"5-8",  rest:"120s" },
  { name:"Peso muerto rumano",             emoji:"🏋️", muscle:"espalda", sets:"4", reps:"8-10", rest:"90s" },
  { name:"Remo T-bar",                     emoji:"🏋️", muscle:"espalda", sets:"4", reps:"10",   rest:"90s" },
  { name:"Pullover con mancuerna",         emoji:"💪", muscle:"espalda", sets:"3", reps:"12",   rest:"60s" },
  // Piernas
  { name:"Sentadilla con barra",           emoji:"🏋️", muscle:"piernas", sets:"4", reps:"8-10", rest:"120s" },
  { name:"Sentadilla frontal",             emoji:"🏋️", muscle:"piernas", sets:"4", reps:"8-10", rest:"120s" },
  { name:"Prensa inclinada",               emoji:"🦵", muscle:"piernas", sets:"4", reps:"10-12", rest:"90s" },
  { name:"Extensiones de cuádriceps",      emoji:"🦵", muscle:"piernas", sets:"3", reps:"12-15", rest:"60s" },
  { name:"Curl femoral tumbado",           emoji:"🦵", muscle:"piernas", sets:"3", reps:"12",   rest:"60s" },
  { name:"Curl femoral de pie",            emoji:"🦵", muscle:"piernas", sets:"3", reps:"12",   rest:"60s" },
  { name:"Zancadas con mancuernas",        emoji:"🦵", muscle:"piernas", sets:"3", reps:"12/lado", rest:"90s" },
  { name:"Sentadilla búlgara",             emoji:"🦵", muscle:"piernas", sets:"3", reps:"10/lado", rest:"90s" },
  { name:"Hack squat",                     emoji:"🏋️", muscle:"piernas", sets:"4", reps:"10",   rest:"90s" },
  { name:"Gemelos de pie",                 emoji:"🦵", muscle:"piernas", sets:"4", reps:"15-20", rest:"45s" },
  { name:"Gemelos sentado",                emoji:"🦵", muscle:"piernas", sets:"4", reps:"15-20", rest:"45s" },
  // Glúteos
  { name:"Hip Thrust con barra",           emoji:"🍑", muscle:"gluteos", sets:"4", reps:"10-12", rest:"90s" },
  { name:"Hip Thrust con mancuerna",       emoji:"🍑", muscle:"gluteos", sets:"4", reps:"12",   rest:"60s" },
  { name:"Patada de glúteo en polea",      emoji:"🍑", muscle:"gluteos", sets:"3", reps:"12-15", rest:"60s" },
  { name:"Puente de glúteos",              emoji:"🍑", muscle:"gluteos", sets:"3", reps:"15",   rest:"45s" },
  { name:"Abducción de cadera en máquina", emoji:"🍑", muscle:"gluteos", sets:"3", reps:"15",   rest:"45s" },
  { name:"Peso muerto sumo",               emoji:"🏋️", muscle:"gluteos", sets:"4", reps:"8-10", rest:"90s" },
  { name:"Glute kickback con tobillera",   emoji:"🍑", muscle:"gluteos", sets:"3", reps:"15/lado", rest:"45s" },
  { name:"Step-up con mancuernas",         emoji:"🍑", muscle:"gluteos", sets:"3", reps:"12/lado", rest:"60s" },
  // Hombro
  { name:"Press militar con barra",        emoji:"🏋️", muscle:"hombro",  sets:"4", reps:"8-10", rest:"90s" },
  { name:"Press militar con mancuernas",   emoji:"🏋️", muscle:"hombro",  sets:"4", reps:"10",   rest:"90s" },
  { name:"Elevaciones laterales",          emoji:"💪", muscle:"hombro",  sets:"4", reps:"12-15", rest:"45s" },
  { name:"Elevaciones frontales",          emoji:"💪", muscle:"hombro",  sets:"3", reps:"12",   rest:"45s" },
  { name:"Pájaros (pose prone reverse)",   emoji:"💪", muscle:"hombro",  sets:"3", reps:"12-15", rest:"45s" },
  { name:"Face pull en polea",             emoji:"💪", muscle:"hombro",  sets:"3", reps:"15",   rest:"45s" },
  { name:"Remo al mentón",                 emoji:"💪", muscle:"hombro",  sets:"3", reps:"10-12", rest:"60s" },
  // Brazo
  { name:"Curl bíceps con barra",          emoji:"💪", muscle:"brazo",   sets:"4", reps:"10",   rest:"60s" },
  { name:"Curl bíceps con mancuernas",     emoji:"💪", muscle:"brazo",   sets:"3", reps:"12",   rest:"60s" },
  { name:"Curl martillo",                  emoji:"💪", muscle:"brazo",   sets:"3", reps:"12",   rest:"60s" },
  { name:"Curl predicador",                emoji:"💪", muscle:"brazo",   sets:"3", reps:"10-12", rest:"60s" },
  { name:"Curl bíceps en polea",           emoji:"💪", muscle:"brazo",   sets:"3", reps:"12-15", rest:"45s" },
  { name:"Press francés tumbado",          emoji:"💪", muscle:"brazo",   sets:"3", reps:"10-12", rest:"60s" },
  { name:"Extensiones tríceps polea",      emoji:"💪", muscle:"brazo",   sets:"3", reps:"12-15", rest:"45s" },
  { name:"Tríceps cuerda en polea",        emoji:"💪", muscle:"brazo",   sets:"3", reps:"12-15", rest:"45s" },
  { name:"Fondos de tríceps en banco",     emoji:"💪", muscle:"brazo",   sets:"3", reps:"12",   rest:"60s" },
  // Core
  { name:"Plancha abdominal",              emoji:"🧘", muscle:"core",    sets:"3", reps:"30-60s", rest:"30s" },
  { name:"Plancha lateral",                emoji:"🧘", muscle:"core",    sets:"3", reps:"30s/lado", rest:"30s" },
  { name:"Crunch abdominal",               emoji:"🧘", muscle:"core",    sets:"3", reps:"15-20", rest:"30s" },
  { name:"Elevación de piernas colgado",   emoji:"🧘", muscle:"core",    sets:"3", reps:"12-15", rest:"45s" },
  { name:"Rueda abdominal (ab wheel)",     emoji:"🧘", muscle:"core",    sets:"3", reps:"10-12", rest:"60s" },
  { name:"Crunch en polea alta",           emoji:"🧘", muscle:"core",    sets:"3", reps:"15",   rest:"45s" },
  { name:"Mountain climbers",              emoji:"🧘", muscle:"core",    sets:"3", reps:"30s",  rest:"30s" },
  // Cardio
  { name:"Cinta — caminata inclinada",     emoji:"🏃", muscle:"cardio",  sets:"1", reps:"30min", rest:"-" },
  { name:"Cinta — running continuo",       emoji:"🏃", muscle:"cardio",  sets:"1", reps:"20-30min", rest:"-" },
  { name:"Bicicleta estática",             emoji:"🚴", muscle:"cardio",  sets:"1", reps:"30min", rest:"-" },
  { name:"Elíptica",                       emoji:"🏃", muscle:"cardio",  sets:"1", reps:"25-30min", rest:"-" },
  { name:"HIIT (30s/30s)",                 emoji:"🏃", muscle:"cardio",  sets:"10", reps:"30s", rest:"30s" },
  { name:"Stepper",                        emoji:"🏃", muscle:"cardio",  sets:"1", reps:"20-30min", rest:"-" },
];

const MUSCLE_GROUPS = [
  { key: "pecho",   label: "🏋️ Pecho",  color: "#e05a5a" },
  { key: "espalda", label: "💪 Espalda", color: "#e58cc4" },
  { key: "piernas", label: "🦵 Piernas", color: "#f0a030" },
  { key: "gluteos", label: "🍑 Glúteos", color: "#e05a8a" },
  { key: "hombro",  label: "💪 Hombro", color: "#a78bfa" },
  { key: "brazo",   label: "💪 Brazo",  color: "#c45a9e" },
  { key: "core",    label: "🧘 Core",   color: "#8ac942" },
  { key: "cardio",  label: "🏃 Cardio", color: "#e58cc4" },
  { key: "otro",    label: "💪 Otro",   color: "#a8a8a8" },
];

// ─── AEditDiet — admin diet editor (v2.0 — auto sections + auto macros) ──────
const AEditDiet = ({ client, diet: init, db, setDb }) => {
  const { customFoods } = useApp();
  const emptyDiet = { name:"", meals:[] };
  // Nulos anidados fuera (meals/sections/items/components pueden venir null de BD)
  const normalizeDiet = dt => {
    const base = { ...emptyDiet, ...(dt && typeof dt === "object" ? dt : {}) };
    return { ...base, meals: asArray(base.meals).filter(Boolean).map(m => ({ ...m,
      sections: asArray(m.sections).filter(Boolean).map(sec => ({ ...sec,
        items: asArray(sec.items).filter(Boolean).map(i => ({ ...i,
          components: Array.isArray(i.components) ? i.components.filter(Boolean) : i.components })) })) })) };
  };
  const [d, setD] = useState(() => normalizeDiet(init));
  // Base GUARDADA para persistir el PDF sin arrastrar cambios del editor
  const savedDietRef = useRef(normalizeDiet(init));
  useEffect(() => { savedDietRef.current = normalizeDiet(init); }, [init]);
  const [saved, setSaved] = useState(false);
  const [openMeal, setOpenMeal] = useState(null);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [pdfError, setPdfError] = useState("");
  const pdfInputRef = useRef(null);
  useEffect(() => { setD(normalizeDiet(init)); setSaved(false); setOpenMeal(null); }, [client.id]);

  // Combined food DB: built-in + custom
  const ALL_FOODS = [...FOOD_DB, ...(customFoods || []).map(f => ({
    name: f.name, emoji: f.emoji || "🍽️",
    prot: +f.prot, carb: +f.carb, fat: +f.fat, kcal: +f.kcal,
    cat: f.cat, custom: true,
  }))];

  // Auto-calculate totals — only counts first option (A) of each section since options are alternatives
  const totals = (() => {
    let kcal = 0, prot = 0, carb = 0, fat = 0;
    (d.meals || []).forEach(m => {
      (m.sections || []).forEach(s => {
        const firstItem = s.items?.[0];
        if (firstItem?.macros) {
          kcal += +firstItem.macros.kcal || 0;
          prot += +firstItem.macros.prot || 0;
          carb += +firstItem.macros.carb || 0;
          fat  += +firstItem.macros.fat  || 0;
        }
      });
    });
    return { kcal: Math.round(kcal), prot: prot.toFixed(0), carb: carb.toFixed(0), fat: fat.toFixed(0) };
  })();

  const save = async () => {
    // Strip empty veggies/fruits sections to keep stored diets clean.
    // Other sections (protein/carbs/fat) are kept even if empty for backwards compat.
    const cleanedMeals = (d.meals || []).map(m => ({
      ...m,
      sections: (m.sections || []).filter(s => {
        if ((s.type === "veggies" || s.type === "fruits") && (!s.items || s.items.length === 0)) return false;
        return true;
      }),
    }));
    const dietToSave = { ...d, meals: cleanedMeals };
    const dietWithTotals = { ...dietToSave, calories: +totals.kcal, protein: +totals.prot, carbs: +totals.carb, fat: +totals.fat };
    const res = await sb.upsert("client_data", { client_id: client.id, diet_json: dietWithTotals, updated_at: new Date().toISOString() });
    if (!res) return alert(sbErr("No se pudo guardar la dieta"));
    savedDietRef.current = dietWithTotals;
    setDb(p=>({...p,diets:{...p.diets,[client.id]:dietWithTotals}}));
    setSaved(true); setTimeout(()=>setSaved(false),2000);
  };

  // ─── Dieta en PDF: subir a Supabase Storage (bucket checkin-photos, carpeta dietas/) ───
  // Persiste SOLO el cambio de PDF sobre la base guardada; en el editor solo
  // se refleja el campo PDF, sin guardar cambios sin guardar del editor.
  const persistDietPdf = async (pdf) => {
    const base = stripPdfFields(savedDietRef.current);
    const nextDiet = pdf
      ? { ...base, name: base.name || "Dieta", meals: asArray(base.meals), ...pdf }
      : { ...base, meals: asArray(base.meals) };
    const res = await sb.upsert("client_data", { client_id: client.id, diet_json: nextDiet, updated_at: new Date().toISOString() });
    if (!res) { setPdfError(sbErr("No se pudo guardar la dieta")); return false; }
    savedDietRef.current = nextDiet;
    setDb(p=>({...p,diets:{...p.diets,[client.id]:nextDiet}}));
    setD(prev => pdf ? { ...stripPdfFields(prev), ...pdf } : stripPdfFields(prev));
    return true;
  };

  const uploadDietPdf = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
      setPdfError("Solo se aceptan archivos PDF.");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setPdfError("El PDF pesa más de 20 MB.");
      return;
    }
    setPdfError("");
    setPdfUploading(true);
    const path = `dietas/${client.id}/dieta-${newId("")}.pdf`;
    try {
      const res = await fetchWithTimeout(`${SB_URL}/storage/v1/object/checkin-photos/${path}`, {
        method: "POST",
        headers: { "apikey": SB_KEY, "Authorization": `Bearer ${SB_KEY}`, "Content-Type": "application/pdf", "x-upsert": "true" },
        body: file,
      }, 120000);
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Storage ${res.status}: ${errText.slice(0, 200)}`);
      }
      const pdfUrl = `${SB_URL}/storage/v1/object/public/checkin-photos/${path}`;
      const oldUrl = savedDietRef.current?.pdf_url || d.pdf_url;
      const ok = await persistDietPdf({ pdf_url: pdfUrl, pdf_name: file.name, pdf_uploaded_at: new Date().toISOString() });
      if (!ok) { await deleteStoragePath(path); return; }
      if (oldUrl && oldUrl !== pdfUrl) await deleteStorageUrl(oldUrl);
      setSaved(true); setTimeout(()=>setSaved(false),2000);
    } catch (err) {
      setPdfError("No se pudo subir el PDF. " + (err?.message || ""));
      logError("diet_pdf.upload", err?.message || String(err), `client=${client.id}`, err?.stack || "");
    } finally {
      setPdfUploading(false);
    }
  };

  const removeDietPdf = async () => {
    const oldUrl = savedDietRef.current?.pdf_url || d.pdf_url;
    if (!oldUrl) return;
    if (!confirm("¿Quitar el PDF de dieta asignado? La clienta dejará de verlo.")) return;
    setPdfError("");
    const ok = await persistDietPdf(null);
    if (!ok) return;
    await deleteStorageUrl(oldUrl);
  };

  // Create meal with default 3 sections: protein / carb / fat
  const addMeal = () => {
    const id = newId("m-");
    const newMeal = {
      id, title: `Comida ${(d.meals?.length || 0) + 1}`, subtitle: "", time: "",
      sections: [
        { id: newId("s-"), type: "protein", title: "Proteínas", items: [] },
        { id: newId("s-"), type: "carbs",   title: "Hidratos",  items: [] },
        { id: newId("s-"), type: "fat",     title: "Grasas",    items: [] },
        { id: newId("s-"), type: "veggies", title: "Verduras",  items: [] },
        { id: newId("s-"), type: "fruits",  title: "Frutas",    items: [] },
      ],
    };
    setD(p => ({ ...p, meals: [...(p.meals || []), newMeal] }));
    setOpenMeal(id);
  };
  const rmMeal = id => setD(p => ({ ...p, meals: p.meals.filter(m => m.id !== id) }));
  const updMeal = (id, k, v) => setD(p => ({ ...p, meals: p.meals.map(m => m.id === id ? { ...m, [k]: v } : m) }));

  // Add food item from database with automatic macros
  const addFoodItem = (mealId, secId, food, grams) => {
    const g = +grams || 100;
    const macros = {
      kcal: Math.round((food.kcal * g) / 100),
      prot: ((food.prot * g) / 100).toFixed(1),
      carb: ((food.carb * g) / 100).toFixed(1),
      fat:  ((food.fat  * g) / 100).toFixed(1),
    };
    const iid = newId("i-");
    const newItem = { id: iid, name: food.name, emoji: food.emoji, amount: `${g}g`, grams: g, foodName: food.name, macros };

    setD(p => ({ ...p, meals: (p.meals || []).map(m => {
      if (m.id !== mealId) return m;
      const sections = m.sections || [];
      // Section already exists
      if (sections.find(s => s.id === secId)) {
        return { ...m, sections: sections.map(s => s.id !== secId ? s : { ...s, items: [...s.items, newItem] }) };
      }
      // Section is a placeholder — materialize it
      const match = secId.match(/^s-(\w+)-/);
      if (match) {
        const type = match[1];
        const titleMap = { protein: "Proteínas", carbs: "Hidratos", fat: "Grasas", veggies: "Verduras", fruits: "Frutas" };
        return { ...m, sections: [...sections, { id: "s-" + type + "-" + mealId, type, title: titleMap[type] || type, items: [newItem] }] };
      }
      return m;
    }) }));
  };

  // Add a second+ component to an existing option (makes it a combination)
  const addComponentToItem = (mealId, secId, iid, food, grams) => {
    const g = +grams || 100;
    const newComponent = {
      id: newId("c-"),
      foodName: food.name, name: food.name, emoji: food.emoji,
      grams: g,
      macros: {
        kcal: Math.round((food.kcal * g) / 100),
        prot: ((food.prot * g) / 100).toFixed(1),
        carb: ((food.carb * g) / 100).toFixed(1),
        fat:  ((food.fat  * g) / 100).toFixed(1),
      },
    };
    setD(p => ({ ...p, meals: p.meals.map(m => m.id !== mealId ? m : { ...m, sections: m.sections.map(s => s.id !== secId ? s : { ...s, items: s.items.map(i => {
      if (i.id !== iid) return i;
      // Initialize components with the current item if not present
      const existingComponents = i.components || [{ id: "c0_" + i.id, foodName: i.foodName, name: i.name, emoji: i.emoji, grams: i.grams, macros: i.macros }];
      const allComponents = [...existingComponents, newComponent];
      // Sum macros
      const totalMacros = allComponents.reduce((acc, c) => ({
        kcal: acc.kcal + (+c.macros?.kcal || 0),
        prot: +(acc.prot + (+c.macros?.prot || 0)).toFixed(1),
        carb: +(acc.carb + (+c.macros?.carb || 0)).toFixed(1),
        fat:  +(acc.fat  + (+c.macros?.fat  || 0)).toFixed(1),
      }), { kcal: 0, prot: 0, carb: 0, fat: 0 });
      return { ...i, components: allComponents, macros: {
        kcal: Math.round(totalMacros.kcal),
        prot: totalMacros.prot.toFixed(1),
        carb: totalMacros.carb.toFixed(1),
        fat: totalMacros.fat.toFixed(1),
      } };
    }) }) }) }));
  };

  // Update grams of a specific component within a combined option
  const updComponentGrams = (mealId, secId, iid, compId, newGrams) => {
    setD(p => ({ ...p, meals: p.meals.map(m => m.id !== mealId ? m : { ...m, sections: m.sections.map(s => s.id !== secId ? s : { ...s, items: s.items.map(i => {
      if (i.id !== iid || !i.components) return i;
      const updatedComponents = i.components.map(c => {
        if (c.id !== compId) return c;
        const food = ALL_FOODS.find(f => f.name === c.foodName);
        if (!food) return { ...c, grams: +newGrams };
        const g = +newGrams || 0;
        return { ...c, grams: g, macros: {
          kcal: Math.round((food.kcal * g) / 100),
          prot: ((food.prot * g) / 100).toFixed(1),
          carb: ((food.carb * g) / 100).toFixed(1),
          fat:  ((food.fat  * g) / 100).toFixed(1),
        } };
      });
      const totalMacros = updatedComponents.reduce((acc, c) => ({
        kcal: acc.kcal + (+c.macros?.kcal || 0),
        prot: +(acc.prot + (+c.macros?.prot || 0)).toFixed(1),
        carb: +(acc.carb + (+c.macros?.carb || 0)).toFixed(1),
        fat:  +(acc.fat  + (+c.macros?.fat  || 0)).toFixed(1),
      }), { kcal: 0, prot: 0, carb: 0, fat: 0 });
      return { ...i, components: updatedComponents, macros: {
        kcal: Math.round(totalMacros.kcal),
        prot: totalMacros.prot.toFixed(1),
        carb: totalMacros.carb.toFixed(1),
        fat: totalMacros.fat.toFixed(1),
      } };
    }) }) }) }));
  };

  // Remove a component from a combined option
  const rmComponent = (mealId, secId, iid, compId) => {
    setD(p => ({ ...p, meals: p.meals.map(m => m.id !== mealId ? m : { ...m, sections: m.sections.map(s => s.id !== secId ? s : { ...s, items: s.items.map(i => {
      if (i.id !== iid || !i.components) return i;
      const remaining = i.components.filter(c => c.id !== compId);
      if (remaining.length === 0) return i; // Can't remove last component this way
      if (remaining.length === 1) {
        // Convert back to simple item
        const c = remaining[0];
        return { ...i, components: undefined, name: c.name, emoji: c.emoji, foodName: c.foodName, grams: c.grams, amount: `${c.grams}g`, macros: c.macros };
      }
      const totalMacros = remaining.reduce((acc, c) => ({
        kcal: acc.kcal + (+c.macros?.kcal || 0),
        prot: +(acc.prot + (+c.macros?.prot || 0)).toFixed(1),
        carb: +(acc.carb + (+c.macros?.carb || 0)).toFixed(1),
        fat:  +(acc.fat  + (+c.macros?.fat  || 0)).toFixed(1),
      }), { kcal: 0, prot: 0, carb: 0, fat: 0 });
      return { ...i, components: remaining, macros: {
        kcal: Math.round(totalMacros.kcal),
        prot: totalMacros.prot.toFixed(1),
        carb: totalMacros.carb.toFixed(1),
        fat: totalMacros.fat.toFixed(1),
      } };
    }) }) }) }));
  };

  const rmItem = (mealId, secId, iid) => setD(p => ({ ...p, meals: p.meals.map(m => m.id !== mealId ? m : { ...m, sections: m.sections.map(s => s.id !== secId ? s : { ...s, items: s.items.filter(i => i.id !== iid) }) }) }));

  const updItemGrams = (mealId, secId, iid, newGrams) => {
    setD(p => ({ ...p, meals: p.meals.map(m => m.id !== mealId ? m : { ...m, sections: m.sections.map(s => s.id !== secId ? s : { ...s, items: s.items.map(i => {
      if (i.id !== iid) return i;
      const food = ALL_FOODS.find(f => f.name === i.foodName);
      if (!food) return { ...i, amount: `${newGrams}g`, grams: +newGrams };
      const g = +newGrams || 0;
      return { ...i, amount: `${g}g`, grams: g, macros: {
        kcal: Math.round((food.kcal * g) / 100),
        prot: ((food.prot * g) / 100).toFixed(1),
        carb: ((food.carb * g) / 100).toFixed(1),
        fat:  ((food.fat  * g) / 100).toFixed(1),
      } };
    }) }) }) }));
  };

  const si = { background:t.bg, border:`1px solid ${t.border}`, borderRadius:8, padding:"8px 10px", color:t.text, fontSize:12, fontFamily:"inherit", outline:"none" };

  // Map section type to category label and color
  const secConfig = {
    protein: { label: "🥩 Proteínas", cat: "proteina",     color: "#e05a5a", border: "rgba(224,90,90,0.25)" },
    carbs:   { label: "🍚 Hidratos",  cat: "carbohidrato", color: "#f0a030", border: "rgba(240,160,48,0.25)" },
    fat:     { label: "🥑 Grasas",    cat: "grasa",        color: "#8ac942", border: "rgba(138,201,66,0.25)" },
    veggies: { label: "🥗 Verduras",  cat: "verdura",      color: "#5fb98e", border: "rgba(95,185,142,0.25)" },
    fruits:  { label: "🍓 Frutas",    cat: "fruta",        color: "#e58cc4", border: "rgba(229,140,196,0.25)" },
  };

  // Helper: calculate macros for a food + grams
  const calcMacros = (foodName, grams) => {
    const food = ALL_FOODS.find(f => f.name === foodName);
    if (!food) return null;
    const g = +grams;
    return {
      kcal: Math.round((food.kcal * g) / 100),
      prot: ((food.prot * g) / 100).toFixed(1),
      carb: ((food.carb * g) / 100).toFixed(1),
      fat:  ((food.fat  * g) / 100).toFixed(1),
    };
  };

  // Helper: create a food item
  const mkItem = (foodName, grams) => {
    const food = ALL_FOODS.find(f => f.name === foodName);
    if (!food) return null;
    return {
      id: newId("i-"),
      name: food.name, emoji: food.emoji, amount: `${grams}g`, grams: +grams,
      foodName: food.name, macros: calcMacros(foodName, grams),
    };
  };

  // Generate base diet — woman 1800 kcal
  // Default meals — used as fallback if Supabase is empty
  const DEFAULT_FEMALE_MEALS = () => [
    { id: "m1", title: "Comida 1", subtitle: "Desayuno", time: "08:00",
      sections: [
        { id: "s-p-m1", type: "protein", title: "Proteínas", items: [mkItem("Claras de huevo", 200), mkItem("Huevos enteros", 100)].filter(Boolean) },
        { id: "s-c-m1", type: "carbs",   title: "Hidratos",  items: [mkItem("Avena", 50), mkItem("Pan", 60)].filter(Boolean) },
        { id: "s-f-m1", type: "fat",     title: "Grasas",    items: [mkItem("Crema cacahuete", 15), mkItem("Aguacate", 50)].filter(Boolean) },
      ],
    },
    { id: "m2", title: "Comida 2", subtitle: "Almuerzo", time: "14:00",
      sections: [
        { id: "s-p-m2", type: "protein", title: "Proteínas", items: [mkItem("Pollo / Pavo", 130), mkItem("Ternera (magra)", 120)].filter(Boolean) },
        { id: "s-c-m2", type: "carbs",   title: "Hidratos",  items: [mkItem("Arroz (seco)", 70), mkItem("Pasta (seca)", 65)].filter(Boolean) },
        { id: "s-f-m2", type: "fat",     title: "Grasas",    items: [mkItem("AOVE (Aceite)", 10), mkItem("Aguacate", 60)].filter(Boolean) },
      ],
    },
    { id: "m3", title: "Comida 3", subtitle: "Cena", time: "21:00",
      sections: [
        { id: "s-p-m3", type: "protein", title: "Proteínas", items: [mkItem("Pescado blanco", 180), mkItem("Salmón ahumado", 120)].filter(Boolean) },
        { id: "s-c-m3", type: "carbs",   title: "Hidratos",  items: [mkItem("Patata", 250), mkItem("Boniato", 220)].filter(Boolean) },
        { id: "s-f-m3", type: "fat",     title: "Grasas",    items: [mkItem("AOVE (Aceite)", 10), mkItem("Queso Havarti", 25)].filter(Boolean) },
      ],
    },
    { id: "m4", title: "Comida Post-Entreno", subtitle: "Después del entrenamiento", time: "18:00",
      sections: [
        { id: "s-p-m4", type: "protein", title: "Proteínas", items: [mkItem("Whey Protein", 30), mkItem("Yogur de proteína", 200)].filter(Boolean) },
        { id: "s-c-m4", type: "carbs",   title: "Hidratos",  items: [mkItem("Crema de arroz", 50), mkItem("Corn Flakes 0%", 50)].filter(Boolean) },
        { id: "s-f-m4", type: "fat",     title: "Grasas",    items: [mkItem("Frutos secos", 30), mkItem("Chocolate 85%", 20)].filter(Boolean) },
      ],
    },
  ];

  const DEFAULT_MALE_MEALS = () => [
    { id: "m1", title: "Comida 1", subtitle: "Desayuno", time: "08:00",
      sections: [
        { id: "s-p-m1", type: "protein", title: "Proteínas", items: [mkItem("Claras de huevo", 250), mkItem("Huevos enteros", 150)].filter(Boolean) },
        { id: "s-c-m1", type: "carbs",   title: "Hidratos",  items: [mkItem("Avena", 80), mkItem("Pan", 100)].filter(Boolean) },
        { id: "s-f-m1", type: "fat",     title: "Grasas",    items: [mkItem("Crema cacahuete", 20), mkItem("Aguacate", 70)].filter(Boolean) },
      ],
    },
    { id: "m2", title: "Comida 2", subtitle: "Almuerzo", time: "14:00",
      sections: [
        { id: "s-p-m2", type: "protein", title: "Proteínas", items: [mkItem("Pollo / Pavo", 250), mkItem("Ternera (magra)", 230)].filter(Boolean) },
        { id: "s-c-m2", type: "carbs",   title: "Hidratos",  items: [mkItem("Arroz (seco)", 110), mkItem("Pasta (seca)", 100)].filter(Boolean) },
        { id: "s-f-m2", type: "fat",     title: "Grasas",    items: [mkItem("AOVE (Aceite)", 12), mkItem("Aguacate", 80)].filter(Boolean) },
      ],
    },
    { id: "m3", title: "Comida 3", subtitle: "Cena", time: "21:00",
      sections: [
        { id: "s-p-m3", type: "protein", title: "Proteínas", items: [mkItem("Pescado blanco", 300), mkItem("Salmón ahumado", 200)].filter(Boolean) },
        { id: "s-c-m3", type: "carbs",   title: "Hidratos",  items: [mkItem("Patata", 450), mkItem("Boniato", 400)].filter(Boolean) },
        { id: "s-f-m3", type: "fat",     title: "Grasas",    items: [mkItem("AOVE (Aceite)", 12), mkItem("Queso Havarti", 35)].filter(Boolean) },
      ],
    },
    { id: "m4", title: "Comida Post-Entreno", subtitle: "Después del entrenamiento", time: "18:00",
      sections: [
        { id: "s-p-m4", type: "protein", title: "Proteínas", items: [mkItem("Whey Protein", 60), mkItem("Yogur de proteína", 400)].filter(Boolean) },
        { id: "s-c-m4", type: "carbs",   title: "Hidratos",  items: [mkItem("Crema de arroz", 80), mkItem("Corn Flakes 0%", 80)].filter(Boolean) },
        { id: "s-f-m4", type: "fat",     title: "Grasas",    items: [mkItem("Frutos secos", 30), mkItem("Chocolate 85%", 25)].filter(Boolean) },
      ],
    },
  ];

  // Load base diet from Supabase, fallback to default
  const loadAndApplyBaseDiet = async (baseDietId, defaultMeals, name) => {
    if (d.meals && d.meals.length > 0) {
      if (!confirm("Esto sustituirá la dieta actual. ¿Continuar?")) return;
    }
    const rows = await sb.select("base_diets", `?id=eq.${baseDietId}`);
    if (!Array.isArray(rows)) {
      // Si falla la carga NO aplicar la de fábrica: podría pisar la personalizada
      alert("No se pudo cargar la dieta base guardada. No se ha aplicado nada; inténtalo de nuevo.");
      return;
    }
    let meals;
    if (rows.length && Array.isArray(rows[0].meals) && rows[0].meals.length > 0) {
      meals = normalizeDiet({ meals: rows[0].meals }).meals;
    } else {
      meals = defaultMeals();
    }
    setD(p => ({ ...p, name: p.name || name, meals }));
    setOpenMeal(meals[0]?.id);
  };

  const generateBase1800 = () => loadAndApplyBaseDiet("female-1800", DEFAULT_FEMALE_MEALS, "Dieta Base Mujer 1800 kcal");
  const generateBase3000 = () => loadAndApplyBaseDiet("male-3000",   DEFAULT_MALE_MEALS,   "Dieta Base Hombre 3000 kcal");

  // ─── Templates ─────────────────────────────────────────────────────────
  const { currentUser } = useApp();
  const [showTplList, setShowTplList] = useState(false);
  const [myTemplates, setMyTemplates] = useState([]);

  const saveAsTemplate = async () => {
    if (!d.meals || d.meals.length === 0) {
      alert("La dieta está vacía, no hay nada que guardar.");
      return;
    }
    const name = prompt("Nombre de la plantilla:", d.name || "");
    if (!name || !name.trim()) return;
    const genderOpt = prompt("¿Para qué género? Escribe: hombre / mujer / ambos", "ambos");
    if (genderOpt === null) return;
    const gender = { hombre: "male", mujer: "female", ambos: "any" }[normName(genderOpt)];
    if (!gender) return alert("Género no válido: escribe hombre, mujer o ambos. No se ha guardado la plantilla.");
    try {
      const res = await sb.insert("diet_templates", {
        id: newId(""), // uuid en BD: sin prefijo
        name: name.trim(),
        gender,
        diet_json: stripPdfFields(d),
        created_by: currentUser?.id || null,
        created_by_name: currentUser?.name || null,
      });
      if (!res) return alert(sbErr("No se pudo guardar la plantilla"));
      alert(`✓ Plantilla "${name}" guardada. Disponible para todos los admins.`);
    } catch (e) {
      alert("Error al guardar la plantilla: " + (e?.message || "desconocido"));
      logError("diet_template.save", e?.message || String(e), "Save template", e?.stack || "");
    }
  };

  const loadTemplates = async () => {
    try {
      // Filter by client gender if set
      let filter = "?order=created_at.desc";
      if (client.gender === "female") filter = "?gender=in.(female,any)&order=created_at.desc";
      if (client.gender === "male")   filter = "?gender=in.(male,any)&order=created_at.desc";
      const rows = await sb.select("diet_templates", filter);
      if (!Array.isArray(rows)) { alert("No se pudieron cargar las plantillas. Inténtalo de nuevo."); return; }
      setMyTemplates(rows);
      setShowTplList(true);
    } catch (e) {
      alert("Error al cargar plantillas");
    }
  };

  const applyTemplate = (tpl) => {
    if (d.meals && d.meals.length > 0) {
      if (!confirm(`Esto sustituirá la dieta actual con la plantilla "${tpl.name}". ¿Continuar?`)) return;
    }
    const diet = tpl.diet_json || {};
    // Generate new IDs so meals don't clash
    const newMeals = asArray(diet.meals).filter(Boolean).map(m => {
      const newMealId = newId("m-");
      return {
        ...m,
        id: newMealId,
        sections: asArray(m.sections).filter(Boolean).map(sec => ({
          ...sec,
          id: "s-" + sec.type + "-" + newMealId,
          items: asArray(sec.items).filter(Boolean).map(i => ({
            ...i,
            id: newId("i-"),
            components: Array.isArray(i.components)
              ? i.components.filter(Boolean).map(c => ({ ...c, id: newId("c-") }))
              : i.components,
          })),
        })),
      };
    });
    setD(p => ({
      ...p,
      name: diet.name || tpl.name,
      notes: diet.notes || "",
      meals: newMeals,
    }));
    setOpenMeal(newMeals[0]?.id);
    setShowTplList(false);
  };

  const deleteTemplate = async (tplId, tplName) => {
    if (!confirm(`¿Eliminar la plantilla "${tplName}"? Esta acción no se puede deshacer.`)) return;
    const ok = await sb.remove("diet_templates", "id", tplId);
    if (!ok) return alert(sbErr("No se pudo eliminar la plantilla"));
    setMyTemplates(p => p.filter(t => t.id !== tplId));
  };

  return (
    <div>
      {/* Dieta en PDF */}
      <div style={{ background: t.bgCard, border: `1.5px solid ${d.pdf_url ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 16 }}>
        <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 8 }}>📄 DIETA EN PDF</div>
        {d.pdf_url ? (
          <div>
            <div style={{ fontSize: 13, color: t.text, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.pdf_name || "dieta.pdf"}</div>
            {d.pdf_uploaded_at && (
              <div style={{ fontSize: 11, color: t.textSub, marginTop: 2 }}>
                Subido el {fmtDateEs(String(d.pdf_uploaded_at).slice(0, 10))}
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginTop: 12 }}>
              <a href={safeHttpsUrl(d.pdf_url) || "#"} target="_blank" rel="noopener noreferrer"
                style={{ background: `linear-gradient(135deg, ${t.accent}, ${t.accentDim})`, color: "#fff", borderRadius: 10, padding: "10px", fontSize: 12, fontWeight: 700, textDecoration: "none", display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center" }}>
                Ver PDF
              </a>
              <button onClick={() => pdfInputRef.current && pdfInputRef.current.click()} disabled={pdfUploading}
                style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 10, padding: "10px", cursor: pdfUploading ? "not-allowed" : "pointer", color: t.text, fontSize: 12, fontWeight: 700, fontFamily: "inherit", opacity: pdfUploading ? 0.5 : 1 }}>
                {pdfUploading ? "Subiendo…" : "Sustituir PDF"}
              </button>
              <button onClick={removeDietPdf} disabled={pdfUploading}
                style={{ background: t.dangerAlpha, border: "1.5px solid rgba(224,90,90,0.2)", borderRadius: 10, padding: "10px", cursor: pdfUploading ? "not-allowed" : "pointer", color: t.danger, fontSize: 12, fontWeight: 700, fontFamily: "inherit", opacity: pdfUploading ? 0.5 : 1 }}>
                Quitar PDF
              </button>
            </div>
          </div>
        ) : (
          <div>
            <div style={{ fontSize: 12, color: t.textSub, marginBottom: 12, lineHeight: 1.5 }}>
              Sube la dieta en PDF y la clienta la verá en su apartado de dieta.
            </div>
            <button onClick={() => pdfInputRef.current && pdfInputRef.current.click()} disabled={pdfUploading}
              style={{ width: "100%", background: `linear-gradient(135deg, ${t.accent}, ${t.accentDim})`, border: "none", borderRadius: 12, padding: "13px 22px", cursor: pdfUploading ? "not-allowed" : "pointer", color: "#fff", fontSize: 14, fontWeight: 700, fontFamily: "inherit", opacity: pdfUploading ? 0.5 : 1, boxShadow: `0 4px 16px ${t.accentGlow}` }}>
              {pdfUploading ? "Subiendo PDF…" : "Subir dieta en PDF"}
            </button>
          </div>
        )}
        {pdfError && <div style={{ fontSize: 12, color: t.danger, marginTop: 10, lineHeight: 1.5 }}>{pdfError}</div>}
        <input ref={pdfInputRef} type="file" accept="application/pdf,.pdf" onChange={uploadDietPdf} style={{ display: "none" }}/>
      </div>
    </div>
  );
};

// ─── FoodSelector — picks a food from a filtered list + grams ────────────────
const FoodSelector = ({ foods, onAdd, accentColor, nextLetter }) => {
  const [selectedName, setSelectedName] = useState("");
  const [grams, setGrams] = useState(100);

  const handleAdd = () => {
    const food = foods.find(f => f.name === selectedName);
    if (!food || !grams) return;
    onAdd(food, grams);
    setSelectedName(""); setGrams(100);
  };

  const si = { background: t.bg, border: `1px solid ${t.border}`, borderRadius: 8, padding: "10px 12px", color: t.text, fontSize: 13, fontFamily: "inherit", outline: "none" };

  return (
    <div style={{ background: "rgba(255,255,255,0.03)", border: `1.5px dashed ${t.border}`, borderRadius: 10, padding: 10, marginTop: 4 }}>
      <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.04em", marginBottom: 8 }}>+ AÑADIR OPCIÓN {nextLetter}</div>
      <select aria-label="Elige un alimento" value={selectedName} onChange={e => setSelectedName(e.target.value)}
        style={{ ...si, width: "100%", boxSizing: "border-box", marginBottom: 8, color: selectedName ? t.text : t.textDim }}>
        <option value="">Elige un alimento...</option>
        {foods.map(f => <option key={f.name} value={f.name}>{f.emoji} {f.name}</option>)}
      </select>
      {selectedName && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "center", marginBottom: 8 }}>
            <button onClick={() => setGrams(g => Math.max(0, (+g) - 5))}
              style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 8, width: 40, height: 40, cursor: "pointer", color: t.text, fontSize: 18, fontWeight: 900 }}>
              −
            </button>
            <div style={{ background: t.bgElevated, borderRadius: 8, padding: "8px 16px", minWidth: 80, textAlign: "center" }}>
              <div style={{ fontSize: 16, fontWeight: 900, color: accentColor, letterSpacing: "-0.02em" }}>{grams}<span style={{ fontSize: 11, color: t.textSub, fontWeight: 700, marginLeft: 2 }}>g</span></div>
            </div>
            <button onClick={() => setGrams(g => (+g) + 5)}
              style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 8, width: 40, height: 40, cursor: "pointer", color: t.text, fontSize: 18, fontWeight: 900 }}>
              +
            </button>
          </div>
          <button onClick={handleAdd}
            style={{ width: "100%", background: accentColor, border: "none", borderRadius: 8, padding: "10px", cursor: "pointer", color: "white", fontSize: 13, fontWeight: 800, fontFamily: "inherit" }}>
            ✓ Añadir Opción {nextLetter}
          </button>
        </>
      )}
    </div>
  );
};

// ─── AddComponentSelector — add another food to an existing option ───────────
const AddComponentSelector = ({ foods, onAdd, accentColor }) => {
  const [open, setOpen] = useState(false);
  const [selectedName, setSelectedName] = useState("");
  const [grams, setGrams] = useState(100);

  const handleAdd = () => {
    const food = foods.find(f => f.name === selectedName);
    if (!food || !grams) return;
    onAdd(food, grams);
    setSelectedName(""); setGrams(100); setOpen(false);
  };

  const si = { background: t.bg, border: `1px solid ${t.border}`, borderRadius: 8, padding: "8px 10px", color: t.text, fontSize: 12, fontFamily: "inherit", outline: "none" };

  if (!open) {
    return (
      <button onClick={() => setOpen(true)}
        style={{ width: "100%", background: "none", border: `1px dashed ${t.border}`, borderRadius: 8, padding: "8px 10px", marginTop: 6, cursor: "pointer", color: t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit" }}>
        + Añadir otro alimento a esta opción
      </button>
    );
  }

  return (
    <div style={{ background: "rgba(255,255,255,0.03)", border: `1.5px dashed ${t.border}`, borderRadius: 8, padding: 10, marginTop: 6 }}>
      <select aria-label="Elige un alimento" value={selectedName} onChange={e => setSelectedName(e.target.value)} autoFocus
        style={{ ...si, width: "100%", boxSizing: "border-box", marginBottom: 8 }}>
        <option value="">Elige un alimento...</option>
        {foods.map(f => <option key={f.name} value={f.name}>{f.emoji} {f.name}</option>)}
      </select>
      {selectedName && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8, justifyContent: "center" }}>
          <button onClick={() => setGrams(g => Math.max(0, (+g) - 5))}
            style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 6, width: 30, height: 30, cursor: "pointer", color: t.text, fontSize: 14, fontWeight: 900 }}>−</button>
          <div style={{ background: t.bgElevated, borderRadius: 6, padding: "6px 12px", minWidth: 60, textAlign: "center", fontSize: 13, fontWeight: 900, color: accentColor }}>{grams}<span style={{ fontSize: 10, color: t.textSub, marginLeft: 2 }}>g</span></div>
          <button onClick={() => setGrams(g => (+g) + 5)}
            style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 6, width: 30, height: 30, cursor: "pointer", color: t.text, fontSize: 14, fontWeight: 900 }}>+</button>
        </div>
      )}
      <div style={{ display: "flex", gap: 6 }}>
        <button onClick={handleAdd} disabled={!selectedName}
          style={{ flex: 1, background: selectedName ? accentColor : t.bgElevated, border: "none", borderRadius: 8, padding: "8px", cursor: selectedName ? "pointer" : "not-allowed", color: "white", fontSize: 12, fontWeight: 800, fontFamily: "inherit", opacity: selectedName ? 1 : 0.4 }}>
          ✓ Añadir
        </button>
        <button onClick={() => { setOpen(false); setSelectedName(""); }}
          style={{ background: "none", border: `1px solid ${t.border}`, borderRadius: 8, padding: "8px 12px", cursor: "pointer", color: t.textSub, fontSize: 11, fontFamily: "inherit" }}>
          Cancelar
        </button>
      </div>
    </div>
  );
};

const AWeightTab = ({ client, weights: rawWeights, db, setDb }) => {
  const weights = asArray(rawWeights);
  const [w, setW] = useState("");
  const [d, setD] = useState(localToday());
  const add = async () => {
    if (!isValidDateStr(d)) return alert("Pon una fecha válida");
    const wf=parseNum(w);
    const wErr = validateWeight(wf, { required: true });
    if (wErr) { alert(wErr); return; }
    const res = await saveWeightEntry(client.id, d, wf);
    if (!res) return alert(sbErr("No se pudo guardar el peso"));
    const entry = { date: d, weight: wf, ...(res[0]?.id ? { _sbId: res[0].id } : {}) };
    setDb(p=>({...p,weightHistory:{...p.weightHistory,[client.id]:[...(p.weightHistory[client.id]||[]).filter(e=>e.date!==d),entry].sort((a,b)=>(a.date||"").localeCompare(b.date||""))}}));
    setW("");
  };
  const rmEntry = async (entry) => {
    if (!confirm(`¿Borrar el registro de ${entry.weight} kg del ${fmtDateShort(entry.date)}?`)) return;
    const ok = entry._sbId
      ? await sb.remove("weight_entries", "id", entry._sbId)
      : await sbRemoveWhere("weight_entries", `client_id=eq.${encodeURIComponent(client.id)}&date=eq.${encodeURIComponent(entry.date)}`);
    if (!ok) return alert(sbErr("No se pudo borrar el registro"));
    setDb(p=>{ const list = p.weightHistory[client.id]||[];
      const idx = entry._sbId ? list.findIndex(e=>e._sbId===entry._sbId) : list.findIndex(e=>e.date===entry.date && e.weight===entry.weight);
      return {...p,weightHistory:{...p.weightHistory,[client.id]:list.filter((_,j)=>j!==idx)}}; });
  };
  return (
    <div style={{display:"flex",flexDirection:"column",gap:14}}>
      <Card accent><WeightChart data={weights}/></Card>
      <Card>
        <div style={{fontSize:11,color:t.textSub,fontWeight:700,letterSpacing:"0.06em",marginBottom:12}}>AÑADIR REGISTRO</div>
        <div style={{display:"flex",gap:8}}>
          <input type="date" aria-label="Fecha del registro" value={d} onChange={e=>setD(e.target.value)}
            style={{flex:1,background:t.bgInput,border:`1.5px solid ${t.border}`,borderRadius:12,padding:"12px 14px",color:t.text,fontSize:13,fontFamily:"inherit",outline:"none"}}/>
          <input type="number" inputMode="decimal" step="0.1" aria-label="Peso en kilos" value={w} onChange={e=>setW(e.target.value)} placeholder="kg"
            style={{width:80,background:t.bgInput,border:`1.5px solid ${t.border}`,borderRadius:12,padding:"12px 14px",color:t.text,fontSize:14,fontFamily:"inherit",outline:"none"}}/>
          <Btn onClick={add} aria-label="Añadir registro de peso" style={{paddingLeft:16,paddingRight:16}}><Icon n="plus" s={17}/></Btn>
        </div>
      </Card>
      <Card>
        {weights.length === 0 && <div style={{ color: t.textSub, fontSize: 14, padding: "8px 0" }}>Sin registros de peso todavía.</div>}
        {[...weights].reverse().map((entry, i) => (
          <div key={`${entry.date}-${entry.weight}-${i}`} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"13px 0",borderBottom:i<weights.length-1?`1px solid ${t.border}`:"none"}}>
            <span style={{fontSize:14,color:t.textSub}}>{fmtDateShort(entry.date)}</span>
            <div style={{display:"flex",gap:14,alignItems:"center"}}>
              <span style={{fontSize:16,fontWeight:800,color:t.text}}>{entry.weight} <span style={{fontSize:12,color:t.textDim,fontWeight:400}}>kg</span></span>
              <button onClick={() => rmEntry(entry)} aria-label="Borrar registro de peso"
                style={{background:"none",border:"none",cursor:"pointer",color:t.textDim,minWidth:40,minHeight:40,display:"flex",alignItems:"center",justifyContent:"center"}}><Icon n="trash" s={14}/></button>
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
};

const ANotesTab = ({ client, notes: rawNotes, db, setDb }) => {
  const notes = asArray(rawNotes);
  const [text, setText] = useState("");
  const [type, setType] = useState("general");
  const add = async () => {
    if(!text.trim()) return;
    const note = {date:localToday(),note:text.trim(),type};
    const res = await sb.insert("coach_notes", { client_id: client.id, note: text.trim(), type });
    if (!res) return alert(sbErr("No se pudo guardar la nota"));
    if (res[0]?.id) note._sbId = res[0].id;
    setDb(p=>({...p,coachNotes:{...p.coachNotes,[client.id]:[note,...(p.coachNotes[client.id]||[])]}}));
    setText("");
  };
  const rm = async (n, i) => {
    if (!confirm("¿Borrar esta nota? La clienta dejará de verla.")) return;
    if (n._sbId) {
      const ok = await sb.remove("coach_notes", "id", n._sbId);
      if (!ok) return alert(sbErr("No se pudo borrar la nota"));
    } else {
      // Nota antigua sin id local: localizar las idénticas y borrar SOLO una
      // (la misma posición entre duplicadas que ocupa en la lista local),
      // nunca todas las que comparten texto.
      const rows = await sb.select("coach_notes",
        `?client_id=eq.${encodeURIComponent(client.id)}&note=eq.${encodeURIComponent(n.note)}&type=eq.${encodeURIComponent(n.type || "general")}&order=created_at.desc&select=id,created_at`);
      if (!Array.isArray(rows) || !rows.length) return alert(sbErr("No se pudo borrar la nota"));
      const sameDay = rows.filter(r => !n.date || (r.created_at && localToday(new Date(r.created_at)) === n.date));
      const pool = sameDay.length ? sameDay : rows;
      const dupIndex = notes.slice(0, i).filter(x => x.note === n.note && (x.type || "general") === (n.type || "general") && x.date === n.date).length;
      const target = pool[Math.min(dupIndex, pool.length - 1)];
      const ok = await sb.remove("coach_notes", "id", target.id);
      if (!ok) return alert(sbErr("No se pudo borrar la nota"));
    }
    setDb(p=>({...p,coachNotes:{...p.coachNotes,[client.id]:(p.coachNotes[client.id]||[]).filter((_,j)=>j!==i)}}));
  };
  const types = [["general","General"],["progress","Progreso"],["injury","Lesión"],["nutrition","Nutrición"]];
  return (
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      <Card>
        <div style={{fontSize:11,color:t.textSub,fontWeight:700,letterSpacing:"0.06em",marginBottom:10}}>NUEVA NOTA</div>
        <div style={{display:"flex",gap:6,marginBottom:12,flexWrap:"wrap"}}>
          {types.map(([val,lbl])=>(
            <button key={val} onClick={()=>setType(val)}
              style={{background:type===val?t.accentAlpha:t.bgElevated,border:`1.5px solid ${type===val?"rgba(229,140,196,0.3)":t.border}`,borderRadius:8,padding:"7px 14px",cursor:"pointer",color:type===val?t.accent:t.textSub,fontSize:12,fontWeight:700,fontFamily:"inherit",transition:"all 0.15s"}}>
              {lbl}
            </button>
          ))}
        </div>
        <textarea value={text} onChange={e=>setText(e.target.value)} aria-label="Nueva nota de seguimiento" placeholder="Escribe aquí la nota de seguimiento..." rows={3}
          style={{width:"100%",background:t.bgInput,border:`1.5px solid ${t.border}`,borderRadius:12,padding:"12px 14px",color:t.text,fontSize:14,fontFamily:"inherit",outline:"none",resize:"vertical",boxSizing:"border-box",marginBottom:12}}
          onFocus={e=>e.target.style.borderColor=t.accent} onBlur={e=>e.target.style.borderColor=t.border}/>
        <Btn onClick={add} size="sm"><Icon n="plus" s={14}/> Añadir</Btn>
      </Card>
      {notes.length === 0 && <Empty icon="notes" text="Sin notas todavía"/>}
      {notes.map((n,i)=>(
        <Card key={i}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
            <Pill color={n.type==="injury"?"danger":n.type==="progress"?"accent":"default"}>
              {n.type==="injury"?"Lesión":n.type==="progress"?"Progreso":n.type==="nutrition"?"Nutrición":"General"}
            </Pill>
            <div style={{display:"flex",gap:10,alignItems:"center"}}>
              <span style={{fontSize:12,color:t.textDim}}>{fmtDateShort(n.date)}</span>
              <button onClick={()=>rm(n,i)} aria-label="Borrar nota" style={{background:"none",border:"none",cursor:"pointer",color:t.textDim,minWidth:40,minHeight:40,display:"flex",alignItems:"center",justifyContent:"center"}}><Icon n="trash" s={14}/></button>
            </div>
          </div>
          <div style={{fontSize:14,color:t.text,lineHeight:1.6}}>{n.note}</div>
        </Card>
      ))}
    </div>
  );
};

const ANewClient = ({ db, setDb, onDone, prefilled }) => {
  const { currentUser } = useApp();
  const prefilledEmail = (() => {
    const m = String(prefilled?.message || "").match(/Email:\s*(\S+)/i);
    return m ? m[1] : "";
  })();
  const [f, setF] = useState({
    name: prefilled?.name || "",
    email: prefilledEmail,
    password: "",
    service_type: "full",
  });
  const [copied, setCopied] = useState(false);
  const [creating, setCreating] = useState(false);
  const fld = k => ({ value: f[k], onChange: v => setF(p=>({...p,[k]:v})) });

  const generatePassword = () => {
    setF(p => ({...p, password: genPassword()}));
    setCopied(false);
  };

  const copyPassword = async () => {
    if (!f.password) return;
    if (await copyText(f.password)) { setCopied(true); setTimeout(() => setCopied(false), 2000); }
    else alert("No se pudo copiar. Apunta la contraseña manualmente.");
  };

  const create = async () => {
    if (creating) return;
    if(!f.name.trim()||!f.email.trim()||!f.password) return alert("Nombre, usuario y contraseña son obligatorios");
    if (f.password.length < 6) return alert("La contraseña debe tener al menos 6 caracteres");
    // Check for duplicate username
    const cleanEmail = cleanEmailOf(f.email);
    if (db.clients.some(c => cleanEmailOf(c.email) === cleanEmail)) {
      return alert("Ese correo ya tiene un usuario");
    }
    setCreating(true);
    const taken = await emailTakenOnServer(cleanEmail);
    if (taken === null) { setCreating(false); return alert(sbErr("No se pudo comprobar el usuario")); }
    if (taken) { setCreating(false); return alert("Ese correo ya tiene un usuario"); }
    const id=newId("c-"), uid=newId("u-");
    const startDate = localToday();
    const avatar = initialsOf(f.name);
    const res = await sb.insert("clients", {
      id, user_id: uid, name: f.name.trim(), email: cleanEmail,
      phone: prefilled?.phone || null,
      password: f.password, password_changed: false,
      status: "active", start_date: startDate, avatar,
      service_type: f.service_type || "full",
    });
    setCreating(false);
    if (!res) return alert(sbErr("No se pudo crear a la clienta"));
    setDb(p=>({
      ...p,
      clients:[...p.clients,{id,userId:uid,avatar,status:"active",startDate,name:f.name.trim(),email:cleanEmail,password:f.password,phone:prefilled?.phone||"",age:0,height:0,goal:"",personalNotes:"",injuries:"",service_type:f.service_type}],
      users:[...p.users,{id:uid,email:cleanEmail,password:f.password,role:"client",name:f.name.trim(),clientId:id}],
      weightHistory:{ ...p.weightHistory, [id]: [] },
      coachNotes:{ ...p.coachNotes, [id]: [] },
    }));
    // If created from an access request, mark it accepted
    if (prefilled?.id) {
      const reqRes = await sb.patch("access_requests", `id=eq.${encodeURIComponent(prefilled.id)}`, {
        status: "accepted",
        reviewed_by: currentUser?.id || null,
        reviewed_at: new Date().toISOString(),
        client_id: id,
      });
      if (!reqRes) alert("Clienta creada, pero la solicitud no se pudo marcar como aceptada. Márcala a mano en Solicitudes.");
    }
    onDone();
  };

  return (
    <div>
      {prefilled && (
        <Card style={{ marginBottom: 12, background: t.accentAlpha, border: "1.5px solid rgba(229,140,196,0.3)" }}>
          <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 6 }}>📩 DESDE SOLICITUD</div>
          <div style={{ fontSize: 13, color: t.text, lineHeight: 1.5 }}>
            <strong>{prefilled.name}</strong>
            {prefilled.instagram && <> · 📸 @{prefilled.instagram}</>}
            {prefilled.phone && <> · 📞 {prefilled.phone}</>}
          </div>
          <div style={{ fontSize: 11, color: t.textSub, marginTop: 4 }}>Al crear la cuenta, la solicitud se marcará como aceptada.</div>
        </Card>
      )}
      <Card>
        <Field label="NOMBRE COMPLETO *" {...fld("name")}/>
        <Field label="USUARIO *" {...fld("email")}/>
        {/* Password field with generator */}
        <div style={{marginBottom:16}}>
          <div style={{color:t.textSub,fontSize:11,fontWeight:700,letterSpacing:"0.07em",marginBottom:7}}>CONTRASEÑA *</div>
          <div style={{display:"flex",gap:8}}>
            <div style={{position:"relative",flex:1}}>
              <input value={f.password} aria-label="Contraseña de la clienta" onChange={e=>setF(p=>({...p,password:e.target.value}))}
                style={{width:"100%",background:t.bgInput,border:`1.5px solid ${t.border}`,borderRadius:12,padding:"13px 16px",color:t.text,fontSize:15,fontFamily:"inherit",outline:"none",boxSizing:"border-box"}}
                placeholder="Contraseña"/>
            </div>
            <button onClick={generatePassword}
              style={{background:t.accentAlpha,border:`1.5px solid rgba(229,140,196,0.3)`,borderRadius:12,padding:"0 14px",cursor:"pointer",color:t.accent,fontSize:12,fontWeight:700,fontFamily:"inherit",whiteSpace:"nowrap"}}>
              🔀 Generar
            </button>
            <button onClick={copyPassword} disabled={!f.password}
              style={{background:copied?t.accentAlpha:t.bgElevated,border:`1.5px solid ${copied?"rgba(229,140,196,0.3)":t.border}`,borderRadius:12,padding:"0 14px",cursor:f.password?"pointer":"not-allowed",color:copied?t.accent:t.textSub,fontSize:12,fontWeight:700,fontFamily:"inherit",opacity:f.password?1:0.4,whiteSpace:"nowrap"}}>
              {copied ? "✓ Copiada" : "📋 Copiar"}
            </button>
          </div>
          {f.password && (
            <div style={{fontSize:11,color:t.textDim,marginTop:6}}>
              💡 Copia la contraseña antes de crear la cuenta para enviársela.
            </div>
          )}
        </div>

        <div style={{fontSize:12,color:t.textSub,marginBottom:16,lineHeight:1.5}}>
          La clienta completará el resto de su perfil cuando inicie sesión por primera vez.
        </div>

        {/* Servicio */}
        <div style={{ borderTop: `1px solid ${t.border}`, paddingTop: 14, marginBottom: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: t.accent, letterSpacing: "0.06em", marginBottom: 12 }}>💼 SERVICIO</div>

          <div style={{ marginBottom: 12 }}>
            <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>MODALIDAD</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 4 }}>
              {[["training", "💪", "Solo entreno"], ["nutrition", "🥗", "Solo nutrición"], ["full", "⭐", "Completo"]].map(([val, em, lbl]) => (
                <button key={val} onClick={() => setF(p => ({ ...p, service_type: val }))}
                  style={{ background: f.service_type === val ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${f.service_type === val ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 10, padding: "10px 4px", cursor: "pointer", color: f.service_type === val ? t.accent : t.textSub, fontSize: 11, fontWeight: 700, fontFamily: "inherit", display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
                  <span style={{ fontSize: 18 }}>{em}</span>
                  {lbl}
                </button>
              ))}
            </div>
          </div>

        </div>

        <div style={{display:"flex",gap:10}}>
          <Btn onClick={create} disabled={creating}><Icon n="plus" s={16}/> {creating ? "Creando..." : "Crear clienta"}</Btn>
          <Btn onClick={onDone} variant="ghost">Cancelar</Btn>
        </div>
      </Card>
    </div>
  );
};

// ─── ClientQuestionnaire — initial complex questionnaire (9 sections) ────────
// ─── ClientQuestionnaire helpers (defined OUTSIDE to avoid remount on each keystroke) ───
const QChipBtn = ({ active, onClick, children, color }) => (
  <button type="button" onClick={onClick}
    style={{ background: active ? (color ? `${color}22` : t.accentAlpha) : t.bgElevated, border: `1.5px solid ${active ? (color || "rgba(229,140,196,0.4)") : t.border}`, borderRadius: 10, padding: "10px 14px", cursor: "pointer", color: active ? (color || t.accent) : t.textSub, fontSize: 13, fontWeight: 700, fontFamily: "inherit", flex: 1, minWidth: 0 }}>
    {children}
  </button>
);

const QChips = ({ value, options, onChange, color }) => (
  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 16 }}>
    {options.map(opt => {
      const [val, lbl] = Array.isArray(opt) ? opt : [opt, opt];
      return (
        <div key={val} style={{ flex: "1 1 calc(50% - 3px)", minWidth: 0 }}>
          <QChipBtn active={value === val} onClick={() => onChange(val)} color={color}>{lbl}</QChipBtn>
        </div>
      );
    })}
  </div>
);

const QQ = ({ children }) => (
  <div style={{ color: t.text, fontSize: 14, fontWeight: 700, marginBottom: 10, lineHeight: 1.4 }}>{children}</div>
);

const QTA = ({ value, onChange, placeholder, rows = 3 }) => (
  <textarea aria-label={placeholder || "Tu respuesta"} value={value || ""} onChange={e => onChange(e.target.value)} placeholder={placeholder} rows={rows}
    style={{ width: "100%", boxSizing: "border-box", background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 10, padding: "11px 13px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", resize: "vertical", marginBottom: 16, lineHeight: 1.5 }}/>
);

const QTI = ({ value, onChange, placeholder, type = "text" }) => (
  <input aria-label={placeholder || "Tu respuesta"} value={value || ""} onChange={e => onChange(e.target.value)} placeholder={placeholder} type={type}
    style={{ width: "100%", boxSizing: "border-box", background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 10, padding: "11px 13px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", marginBottom: 16 }}/>
);

const ClientQuestionnaire = ({ client, onDone, onBack }) => {
  const storageKey = `gf_questionnaire_${client.id}`;

  // Restore saved progress if any
  const loadSaved = () => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw);
        const a = (saved.a && typeof saved.a === "object" && !Array.isArray(saved.a)) ? saved.a : {};
        const step = Math.min(8, Math.max(0, parseInt(saved.step, 10) || 0));
        return { step, a };
      }
    } catch {}
    return { step: 0, a: {} };
  };
  const initial = loadSaved();

  const [step, setStep] = useState(initial.step);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [a, setA] = useState(initial.a);
  const [showRestoreMsg, setShowRestoreMsg] = useState(initial.step > 0 || Object.keys(initial.a).length > 0);
  const [busy, setBusy] = useState(false); // prevent double-click
  const [loadingRemote, setLoadingRemote] = useState(true);

  const dirtyKeysRef = useRef(new Set()); // campos tocados antes de que llegue lo remoto
  const set = (k, v) => { dirtyKeysRef.current.add(k); setA(p => ({ ...p, [k]: v })); };
  const has = k => String(a[k] ?? "").trim().length > 0;

  // Fetch existing answers from Supabase on mount — if exists, merge with local
  useEffect(() => {
    (async () => {
      try {
        const rows = await sb.select("client_questionnaires", `?client_id=eq.${encodeURIComponent(client.id)}`);
        if (rows && rows.length > 0 && rows[0].answers && typeof rows[0].answers === "object") {
          const remoteAnswers = rows[0].answers;
          // Lo remoto rellena, pero nunca pisa lo recién escrito (dirty)
          // ni el progreso local ya guardado.
          setA(prev => {
            const merged = { ...remoteAnswers };
            Object.entries(prev).forEach(([k, v]) => {
              if (dirtyKeysRef.current.has(k) || String(v ?? "").trim() !== "") merged[k] = v;
            });
            return merged;
          });
          setShowRestoreMsg(true);
        }
      } catch {}
      setLoadingRemote(false);
    })();
  }, [client.id]);

  // Auto-save to localStorage on every change
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ step, a }));
    } catch {}
  }, [step, a]);

  // Anti double-click helper
  const guardedSet = (k, v) => {
    if (busy) return;
    setBusy(true);
    set(k, v);
    setTimeout(() => setBusy(false), 300);
  };

  const sections = [
    // Section 1 — Objetivos
    {
      title: "Objetivos", icon: "🎯",
      validate: () => has("objective") && a.deadline,
      render: () => (
        <>
          <QQ>¿Cuál es tu objetivo principal?</QQ>
          <QTA value={a.objective} onChange={v => set("objective", v)} placeholder="Ej: Perder grasa, ganar músculo, tonificar, mejorar rendimiento..." rows={2}/>
          <QQ>¿Para cuándo te gustaría conseguirlo?</QQ>
          <QChips value={a.deadline} options={[["1-2m","1-2 meses"],["3-6m","3-6 meses"],["6-12m","6-12 meses"],["+1a","+1 año"]]} onChange={v => set("deadline", v)}/>
        </>
      ),
    },
    // Section 2 — Hábitos diarios
    {
      title: "Hábitos diarios", icon: "⏰",
      validate: () => has("wakeUp") && has("bedTime") && a.sleepHours && a.mealsPerDay && has("mealTimes"),
      render: () => (
        <>
          <QQ>¿A qué hora te despiertas normalmente?</QQ>
          <QTI value={a.wakeUp} onChange={v => set("wakeUp", v)} placeholder="Ej: 07:00"/>
          <QQ>¿A qué hora te acuestas normalmente?</QQ>
          <QTI value={a.bedTime} onChange={v => set("bedTime", v)} placeholder="Ej: 23:30"/>
          <QQ>¿Cuántas horas duermes normalmente?</QQ>
          <QChips value={a.sleepHours} options={[["<5","menos 5h"],["5-6","5-6h"],["6-7","6-7h"],["7-8","7-8h"],["8+","más 8h"]]} onChange={v => set("sleepHours", v)}/>
          <QQ>¿Cuántas comidas haces al día actualmente?</QQ>
          <QChips value={a.mealsPerDay} options={["2","3","4","5","6+"]} onChange={v => set("mealsPerDay", v)}/>
          <QQ>¿A qué horas sueles comer?</QQ>
          <QTA value={a.mealTimes} onChange={v => set("mealTimes", v)} placeholder="Ej: 8:00 desayuno, 11:00 snack, 14:00 comida, 17:00 merienda, 21:00 cena" rows={2}/>
        </>
      ),
    },
    // Section 3 — Entrenamiento
    {
      title: "Entrenamiento", icon: "💪",
      validate: () => a.trainingNow && (a.trainingNow === "no" || (a.trainingDays && a.trainingType && (a.trainingType !== "otros" || has("trainingTypeOther")))) && a.steps,
      render: () => (
        <>
          <QQ>¿Entrenas actualmente?</QQ>
          <QChips value={a.trainingNow} options={[["si","✓ Sí"],["no","✕ No"]]} onChange={v => set("trainingNow", v)}/>
          {a.trainingNow === "si" && (
            <>
              <QQ>¿Cuántos días a la semana entrenas?</QQ>
              <QChips value={a.trainingDays} options={["1","2","3","4","5","6","7"]} onChange={v => set("trainingDays", v)}/>
              <QQ>¿Qué tipo de entrenamiento haces?</QQ>
              <QChips value={a.trainingType} options={[["fuerza","Fuerza"],["cardio","Cardio"],["hiit","HIIT"],["mixto","Mixto"],["otros","Otros"]]} onChange={v => set("trainingType", v)}/>
              {a.trainingType === "otros" && <QTI value={a.trainingTypeOther} onChange={v => set("trainingTypeOther", v)} placeholder="Especifica..."/>}
            </>
          )}
          <QQ>¿Cuántos pasos haces al día aproximadamente?</QQ>
          <QChips value={a.steps} options={[["<5k","menos 5.000"],["5-8k","5.000-8.000"],["8-10k","8.000-10.000"],["10k+","más 10.000"]]} onChange={v => set("steps", v)}/>
        </>
      ),
    },
    // Section 4 — Alimentación actual
    {
      title: "Alimentación actual", icon: "🍽️",
      validate: () => has("typicalDay") && a.snacking && (a.snacking === "no" || has("snackingWhat")),
      render: () => (
        <>
          <QQ>Describe todo lo que comes en un día normal</QQ>
          <QTA value={a.typicalDay} onChange={v => set("typicalDay", v)} placeholder="Ej: Desayuno: café con leche y tostada. Comida: pasta con pollo. Cena: ensalada..." rows={5}/>
          <QQ>¿Sueles picar entre horas?</QQ>
          <QChips value={a.snacking} options={[["si","✓ Sí"],["no","✕ No"]]} onChange={v => set("snacking", v)}/>
          {a.snacking === "si" && (
            <>
              <QQ>¿Qué sueles comer?</QQ>
              <QTA value={a.snackingWhat} onChange={v => set("snackingWhat", v)} placeholder="Ej: galletas, chocolate, fruta, frutos secos..." rows={2}/>
            </>
          )}
        </>
      ),
    },
    // Section 5 — Preferencias
    {
      title: "Preferencias", icon: "❤️",
      validate: () => has("foodsLike") && has("foodsDislike") && has("foodsExclude"),
      render: () => (
        <>
          <QQ>¿Qué alimentos te gustan mucho?</QQ>
          <QTA value={a.foodsLike} onChange={v => set("foodsLike", v)} placeholder="Ej: pollo, arroz, aguacate..."/>
          <QQ>¿Qué alimentos NO te gustan?</QQ>
          <QTA value={a.foodsDislike} onChange={v => set("foodsDislike", v)} placeholder="Ej: pescado, setas..."/>
          <QQ>¿Hay alimentos que no quieras incluir por ningún motivo?</QQ>
          <QTA value={a.foodsExclude} onChange={v => set("foodsExclude", v)} placeholder="Ej: por religión, por ética, por digestión... Si no hay, escribe: ninguno"/>
        </>
      ),
    },
    // Section 6 — Salud
    {
      title: "Salud", icon: "⚕️",
      validate: () => a.allergy && (a.allergy === "no" || has("allergyDetails"))
        && a.digestion && (a.digestion === "no" || has("digestionDetails"))
        && a.meds && (a.meds === "no" || has("medsDetails")),
      render: () => (
        <>
          <QQ>¿Tienes alguna intolerancia o alergia?</QQ>
          <QChips value={a.allergy} options={[["si","✓ Sí"],["no","✕ No"]]} onChange={v => set("allergy", v)}/>
          {a.allergy === "si" && <QTA value={a.allergyDetails} onChange={v => set("allergyDetails", v)} placeholder="Especifica cuáles..." rows={2}/>}

          <QQ>¿Tienes problemas digestivos (hinchazón, gases, etc.)?</QQ>
          <QChips value={a.digestion} options={[["si","✓ Sí"],["no","✕ No"]]} onChange={v => set("digestion", v)}/>
          {a.digestion === "si" && <QTA value={a.digestionDetails} onChange={v => set("digestionDetails", v)} placeholder="Describe los síntomas..." rows={2}/>}

          <QQ>¿Tomas medicación o tienes alguna patología?</QQ>
          <QChips value={a.meds} options={[["si","✓ Sí"],["no","✕ No"]]} onChange={v => set("meds", v)}/>
          {a.meds === "si" && <QTA value={a.medsDetails} onChange={v => set("medsDetails", v)} placeholder="Especifica..." rows={2}/>}
        </>
      ),
    },
    // Section 7 — Historial
    {
      title: "Historial", icon: "📜",
      validate: () => a.pastDiets && (a.pastDiets === "no" || has("pastDietsDetails")),
      render: () => (
        <>
          <QQ>¿Has hecho dietas antes?</QQ>
          <QChips value={a.pastDiets} options={[["si","✓ Sí"],["no","✕ No"]]} onChange={v => set("pastDiets", v)}/>
          {a.pastDiets === "si" && (
            <>
              <QQ>¿Qué te funcionó y qué no?</QQ>
              <QTA value={a.pastDietsDetails} onChange={v => set("pastDietsDetails", v)} placeholder="Cuéntanos tu experiencia..." rows={4}/>
            </>
          )}
        </>
      ),
    },
    // Section 8 — Contexto real
    {
      title: "Contexto real", icon: "💭",
      validate: () => has("biggestProblem") && has("failSituations"),
      render: () => (
        <>
          <QQ>¿Cuál crees que es tu mayor problema con la alimentación?</QQ>
          <QTA value={a.biggestProblem} onChange={v => set("biggestProblem", v)} placeholder="Cuéntalo con sinceridad, esto nos ayuda a ayudarte..." rows={3}/>
          <QQ>¿Qué situaciones te hacen fallar más?</QQ>
          <QTA value={a.failSituations} onChange={v => set("failSituations", v)} placeholder="Ej: fines de semana, cenas fuera, estrés, aburrimiento..." rows={3}/>
        </>
      ),
    },
    // Section 9 — Compromiso
    {
      title: "Compromiso", icon: "🔥",
      validate: () => a.commitment && has("finalNotes"),
      render: () => (
        <>
          <QQ>Del 1 al 10, ¿qué nivel de compromiso tienes con el proceso?</QQ>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 6, marginBottom: 16 }}>
            {[1,2,3,4,5,6,7,8,9,10].map(n => (
              <button key={n} type="button" onClick={() => set("commitment", String(n))}
                style={{ background: a.commitment === String(n) ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${a.commitment === String(n) ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 10, padding: "12px 0", cursor: "pointer", color: a.commitment === String(n) ? t.accent : t.textSub, fontSize: 15, fontWeight: 800, fontFamily: "inherit" }}>
                {n}
              </button>
            ))}
          </div>
          <QQ>¿Hay algo importante que deba tener en cuenta para tu planificación?</QQ>
          <QTA value={a.finalNotes} onChange={v => set("finalNotes", v)} placeholder="Cualquier detalle útil. Si no, escribe: nada que añadir" rows={3}/>
        </>
      ),
    },
  ];

  const current = sections[step];
  const totalSteps = sections.length;
  const progress = ((step + 1) / totalSteps) * 100;

  const next = () => {
    if (busy || saving) return; // prevent double-click
    if (!current.validate()) {
      setErr("Por favor responde todas las preguntas de esta sección");
      return;
    }
    setBusy(true);
    setErr("");
    if (step < totalSteps - 1) {
      setStep(s => s + 1);
      window.scrollTo(0, 0);
    } else {
      submit();
    }
    setTimeout(() => setBusy(false), 400);
  };

  const prev = () => {
    if (busy || saving) return;
    setBusy(true);
    setErr("");
    if (step > 0) { setStep(s => s - 1); window.scrollTo(0, 0); }
    setTimeout(() => setBusy(false), 400);
  };

  const submit = async () => {
    if (saving) return; // prevent double submission
    setSaving(true);
    try {
      // Use upsert on client_id to handle case of re-submitting
      const trimmedAnswers = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
      const qRes = await sb.upsert("client_questionnaires", {
        client_id: client.id,
        answers: trimmedAnswers,
        completed_at: new Date().toISOString(),
      }, "client_id");
      if (!qRes) throw new Error(sbErr("No se pudo guardar el cuestionario"));
      // Notify all admins
      const admins = await sb.select("admins", "?select=id");
      for (const admin of admins || []) {
        await sb.insert("admin_notifications", {
          admin_id: admin.id, type: "questionnaire",
          title: "Cuestionario completado",
          body: `${client.name} ha rellenado el cuestionario inicial`,
          link_type: "client", link_id: client.id, read: false,
        });
      }
      // Clear localStorage after successful save
      try { localStorage.removeItem(storageKey); } catch {}
      onDone();
    } catch (e) {
      setErr("Error al guardar. Inténtalo de nuevo.");
      logError("questionnaire.save", e?.message || String(e), "Client questionnaire submit", e?.stack || "");
      setSaving(false);
    }
  };

  return (
    <div style={{ minHeight: "100vh", background: t.bg, maxWidth: 430, margin: "0 auto", display: "flex", flexDirection: "column" }}>
      {/* Header */}
      <div style={{ padding: "calc(env(safe-area-inset-top, 0px) + 20px) 20px 20px", background: `linear-gradient(180deg, rgba(229,140,196,0.10) 0%, transparent 100%)`, borderBottom: `1px solid ${t.border}` }}>
        <button onClick={onBack} style={{ display:"flex", alignItems:"center", gap:8, background:"none", border:"none", cursor:"pointer", color:t.textSub, fontFamily:"inherit", fontSize:13, fontWeight:600, marginBottom:14, padding:0 }}>
          <Icon n="back" s={16}/> Salir (se guarda automáticamente)
        </button>
        <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.02em", marginBottom: 4 }}>📋 Cuestionario inicial</div>
        <div style={{ fontSize: 13, color: t.textSub, marginBottom: 16 }}>Sección {step + 1} de {totalSteps} · {current.icon} {current.title}</div>
        <div style={{ height: 6, background: t.bgElevated, borderRadius: 3, overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${progress}%`, background: "linear-gradient(90deg, #e58cc4, #c45a9e)", transition: "width 0.3s" }}/>
        </div>
      </div>

      {/* Questions */}
      <div style={{ flex: 1, padding: "20px 20px 16px", overflowY: "auto" }}>
        {showRestoreMsg && (
          <div style={{ background: "linear-gradient(135deg, rgba(229,140,196,0.12), rgba(229,140,196,0.04))", border: "1.5px solid rgba(229,140,196,0.3)", borderRadius: 12, padding: "12px 14px", marginBottom: 16, display: "flex", alignItems: "flex-start", gap: 10 }}>
            <span style={{ fontSize: 18, flexShrink: 0 }}>💾</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: t.text, marginBottom: 2 }}>Continuando donde lo dejaste</div>
              <div style={{ fontSize: 11, color: t.textSub, lineHeight: 1.4 }}>Tus respuestas anteriores están cargadas. Puedes revisarlas o modificarlas.</div>
            </div>
            <button onClick={() => setShowRestoreMsg(false)}
              style={{ background: "none", border: `1px solid ${t.border}`, borderRadius: 8, padding: "6px 10px", cursor: "pointer", color: t.textSub, fontSize: 10, fontWeight: 700, fontFamily: "inherit", whiteSpace: "nowrap" }}>
              OK
            </button>
          </div>
        )}
        {loadingRemote && <div style={{ fontSize: 12, color: t.textSub, marginBottom: 12 }}>Cargando respuestas guardadas… puedes empezar a escribir, no se perderá nada.</div>}
        {current.render()}
        {err && <div style={{ color: t.danger, fontSize: 13, fontWeight: 600, marginBottom: 14, background: t.dangerAlpha, padding: "10px 14px", borderRadius: 10, border: `1px solid rgba(230,80,80,0.3)` }}>⚠️ {err}</div>}
      </div>

      {/* Navigation */}
      <div style={{ display: "flex", gap: 10, padding: "12px 20px 24px", borderTop: `1px solid ${t.border}`, background: t.bg }}>
        {step > 0 && (
          <button onClick={prev} disabled={saving}
            style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "13px 20px", cursor: "pointer", color: t.textSub, fontSize: 14, fontWeight: 700, fontFamily: "inherit" }}>
            ← Atrás
          </button>
        )}
        <button onClick={next} disabled={saving}
          style={{ flex: 1, background: "linear-gradient(135deg, #e58cc4, #c45a9e)", border: "none", borderRadius: 12, padding: "13px 20px", cursor: saving ? "not-allowed" : "pointer", color: "white", fontSize: 14, fontWeight: 800, fontFamily: "inherit", opacity: saving ? 0.6 : 1, boxShadow: "0 4px 14px rgba(229,140,196,0.3)" }}>
          {saving ? "Guardando..." : step === totalSteps - 1 ? "✓ Finalizar cuestionario" : "Siguiente →"}
        </button>
      </div>
    </div>
  );
};


const ClientOnboarding = ({ client, db, setDb, onDone }) => {
  const { logout } = useApp();
  const [f, setF] = useState({ phone: client.phone||"", age: client.age||"", height: client.height||"", gender: client.gender||"", goal: client.goal||"", personalNotes: client.personalNotes||"", injuries: client.injuries||"Sin lesiones actuales." });
  const [newPass, setNewPass] = useState("");
  const [newPass2, setNewPass2] = useState("");
  const [saving, setSaving] = useState(false);
  const [passErr, setPassErr] = useState("");
  const fld = k => ({ value: f[k], onChange: v => setF(p=>({...p,[k]:v})) });

  const save = async () => {
    if (saving) return;
    if (!f.gender) return alert("Por favor indica si eres hombre o mujer");
    if (!String(f.goal || "").trim()) return alert("Por favor indica tu objetivo");
    const vErr = validateAll([
      validateAge(f.age),
      validateHeight(f.height),
      validatePhone(f.phone),
    ]);
    if (vErr) return alert(vErr);
    if (!newPass && newPass2) { setPassErr("Introduce primero la nueva contraseña"); return; }
    if (newPass && !newPass2) { setPassErr("Repite la nueva contraseña"); return; }
    if (newPass && newPass !== newPass2) { setPassErr("Las contraseñas no coinciden"); return; }
    if (newPass && newPass.length < 6) { setPassErr("Mínimo 6 caracteres"); return; }
    setPassErr("");
    setSaving(true);
    // Patch SOLO de los campos del onboarding: no reescribir la fila completa
    // (pisaria cambios hechos por el admin mientras tanto). Edad/altura
    // vacias = null, nunca 0.
    const age = f.age === "" || f.age == null ? null : parseNum(f.age);
    const height = f.height === "" || f.height == null ? null : parseNum(f.height);
    const res = await sb.patch("clients", `id=eq.${encodeURIComponent(client.id)}`, {
      phone: f.phone || null,
      age,
      height_cm: height,
      gender: f.gender,
      goal: String(f.goal).trim(),
      personal_notes: f.personalNotes || null,
      injuries: f.injuries || null,
      ...(newPass ? { password: newPass, password_changed: true } : {}),
    });
    setSaving(false);
    if (!res) return alert(sbErr("No se pudo guardar tu perfil"));
    if (newPass) updateRemembered(client.email);
    setDb(p => ({
      ...p,
      clients: p.clients.map(c => c.id === client.id ? {
        ...c, phone: f.phone, age, height, gender: f.gender,
        goal: String(f.goal).trim(), personalNotes: f.personalNotes, injuries: f.injuries,
        ...(newPass ? { password: newPass, passwordChanged: true } : {}),
      } : c),
      users: newPass
        ? p.users.map(u => u.clientId === client.id ? { ...u, password: newPass } : u)
        : p.users,
    }));
    onDone();
  };

  return (
    <div style={{ minHeight: "100vh", background: t.bg, maxWidth: 430, margin: "0 auto", padding: "0 0 40px" }}>
      <div style={{ padding: "calc(env(safe-area-inset-top, 0px) + 20px) 20px 24px", background: `linear-gradient(180deg, rgba(229,140,196,0.1) 0%, transparent 100%)` }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div style={{ fontSize: 26, fontWeight: 900, color: t.text, letterSpacing: "-0.03em", marginBottom: 6 }}>
            {client.gender === "male" ? "¡Bienvenido" : client.gender === "female" ? "¡Bienvenida" : "¡Hola"}, {(client.name || "").split(" ")[0]}! 👋
          </div>
          <button onClick={logout} aria-label="Cerrar sesión" title="Cerrar sesión"
            style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 12, minWidth: 44, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: t.textSub, flexShrink: 0 }}>
            <Icon n="logout" s={17}/>
          </button>
        </div>
        <div style={{ fontSize: 15, color: t.textSub, lineHeight: 1.6 }}>
          Completa tu perfil para que tu coach pueda personalizar tu entrenamiento.
        </div>
      </div>

      <div style={{ padding: "0 16px" }}>
        <Card accent style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 16 }}>TUS DATOS</div>

          <div style={{ marginBottom: 16 }}>
            <div style={{ color: t.textSub, fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", marginBottom: 7 }}>GÉNERO *</div>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" onClick={() => setF(p => ({ ...p, gender: "male" }))}
                style={{ flex: 1, background: f.gender === "male" ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${f.gender === "male" ? "rgba(229,140,196,0.3)" : t.border}`, borderRadius: 10, padding: "14px 10px", cursor: "pointer", color: f.gender === "male" ? t.accent : t.textSub, fontSize: 14, fontWeight: 700, fontFamily: "inherit" }}>
                ♂ Hombre
              </button>
              <button type="button" onClick={() => setF(p => ({ ...p, gender: "female" }))}
                style={{ flex: 1, background: f.gender === "female" ? "rgba(224,90,138,0.15)" : t.bgElevated, border: `1.5px solid ${f.gender === "female" ? "rgba(224,90,138,0.4)" : t.border}`, borderRadius: 10, padding: "14px 10px", cursor: "pointer", color: f.gender === "female" ? "#e05a8a" : t.textSub, fontSize: 14, fontWeight: 700, fontFamily: "inherit" }}>
                ♀ Mujer
              </button>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 12px" }}>
            <Field label="TELÉFONO" {...fld("phone")}/>
            <Field label="EDAD" {...fld("age")} type="number"/>
            <Field label="ALTURA (cm)" {...fld("height")} type="number"/>
          </div>
          <Field label="¿CUÁL ES TU OBJETIVO? *" {...fld("goal")} placeholder="ej: Perder grasa, ganar músculo..."/>
          <Field label="NOTAS PERSONALES" {...fld("personalNotes")} multiline rows={2} placeholder="Horarios, preferencias, alergias..."/>
          <Field label="LESIONES O LIMITACIONES" {...fld("injuries")} multiline rows={2} placeholder="Sin lesiones actuales."/>
        </Card>

        <Card style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, color: t.accent, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 4 }}>ELIGE TU CONTRASEÑA</div>
          <div style={{ fontSize: 12, color: t.textSub, marginBottom: 14 }}>Opcional — si no eliges una se mantendrá la contraseña inicial.</div>
          <Field label="NUEVA CONTRASEÑA" value={newPass} onChange={setNewPass} type="password" placeholder="Mínimo 6 caracteres"/>
          <Field label="REPETIR CONTRASEÑA" value={newPass2} onChange={setNewPass2} type="password" placeholder="Repite la contraseña"/>
          {passErr && <div style={{ color: t.danger, fontSize: 13, marginBottom: 8 }}>{passErr}</div>}
        </Card>

        <Btn onClick={save} disabled={saving} full>
          {saving ? "Guardando..." : "Completar perfil →"}
        </Btn>
        <button onClick={logout}
          style={{ display: "block", width: "100%", marginTop: 14, background: "none", border: "none", cursor: "pointer", color: t.textSub, fontFamily: "inherit", fontSize: 13, fontWeight: 700, minHeight: 44 }}>
          Cerrar sesión
        </button>
      </div>
    </div>
  );
};


// ═══════════════════════════════════════════════════════════════════════════════

// ─── Week utilities ───────────────────────────────────────────────────────────
const getWeekNumber = (startDate) => {
  try {
    const start = new Date(startDate);
    if (isNaN(start.getTime())) return 1;
    const now = new Date();
    return Math.max(1, Math.floor((now - start) / (7 * 24 * 60 * 60 * 1000)) + 1);
  } catch { return 1; }
};

const getWeekDateRange = (startDate, weekNum) => {
  try {
    const start = new Date(startDate);
    if (isNaN(start.getTime())) return "";
    const ws = new Date(start.getTime() + (weekNum - 1) * 7 * 24 * 60 * 60 * 1000);
    const we = new Date(ws.getTime() + 6 * 24 * 60 * 60 * 1000);
    const fmt = d => `${d.getDate()}/${d.getMonth() + 1}`;
    return `${fmt(ws)} – ${fmt(we)}`;
  } catch { return ""; }
};

const ciKey = (clientId, weekNum) => `checkin:${clientId}:${weekNum}`;

// ─── Calendar week utilities ──────────────────────────────────────────────────
// Get Monday of the week containing a given date
const getMonday = (date = new Date()) => {
  const d = new Date(date);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day; // Monday = 1
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
};

// Format date as "D Mes"
const fmtDay = d => {
  const months = ["Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic"];
  return `${d.getDate()} ${months[d.getMonth()]}`;
};

// Get week key as "YYYY-WW" for unique identification
const getCalWeekKey = (date = new Date()) => {
  const mon = getMonday(date);
  const year = mon.getFullYear();
  const startOfYear = new Date(year, 0, 1);
  const weekNum = Math.ceil(((mon - startOfYear) / 86400000 + startOfYear.getDay() + 1) / 7);
  return `${year}-${String(weekNum).padStart(2, "0")}`;
};

// Get display range "Lun D Mes - Dom D Mes"
const getCalWeekRange = (date = new Date()) => {
  const mon = getMonday(date);
  const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
  return `Lun ${fmtDay(mon)} – Dom ${fmtDay(sun)}`;
};

// Lunes de una clave "YYYY-WW" tal como la genera getCalWeekKey (no cambiar la
// numeración: ya hay check-ins guardados con esas claves en la base de datos).
const mondayOfWeekKey = (weekKey) => {
  const [yearStr, weekStr] = String(weekKey || "").split("-");
  const year = parseInt(yearStr, 10);
  const week = parseInt(weekStr, 10);
  if (!isFinite(year) || !isFinite(week)) return getMonday(new Date());
  // Busca el lunes (desde finales de diciembre anterior) cuya clave coincide
  let mon = getMonday(new Date(year - 1, 11, 22));
  for (let i = 0; i < 60; i++) {
    if (getCalWeekKey(mon) === `${year}-${String(week).padStart(2, "0")}`) return mon;
    mon = new Date(mon); mon.setDate(mon.getDate() + 7);
  }
  return getMonday(new Date(year, 0, 1 + (week - 1) * 7));
};

// Check-in window: Saturday of week → Wednesday of next week (5 days)
// Returns { open: bool, status: "before" | "open" | "closed", openDate: Date, closeDate: Date }
const getCheckinWindow = (weekKey, now = new Date()) => {
  const monday = mondayOfWeekKey(weekKey);
  // Saturday of that week (window opens)
  const saturday = new Date(monday);
  saturday.setDate(monday.getDate() + 5);
  saturday.setHours(0, 0, 0, 0);
  // Wednesday of next week, end of day (window closes)
  const wednesdayNext = new Date(monday);
  wednesdayNext.setDate(monday.getDate() + 9);
  wednesdayNext.setHours(23, 59, 59, 999);
  if (now < saturday) return { open: false, status: "before", openDate: saturday, closeDate: wednesdayNext };
  if (now > wednesdayNext) return { open: false, status: "closed", openDate: saturday, closeDate: wednesdayNext };
  return { open: true, status: "open", openDate: saturday, closeDate: wednesdayNext };
};

const fmtCheckinDate = d => {
  const days = ["dom","lun","mar","mié","jue","vie","sáb"];
  return `${days[d.getDay()]} ${d.getDate()}/${d.getMonth()+1}`;
};

// ─── SliderField ──────────────────────────────────────────────────────────────
const SliderField = ({ label, value, onChange, min = 0, max = 100, step = 1, leftLabel, rightLabel, unit = "%" }) => (
  <div style={{ marginBottom: 22 }}>
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 10 }}>
      <span style={{ fontSize: 14, fontWeight: 700, color: t.text }}>{label}</span>
      <span style={{ fontSize: 18, fontWeight: 900, color: t.accent, letterSpacing: "-0.03em" }}>{value == null ? "—" : <>{value}<span style={{ fontSize: 12, color: t.textSub, fontWeight: 500 }}>{unit}</span></>}</span>
    </div>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value ?? min}
      onChange={e => onChange(+e.target.value)}
      style={{ width: "100%", accentColor: t.accent, cursor: "pointer", height: 6 }}/>
    {(leftLabel || rightLabel) && (
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 5 }}>
        <span style={{ fontSize: 10, color: t.textDim }}>{leftLabel}</span>
        <span style={{ fontSize: 10, color: t.textDim }}>{rightLabel}</span>
      </div>
    )}
  </div>
);

// ─── BtnGroup (single or multi) ───────────────────────────────────────────────
const BtnGroup = ({ label, options, value, onChange, multi = false }) => (
  <div style={{ marginBottom: 22 }}>
    <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 10 }}>{label}</div>
    <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
      {options.map(opt => {
        const on = multi ? (value || []).includes(opt) : value === opt;
        return (
          <button key={opt} onClick={() => {
            if (multi) {
              const cur = value || [];
              onChange(on ? cur.filter(x => x !== opt) : [...cur, opt]);
            } else { onChange(opt); }
          }}
            style={{ background: on ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${on ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 20, padding: "9px 15px", color: on ? t.accent : t.textSub, fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", transition: "all 0.15s", letterSpacing: "0.01em" }}>
            {opt}
          </button>
        );
      })}
    </div>
  </div>
);


// ─── QuickField: botones con respuestas predeterminadas o escribir ───────────
const QuickField = ({ label, options, value, onChange, placeholder = "Escribe tu respuesta..." }) => {
  const isCustom = !!value && !options.includes(value);
  const [writing, setWriting] = useState(isCustom);
  const showInput = writing || isCustom;
  return (
    <div style={{ marginBottom: 22 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 10 }}>{label}</div>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
        {options.map(opt => {
          const on = !showInput && value === opt;
          return (
            <button key={opt} onClick={() => { setWriting(false); onChange(opt); }}
              style={{ background: on ? t.accentAlpha : t.bgElevated, border: `1.5px solid ${on ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 20, padding: "9px 15px", color: on ? t.accent : t.textSub, fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", transition: "all 0.15s" }}>
              {opt}
            </button>
          );
        })}
        <button onClick={() => { setWriting(true); if (!isCustom) onChange(""); }}
          style={{ background: showInput ? t.accentAlpha : t.bgElevated, border: `1.5px dashed ${showInput ? "rgba(229,140,196,0.4)" : t.border}`, borderRadius: 20, padding: "9px 15px", color: showInput ? t.accent : t.textSub, fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>
          Escribir…
        </button>
      </div>
      {showInput && (
        <input aria-label={label} value={isCustom || writing ? (value || "") : ""} onChange={e => onChange(e.target.value)} placeholder={placeholder}
          style={{ width: "100%", marginTop: 10, background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "12px 15px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}
          onFocus={e => e.target.style.borderColor = t.accent}
          onBlur={e => e.target.style.borderColor = t.border}/>
      )}
    </div>
  );
};

const FormSection = ({ children }) => (
  <div style={{ fontSize: 12, fontWeight: 900, color: t.accent, letterSpacing: "0.08em", textTransform: "uppercase", margin: "26px 0 16px" }}>{children}</div>
);

const TextAnswer = ({ label, value, onChange, placeholder, rows = 3 }) => (
  <div style={{ marginBottom: 22 }}>
    <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 10 }}>{label}</div>
    <textarea aria-label={label} value={value || ""} onChange={e => onChange(e.target.value)} placeholder={placeholder} rows={rows}
      style={{ width: "100%", background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "13px 16px", color: t.text, fontSize: 14, fontFamily: "inherit", outline: "none", resize: "vertical", boxSizing: "border-box", lineHeight: 1.6 }}
      onFocus={e => e.target.style.borderColor = t.accent}
      onBlur={e => e.target.style.borderColor = t.border}/>
  </div>
);

// ─── ReportDetails: todas las respuestas de la plantilla Control de Reporte ──
const ReportDetails = ({ checkin }) => {
  const r = checkin?.report;
  if (!r) return null;
  const rows = [
    ["Fecha", r.date],
    ["Peso semana pasada", r.prevWeight ? `${r.prevWeight} kg` : ""],
    ["Diferencia de peso", (r.weightDiff !== "" && r.weightDiff != null) ? `${Number(r.weightDiff) > 0 ? "+" : ""}${r.weightDiff} kg` : ""],
    ["Estatura", r.height ? `${r.height} cm` : ""],
    ["Alimentación — explicación", r.dietText],
    ["Alimentos a cambiar / que no le gustan", r.foodsChange],
    ["Nivel de apetito", r.appetite || checkin.hunger],
    ["Digestiones", r.digestion],
    ["Sesiones de entrenamiento esta semana", r.trainingSessions],
    ["Sensaciones — fuerza", r.strength],
    ["Sensaciones — congestión", r.congestion],
    ["Sensaciones — recuperación", r.trainingRecovery],
    ["Rendimiento del entrenamiento", r.performanceText],
    ["Cambio de rendimiento vs semana pasada", r.performanceChange],
    ["Horas dormidas", r.sleepHours ? `${r.sleepHours} h` : ""],
    ["Recuperación / descanso en su día a día", r.dailyRecovery],
    ["Estrés", r.stress],
    ["Cardio — duración", r.cardioDuration],
    ["Cardio — sesiones esta semana", r.cardioSessions],
    ["Día del ciclo menstrual", r.cycleDay],
    ["Hinchazón zona baja abdominal", r.symptoms?.bloating],
    ["Dolores y cólicos", r.symptoms?.cramps],
    ["Dolor articular", r.symptoms?.jointPain],
    ["Fatiga o cansancio", r.symptoms?.fatigue],
    ["Ansiedad o antojos", r.symptoms?.anxietyCravings],
    ["Duración de los síntomas", r.symptomDuration],
  ].filter(([, v]) => v !== "" && v != null);
  if (!rows.length) return null;
  return (
    <div style={{ background: t.bgElevated, borderRadius: 10, padding: "12px 14px", marginBottom: 12 }}>
      <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginBottom: 8, letterSpacing: "0.06em" }}>CONTROL DE REPORTE</div>
      {rows.map(([label, v]) => (
        <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: 14, padding: "5px 0", borderBottom: `1px solid ${t.border}` }}>
          <span style={{ fontSize: 12, color: t.textSub, fontWeight: 600, flexShrink: 0, maxWidth: "55%" }}>{label}</span>
          <span style={{ fontSize: 13, color: t.text, textAlign: "right", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{String(v)}</span>
        </div>
      ))}
    </div>
  );
};

// ─── CheckInForm ──────────────────────────────────────────────────────────────
const CheckInForm = ({ client, weekNum, db, setDb, onSaved, existing }) => {
  const er = existing?.report || {};
  // Peso de la semana pasada: del check-in anterior más reciente si existe
  const prevCheckinWeight = (() => {
    const all = db?.checkins?.[client.id] || {};
    const prevKeys = Object.keys(all).filter(k => k < weekNum && all[k]?.weight).sort();
    return prevKeys.length ? all[prevKeys[prevKeys.length - 1]].weight : "";
  })();
  const [form, setForm] = useState({
    weight: existing?.weight || "",
    photo: existing?.photo || null,
    dietCompliance: existing?.dietCompliance ?? null,
    trainingCompliance: existing?.trainingCompliance ?? null,
    cardioCompliance: existing?.cardioCompliance ?? null,
    hunger: existing?.hunger || "",
    energy: existing?.energy ?? null,
    sleep: existing?.sleep || "",
    trainingFeel: existing?.trainingFeel || "",
    discomfort: existing?.discomfort || "",
    externalFactors: existing?.externalFactors || [],
    comment: existing?.comment || "",
    // Plantilla Control de Reporte (MUJERES)
    date: er.date || localToday(),
    prevWeight: er.prevWeight ?? prevCheckinWeight,
    height: er.height || client.height || "",
    dietText: er.dietText || "",
    foodsChange: er.foodsChange || "",
    digestion: er.digestion || "",
    trainingSessions: er.trainingSessions || "",
    strength: er.strength || "",
    congestion: er.congestion || "",
    trainingRecovery: er.trainingRecovery || "",
    performanceText: er.performanceText || "",
    performanceChange: er.performanceChange || "",
    sleepHours: er.sleepHours || "",
    dailyRecovery: er.dailyRecovery || "",
    stress: er.stress || "",
    cardioDuration: er.cardioDuration || "",
    cardioSessions: er.cardioSessions || "",
    cycleDay: er.cycleDay || "",
    symptoms: {
      bloating: er.symptoms?.bloating || "",
      cramps: er.symptoms?.cramps || "",
      jointPain: er.symptoms?.jointPain || "",
      fatigue: er.symptoms?.fatigue || "",
      anxietyCravings: er.symptoms?.anxietyCravings || "",
    },
    symptomDuration: er.symptomDuration || "",
  });
  const setSymptom = (k, v) => setForm(p => ({ ...p, symptoms: { ...p.symptoms, [k]: v } }));
  const weightDiff = (form.weight !== "" && form.prevWeight !== "" && isFinite(parseNum(form.weight)) && isFinite(parseNum(form.prevWeight)))
    ? Math.round((parseNum(form.weight) - parseNum(form.prevWeight)) * 10) / 10
    : "";
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [uploadProgress, setUploadProgress] = useState(""); // "" | "compressing" | "uploading" | "saving"
  const [photos, setPhotos] = useState({
    front: existing?.photoFront || null,
    side: existing?.photoSide || null,
    back: existing?.photoBack || null,
  });
  const [photoFiles, setPhotoFiles] = useState({ front: null, side: null, back: null });
  const set = (k, v) => setForm(p => ({ ...p, [k]: v }));

  // Compress image to max 800px, 75% JPEG quality
  const compressImage = (file) => new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("No se pudo leer la foto. Prueba con otra imagen (JPG o PNG).")); };
    img.onload = () => {
      const MAX = 800;
      let w = img.width, h = img.height;
      if (w > MAX || h > MAX) {
        if (w > h) { h = Math.round(h * MAX / w); w = MAX; }
        else { w = Math.round(w * MAX / h); h = MAX; }
      }
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      canvas.toBlob(blob => { URL.revokeObjectURL(url); blob ? resolve(blob) : reject(new Error("No se pudo procesar la foto.")); }, "image/jpeg", 0.75);
    };
    img.src = url;
  });

  const handlePhoto = (pose) => async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (!String(file.type || "").startsWith("image/")) { setSaveError("Ese archivo no es una foto. Elige una imagen."); return; }
    if (file.size > 25 * 1024 * 1024) { setSaveError("La foto pesa más de 25 MB. Elige una más ligera."); return; }
    try {
      const compressed = await compressImage(file);
      const reader = new FileReader();
      reader.onload = ev => setPhotos(p => ({ ...p, [pose]: ev.target.result }));
      reader.readAsDataURL(compressed);
      setPhotoFiles(p => ({ ...p, [pose]: compressed }));
      setSaveError("");
    } catch (err) {
      setSaveError(err?.message || "No se pudo procesar la foto.");
    }
  };

  const uploadPhoto = async (blob, clientId, weekNum, pose, onProgress) => {
    const MAX_ATTEMPTS = 3;
    const path = `${clientId}/semana-${weekNum}-${pose}.jpg`;
    let lastError = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        if (onProgress && attempt > 1) onProgress(`Reintentando... (${attempt}/${MAX_ATTEMPTS})`);
        const res = await fetchWithTimeout(`${SB_URL}/storage/v1/object/checkin-photos/${path}`, {
          method: "POST",
          headers: { "apikey": SB_KEY, "Authorization": `Bearer ${SB_KEY}`, "Content-Type": "image/jpeg", "x-upsert": "true" },
          body: blob,
        }, 60000);
        if (res.ok) {
          return `${SB_URL}/storage/v1/object/public/checkin-photos/${path}`;
        }
        const errText = await res.text();
        lastError = `Status ${res.status}: ${errText}`;
        console.warn(`Photo upload attempt ${attempt} failed:`, lastError);
      } catch (e) {
        lastError = e?.message || String(e);
        console.warn(`Photo upload attempt ${attempt} exception:`, lastError);
      }

      // Wait before retrying (exponential backoff: 1s, 2s)
      if (attempt < MAX_ATTEMPTS) {
        await new Promise(r => setTimeout(r, attempt * 1000));
      }
    }

    // All attempts failed
    logError("photo.upload_failed_final", lastError || "unknown", `pose=${pose} week=${weekNum} attempts=${MAX_ATTEMPTS}`, "");
    return null;
  };

  const handleSave = async () => {
    // Fotos frente/perfil/espalda obligatorias
    if (!(photos.front || photoFiles.front) || !(photos.side || photoFiles.side) || !(photos.back || photoFiles.back)) {
      setSaveError("Faltan fotos: sube frente, perfil y espalda para guardar el reporte.");
      return;
    }
    // Validate numeric fields if provided
    if (form.weight) {
      const wErr = validateWeight(form.weight);
      if (wErr) { setSaveError(wErr); return; }
    }
    if (form.prevWeight !== "" && validateWeight(form.prevWeight)) { setSaveError("El peso de la semana pasada no es válido"); return; }
    if (form.height !== "" && validateHeight(form.height)) { setSaveError("La estatura no es válida (en cm)"); return; }
    if (form.sleepHours !== "" && (!isFinite(parseNum(form.sleepHours)) || parseNum(form.sleepHours) < 0 || parseNum(form.sleepHours) > 24)) { setSaveError("Las horas dormidas deben estar entre 0 y 24"); return; }
    if (form.date && !isValidDateStr(form.date)) { setSaveError("La fecha no es válida"); return; }
    if (form.date && form.date > localToday()) { setSaveError("La fecha no puede ser futura"); return; }
    setSaving(true);
    setSaveError("");
    setUploadProgress("");

    const report = {
      date: form.date || "",
      prevWeight: form.prevWeight === "" ? "" : parseNum(form.prevWeight),
      weightDiff,
      height: form.height === "" ? "" : parseNum(form.height),
      dietText: form.dietText || "",
      foodsChange: form.foodsChange || "",
      appetite: form.hunger || "",
      digestion: form.digestion || "",
      trainingSessions: form.trainingSessions || "",
      strength: form.strength || "",
      congestion: form.congestion || "",
      trainingRecovery: form.trainingRecovery || "",
      performanceText: form.performanceText || "",
      performanceChange: form.performanceChange || "",
      sleepHours: form.sleepHours === "" ? "" : parseNum(form.sleepHours),
      dailyRecovery: form.dailyRecovery || "",
      stress: form.stress || "",
      cardioDuration: form.cardioDuration || "",
      cardioSessions: form.cardioSessions || "",
      cycleDay: form.cycleDay || "",
      symptoms: { ...form.symptoms },
      symptomDuration: form.symptomDuration || "",
    };
    const checkin = { ...form, report, weekNum, savedAt: new Date().toISOString() };
    try {
      // Compress and upload photos
      const hasPhotos = photoFiles.front || photoFiles.side || photoFiles.back;
      if (hasPhotos) setUploadProgress("Subiendo fotos...");

      // Track which photos failed for user message
      const failed = [];
      const uploadOne = async (file, label, existingUrl) => {
        if (!file) return existingUrl || null;
        const url = await uploadPhoto(file, client.id, weekNum, label, msg => setUploadProgress(`${label}: ${msg}`));
        if (!url) failed.push(label);
        return url || existingUrl || null;
      };

      const [photoFrontUrl, photoSideUrl, photoBackUrl] = await Promise.all([
        uploadOne(photoFiles.front, "frente", existing?.photoFront),
        uploadOne(photoFiles.side,  "perfil", existing?.photoSide),
        uploadOne(photoFiles.back,  "espalda", existing?.photoBack),
      ]);

      // Fotos obligatorias: si alguna subida fallo (o falta la URL final),
      // no se guarda el reporte a medias.
      if (failed.length > 0 || !photoFrontUrl || !photoSideUrl || !photoBackUrl) {
        const names = failed.map(f => f === "frente" ? "Frente" : f === "perfil" ? "Perfil" : "Espalda").join(", ");
        setSaveError(`No se pudieron subir las fotos${names ? `: ${names}` : ""}. El reporte NO se ha guardado. Revisa tu conexión y vuelve a intentarlo.`);
        setSaving(false);
        setUploadProgress("");
        return;
      }

      if (hasPhotos) setUploadProgress("Guardando...");

      const sbData = {
        client_id: client.id,
        week_number: weekNum,
        weight_kg: form.weight ? parseNum(form.weight) : null,
        diet_compliance: form.dietCompliance ?? null,
        training_compliance: form.trainingCompliance ?? null,
        cardio_compliance: form.cardioCompliance ?? null,
        hunger: form.hunger || null,
        energy: form.energy ?? null,
        sleep_quality: form.dailyRecovery || form.sleep || null,
        training_feel: form.performanceChange || form.trainingFeel || null,
        discomfort: form.discomfort || null,
        external_factors: { v: 2, factors: form.externalFactors || [], report },
        photo_url: photoFrontUrl,
        photo_url_side: photoSideUrl,
        photo_url_back: photoBackUrl,
        comment: form.comment || null,
        saved_at: new Date().toISOString(),
      };

      let result = null;
      try {
        const upsertRes = await fetchWithTimeout(`${SB_URL}/rest/v1/checkins?on_conflict=client_id,week_number`, {
          method: "POST",
          headers: { ...SB_H, "Prefer": "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify(sbData),
        }, 30000);
        const upsertBody = await upsertRes.text();
        if (upsertRes.ok) {
          result = JSON.parse(upsertBody);
        } else {
          setSaveError("No se pudo guardar el reporte. Inténtalo de nuevo.");
          logError("checkin.sb_error", `Error ${upsertRes.status}: ${upsertBody}`, "Check-in upsert", "");
          setSaving(false);
          return;
        }
      } catch (fetchErr) {
        if (fetchErr.name === "AbortError" || fetchErr.message?.includes("abort")) {
          setSaveError("La conexión es lenta. Prueba con menos fotos o con mejor señal.");
          logError("checkin.timeout", fetchErr.message || "aborted", "Check-in fetch aborted", fetchErr.stack || "");
        } else {
          setSaveError(`Error al guardar: ${fetchErr.message}`);
          logError("checkin.fetch_error", fetchErr.message || String(fetchErr), "Check-in fetch error", fetchErr.stack || "");
        }
        setSaving(false);
        return;
      }

      if (!result) {
        setSaveError("No se pudo guardar en la base de datos. Inténtalo de nuevo.");
        logError("checkin.no_result", "Upsert returned no result", "Check-in save", "");
        setSaving(false);
        return;
      }

      // Sync weight
      if (form.weight && isFinite(parseNum(form.weight))) {
        const w = parseNum(form.weight);
        const weightDate = isValidDateStr(form.date) ? form.date : localToday();
        setDb(p => ({
          ...p,
          weightHistory: {
            ...p.weightHistory,
            [client.id]: [...(p.weightHistory[client.id] || []).filter(e => e.date !== weightDate), { date: weightDate, weight: w }]
              .sort((a, b) => a.date.localeCompare(b.date)),
          }
        }));
        const wRes = await saveWeightEntry(client.id, weightDate, w);
        if (!wRes) alert("Reporte guardado, pero el peso no se pudo guardar en tu historial de peso.");
      }

      onSaved({ ...checkin, photo: photoFrontUrl, photoFront: photoFrontUrl, photoSide: photoSideUrl, photoBack: photoBackUrl });
    } catch (err) {
      console.error("Error saving check-in:", err);
      setSaveError(`Error al guardar: ${err?.message || "inténtalo de nuevo"}`);
      logError("checkin.exception", err?.message || String(err), "Check-in handleSave outer catch", err?.stack || "");
    }
    setSaving(false);
    setUploadProgress("");
  };

  return (
    <div style={{ paddingBottom: 8 }}>
      <FormSection>Datos de la semana</FormSection>
      <Field label="FECHA" type="date" value={form.date} max={localToday()} onChange={v => set("date", v)} />
      <div style={{ marginBottom: 22 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 10 }}>Peso actual</div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <input type="number" inputMode="decimal" aria-label="Peso actual en kilos" step="0.1" value={form.weight} onChange={e => set("weight", e.target.value)} placeholder="ej: 65.5"
            style={{ flex: 1, background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", color: t.text, fontSize: 18, fontWeight: 800, fontFamily: "inherit", outline: "none" }}
            onFocus={e => e.target.style.borderColor = t.accent}
            onBlur={e => e.target.style.borderColor = t.border}/>
          <span style={{ color: t.textSub, fontSize: 15, fontWeight: 600, flexShrink: 0 }}>kg</span>
        </div>
      </div>
      <div style={{ marginBottom: 22 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 10 }}>Peso semana pasada</div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <input type="number" inputMode="decimal" aria-label="Peso semana pasada en kilos" step="0.1" value={form.prevWeight} onChange={e => set("prevWeight", e.target.value)} placeholder="ej: 66.0"
            style={{ flex: 1, background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", color: t.text, fontSize: 18, fontWeight: 800, fontFamily: "inherit", outline: "none" }}
            onFocus={e => e.target.style.borderColor = t.accent}
            onBlur={e => e.target.style.borderColor = t.border}/>
          <span style={{ color: t.textSub, fontSize: 15, fontWeight: 600, flexShrink: 0 }}>kg</span>
        </div>
      </div>
      {weightDiff !== "" && (
        <div style={{ background: t.accentAlpha, border: `1px solid rgba(229,140,196,0.25)`, borderRadius: 10, padding: "11px 14px", marginBottom: 22, color: t.accent, fontSize: 14, fontWeight: 700 }}>
          Diferencia de peso: {weightDiff > 0 ? "+" : ""}{weightDiff} kg
        </div>
      )}
      <div style={{ marginBottom: 22 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 10 }}>Estatura</div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <input type="number" inputMode="numeric" aria-label="Estatura en centímetros" step="1" value={form.height} onChange={e => set("height", e.target.value)} placeholder="ej: 165"
            style={{ flex: 1, background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", color: t.text, fontSize: 18, fontWeight: 800, fontFamily: "inherit", outline: "none" }}
            onFocus={e => e.target.style.borderColor = t.accent}
            onBlur={e => e.target.style.borderColor = t.border}/>
          <span style={{ color: t.textSub, fontSize: 15, fontWeight: 600, flexShrink: 0 }}>cm</span>
        </div>
      </div>

      <FormSection>Alimentación</FormSection>
      <SliderField label="Cumplimiento con la dieta" value={form.dietCompliance} onChange={v => set("dietCompliance", v)} leftLabel="0%" rightLabel="100%"/>
      <TextAnswer label="Explica tu cumplimiento con la dieta" value={form.dietText} onChange={v => set("dietText", v)} placeholder="Cómo ha ido la alimentación esta semana..." />
      <TextAnswer label="Alimentos que quisieras cambiar o que no te gusten" value={form.foodsChange} onChange={v => set("foodsChange", v)} placeholder="Ej: el pescado de la cena, cambiarlo por pollo..." rows={2} />
      <QuickField label="Nivel de apetito" options={["Muy bajo","Bajo","Normal","Alto","Muy alto"]} value={form.hunger} onChange={v => set("hunger", v)} />
      <QuickField label="Digestiones" options={["Muy buenas","Buenas","Regulares","Pesadas","Malas"]} value={form.digestion} onChange={v => set("digestion", v)} />

      <FormSection>Entrenamiento</FormSection>
      <SliderField label="Cumplimiento con el entreno" value={form.trainingCompliance} onChange={v => set("trainingCompliance", v)} leftLabel="0%" rightLabel="100%"/>
      <QuickField label="Sesiones de esta semana" options={["0","1","2","3","4","5","6","7"]} value={String(form.trainingSessions || "")} onChange={v => set("trainingSessions", v)} placeholder="Número de sesiones" />
      <FormSection>Sensaciones en el entrenamiento</FormSection>
      <QuickField label="Fuerza" options={["Muy baja","Baja","Normal","Alta","Muy alta"]} value={form.strength} onChange={v => set("strength", v)} />
      <QuickField label="Congestión" options={["Nula","Poca","Normal","Buena","Muy buena"]} value={form.congestion} onChange={v => set("congestion", v)} />
      <QuickField label="Recuperación" options={["Mala","Regular","Buena","Muy buena"]} value={form.trainingRecovery} onChange={v => set("trainingRecovery", v)} />
      <TextAnswer label="Rendimiento del entrenamiento (detallado)" value={form.performanceText} onChange={v => set("performanceText", v)} placeholder="Cargas, repeticiones, cómo te has sentido en cada sesión..." rows={4} />
      <QuickField label="Cambio respecto a la semana pasada" options={["Bajón","Igual","Subida"]} value={form.performanceChange} onChange={v => set("performanceChange", v)} />
      <BtnGroup label="Molestias físicas" options={["Sin molestias","Algunas molestias","Muchas molestias"]} value={form.discomfort} onChange={v => set("discomfort", v)}/>

      <FormSection>Descanso</FormSection>
      <div style={{ marginBottom: 22 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 10 }}>Horas dormidas</div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <input type="number" inputMode="decimal" aria-label="Horas dormidas" step="0.1" value={form.sleepHours} onChange={e => set("sleepHours", e.target.value)} placeholder="ej: 7.5"
            style={{ flex: 1, background: t.bgInput, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", color: t.text, fontSize: 18, fontWeight: 800, fontFamily: "inherit", outline: "none" }}
            onFocus={e => e.target.style.borderColor = t.accent}
            onBlur={e => e.target.style.borderColor = t.border}/>
          <span style={{ color: t.textSub, fontSize: 15, fontWeight: 600, flexShrink: 0 }}>h</span>
        </div>
      </div>
      <QuickField label="Recuperación / descanso en tu día a día" options={["Malo","Regular","Bueno","Muy bueno"]} value={form.dailyRecovery} onChange={v => set("dailyRecovery", v)} />
      <QuickField label="Estrés" options={["Muy bajo","Bajo","Normal","Alto","Muy alto"]} value={form.stress} onChange={v => set("stress", v)} />
      <SliderField label="Nivel de energía" value={form.energy} onChange={v => set("energy", v)} min={1} max={10} step={1} unit="/10" leftLabel="Sin energía" rightLabel="Llena de energía"/>

      <FormSection>Ejercicio cardiovascular (si lo tienes)</FormSection>
      <SliderField label="Cumplimiento con el cardio" value={form.cardioCompliance} onChange={v => set("cardioCompliance", v)} leftLabel="0%" rightLabel="100%"/>
      <QuickField label="Duración" options={["No hago cardio","10 min","15 min","20 min","30 min","45 min","60 min"]} value={form.cardioDuration} onChange={v => set("cardioDuration", v)} placeholder="Ej: 25 min" />
      <QuickField label="Sesiones de cardio esta semana" options={["0","1","2","3","4","5","6","7"]} value={String(form.cardioSessions || "")} onChange={v => set("cardioSessions", v)} placeholder="Número de sesiones" />

      <FormSection>Ciclo menstrual</FormSection>
      <QuickField label="Día del ciclo menstrual (ignorar si menopausia)" options={["Menopausia","Día 1-5","Día 6-14","Día 15-21","Día 22-28","Más de 28"]} value={form.cycleDay} onChange={v => set("cycleDay", v)} placeholder="Ej: día 12" />
      <div style={{ fontSize: 13, color: t.textSub, marginBottom: 14 }}>Nivel respecto a anteriores periodos:</div>
      <QuickField label="Hinchazón zona baja abdominal" options={["Nada","Poca","Normal","Mucha"]} value={form.symptoms.bloating} onChange={v => setSymptom("bloating", v)} />
      <QuickField label="Dolores y cólicos" options={["Nada","Poco","Normal","Mucho"]} value={form.symptoms.cramps} onChange={v => setSymptom("cramps", v)} />
      <QuickField label="Dolor articular" options={["Nada","Poco","Normal","Mucho"]} value={form.symptoms.jointPain} onChange={v => setSymptom("jointPain", v)} />
      <QuickField label="Fatiga o cansancio" options={["Nada","Poca","Normal","Mucha"]} value={form.symptoms.fatigue} onChange={v => setSymptom("fatigue", v)} />
      <QuickField label="Ansiedad o antojos" options={["Nada","Poca","Normal","Mucha"]} value={form.symptoms.anxietyCravings} onChange={v => setSymptom("anxietyCravings", v)} />
      <QuickField label="Duración de los síntomas" options={["Sin síntomas","1 día","2-3 días","4-5 días","Más de 5 días"]} value={form.symptomDuration} onChange={v => set("symptomDuration", v)} placeholder="Ej: 2 días" />

      <FormSection>Fotos</FormSection>
      {/* 2. Fotos */}
      <div style={{ marginBottom: 22 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 10 }}>Fotos de progreso (frente / perfil / espalda)</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
          {[["front","🧍 Frente"],["side","🔄 Perfil"],["back","⬅️ Espalda"]].map(([pose, label]) => (
            <label key={pose} style={{ cursor: "pointer", display: "block" }}>
              <div style={{ aspectRatio: "3/4", background: t.bgElevated, border: `1.5px dashed ${photos[pose] ? t.accent : t.borderMid}`, borderRadius: 12, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", position: "relative" }}>
                {photos[pose]
                  ? <img src={photos[pose]} alt={pose} style={{ width: "100%", height: "100%", objectFit: "cover" }}/>
                  : <div style={{ textAlign: "center", padding: 8 }}>
                      <div style={{ fontSize: 22, marginBottom: 4 }}>📷</div>
                      <div style={{ fontSize: 10, color: t.textSub, fontWeight: 600 }}>{label}</div>
                    </div>
                }
                {photos[pose] && (
                  <button onClick={e => { e.preventDefault(); setPhotos(p => ({...p,[pose]:null})); setPhotoFiles(p => ({...p,[pose]:null})); }} aria-label={`Quitar foto de ${label}`}
                    style={{ position: "absolute", top: 4, right: 4, background: "rgba(0,0,0,0.7)", border: "none", borderRadius: "50%", width: 40, height: 40, cursor: "pointer", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Icon n="x" s={11}/>
                  </button>
                )}
              </div>
              <div style={{ fontSize: 10, color: t.textSub, textAlign: "center", marginTop: 4, fontWeight: 600 }}>{label}</div>
              <input type="file" accept="image/*" aria-label={`Subir foto: ${label}`} onChange={handlePhoto(pose)} style={{ display: "none" }}/>
            </label>
          ))}
        </div>
        <div style={{ fontSize: 11, color: t.textDim, marginTop: 8, textAlign: "center" }}>Obligatorias: frente, perfil y espalda · Se comprimen automáticamente</div>
      </div>


      <Sep/>

      <BtnGroup label="Factores externos" options={["Estrés","Menstruación","Ovulación","Retención de líquidos","Mal descanso","Viaje","Otros"]} value={form.externalFactors} onChange={v => set("externalFactors", v)} multi/>

      <TextAnswer label="¿Qué has hecho bien esta semana y qué mejorarías?" value={form.comment} onChange={v => set("comment", v)} placeholder="Escribe aquí tu reflexión semanal..." rows={4} />

      {saveError && (
        <div style={{ background: t.dangerAlpha, border: `1px solid rgba(224,90,90,0.25)`, borderRadius: 10, padding: "11px 14px", marginBottom: 14, color: t.danger, fontSize: 13, fontWeight: 600 }}>
          ⚠️ {saveError}
        </div>
      )}

      {saving && uploadProgress && (
        <div style={{ background: t.accentAlpha, border: `1px solid rgba(229,140,196,0.25)`, borderRadius: 10, padding: "11px 14px", marginBottom: 14, color: t.accent, fontSize: 13, fontWeight: 600, display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ animation: "spin 1s linear infinite", display: "inline-block" }}>⏳</span>
          {uploadProgress}
        </div>
      )}

      <Btn onClick={handleSave} disabled={saving} full size="lg">
        {saving
          ? (uploadProgress || "Guardando...")
          : <><Icon n="check" s={18}/> Guardar check-in</>}
      </Btn>
    </div>
  );
};

// ─── CheckInSummary (read-only) ───────────────────────────────────────────────
const CheckInSummary = ({ checkin, weekNum }) => {
  const cc = v => !isFinite(parseNum(v)) ? t.textDim : v >= 80 ? t.accent : v >= 50 ? t.warn : t.danger;
  return (
    <div>
      {/* Compliance grid */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 14 }}>
        {[["Dieta", checkin.dietCompliance], ["Entreno", checkin.trainingCompliance], ["Cardio", checkin.cardioCompliance]].map(([l, v]) => (
          <div key={l} style={{ background: t.bgElevated, borderRadius: 10, padding: "10px 8px", textAlign: "center" }}>
            <div style={{ fontSize: 17, fontWeight: 900, color: cc(v) }}>{isFinite(parseNum(v)) ? `${parseNum(v)}%` : "—"}</div>
            <div style={{ fontSize: 10, color: t.textSub, marginTop: 2, fontWeight: 600 }}>{l}</div>
          </div>
        ))}
      </div>

      {/* Peso + Energía */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 14 }}>
        {checkin.weight && (
          <div style={{ background: t.bgElevated, borderRadius: 10, padding: "12px 14px" }}>
            <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginBottom: 5, letterSpacing: "0.06em" }}>PESO</div>
            <div style={{ fontSize: 20, fontWeight: 900, color: t.text }}>{checkin.weight} <span style={{ fontSize: 11, color: t.textDim, fontWeight: 400 }}>kg</span></div>
          </div>
        )}
        <div style={{ background: t.bgElevated, borderRadius: 10, padding: "12px 14px" }}>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginBottom: 5, letterSpacing: "0.06em" }}>ENERGÍA</div>
          <div style={{ fontSize: 20, fontWeight: 900, color: t.accent }}>{checkin.energy ?? "—"}<span style={{ fontSize: 11, color: t.textDim, fontWeight: 400 }}>/10</span></div>
        </div>
      </div>

      {/* Status pills */}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {checkin.hunger && <Pill>{checkin.hunger}</Pill>}
        {checkin.sleep && <Pill color={checkin.sleep==="Bueno"?"accent":checkin.sleep==="Malo"?"danger":"default"}>{checkin.sleep}</Pill>}
        {checkin.trainingFeel && <Pill color={checkin.trainingFeel==="Mejor"?"accent":"default"}>{checkin.trainingFeel}</Pill>}
        {checkin.discomfort && <Pill color={checkin.discomfort==="Sin molestias"?"accent":checkin.discomfort==="Muchas molestias"?"danger":"warn"}>{checkin.discomfort}</Pill>}
      </div>

      <ReportDetails checkin={checkin} />

      {/* External factors */}
      {checkin.externalFactors?.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginBottom: 6, letterSpacing: "0.06em" }}>FACTORES EXTERNOS</div>
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>{checkin.externalFactors.map(f => <Pill key={f}>{f}</Pill>)}</div>
        </div>
      )}

      {/* Comment */}
      {checkin.comment && (
        <div style={{ background: t.bgElevated, borderRadius: 10, padding: "12px 14px", marginBottom: 12 }}>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginBottom: 5, letterSpacing: "0.06em" }}>COMENTARIO</div>
          <div style={{ fontSize: 13, color: t.text, lineHeight: 1.6 }}>{checkin.comment}</div>
        </div>
      )}

      {/* Photos */}
      {(checkin.photoFront || checkin.photoSide || checkin.photoBack) && (
        <div>
          <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginBottom: 8, letterSpacing: "0.06em" }}>FOTOS DE PROGRESO</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 }}>
            {[["photoFront","Frente"],["photoSide","Perfil"],["photoBack","Espalda"]].map(([key, label]) => (
              checkin[key] ? (
                <div key={key}>
                  <img src={checkin[key]} alt={label} style={{ width: "100%", aspectRatio: "3/4", objectFit: "cover", borderRadius: 10, border: `1px solid ${t.border}`, display: "block" }}/>
                  <div style={{ fontSize: 10, color: t.textSub, textAlign: "center", marginTop: 3, fontWeight: 600 }}>{label}</div>
                </div>
              ) : null
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// ─── CTracking — client tracking tab ─────────────────────────────────────────
const CTracking = ({ client, db, setDb }) => {
  const thisWeekKey = getCalWeekKey(new Date());
  const lastWeekKey = getCalWeekKey(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));

  const [checkins, setCheckins] = useState({});
  const [selectedWeek, setSelectedWeek] = useState(null); // null = not chosen yet
  const [openWeek, setOpenWeek] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editingWeek, setEditingWeek] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const loaded = {};
      let failed = false;
      try {
        const rows = await sb.selectAll("checkins", `?client_id=eq.${encodeURIComponent(client.id)}&order=week_number,id`);
        if (!rows) failed = true;
        else rows.forEach(r => { if (r.week_number) loaded[r.week_number] = mapCheckinRow(r); });
      } catch { failed = true; }
      if (!cancelled) { setCheckins(loaded); setLoadError(failed); setLoading(false); }
    };
    load();
    return () => { cancelled = true; };
  }, [client.id]);

  const handleSaved = (weekKey, checkin) => {
    setCheckins(p => ({ ...p, [weekKey]: checkin }));
    setDb(p => ({
      ...p,
      checkins: {
        ...p.checkins,
        [client.id]: { ...(p.checkins?.[client.id] || {}), [weekKey]: checkin }
      }
    }));
    setSelectedWeek(null);
    setEditingWeek(null);
    setOpenWeek(weekKey);
  };

  if (loading) return (
    <div style={{ textAlign: "center", padding: "40px 0" }}>
      <div style={{ color: t.textSub, fontSize: 14, animation: "pulse 1.5s infinite" }}>Cargando seguimiento...</div>
    </div>
  );

  if (loadError) return (
    <Card style={{ textAlign: "center", padding: "32px 20px" }}>
      <div style={{ fontSize: 15, fontWeight: 800, color: t.text, marginBottom: 6 }}>No se pudo cargar tu seguimiento</div>
      <div style={{ fontSize: 13, color: t.textSub, lineHeight: 1.5, marginBottom: 16 }}>Para no sobrescribir un reporte ya guardado, recarga la app antes de rellenar uno nuevo.</div>
      <Btn onClick={() => window.location.reload()}>Recargar</Btn>
    </Card>
  );

  const thisWeekDone = !!checkins[thisWeekKey];
  const lastWeekDone = !!checkins[lastWeekKey];

  // Check window state for the current week
  const thisWeekWin = getCheckinWindow(thisWeekKey);
  const lastWeekWin = getCheckinWindow(lastWeekKey);

  // All weeks with checkins + current/last
  const allKeys = [...new Set([
    ...Object.keys(checkins),
    thisWeekKey,
    lastWeekKey,
  ])].sort((a, b) => a.localeCompare(b));

  // Assign sequential week numbers based on order of first submission
  const doneKeys = allKeys.filter(k => !!checkins[k]).sort((a, b) => a.localeCompare(b));
  const weekNumMap = {}; // weekKey -> sequential number
  doneKeys.forEach((k, i) => { weekNumMap[k] = i + 1; });

  const visibleKeys = showAll ? [...allKeys].reverse() : [...allKeys].reverse().slice(0, 6);

  return (
    <div>
      {/* Window-closed banner — show when nothing to fill */}
      {!selectedWeek && !editingWeek && !thisWeekDone && !thisWeekWin.open && (lastWeekDone || !lastWeekWin.open) && (
        <Card style={{ marginBottom: 16, background: "rgba(240,160,48,0.08)", border: "1.5px solid rgba(240,160,48,0.25)" }}>
          <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
            <div style={{ fontSize: 24, flexShrink: 0 }}>⏳</div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 800, color: "#f0a030", marginBottom: 4 }}>
                {thisWeekWin.status === "before" ? "Aún no toca el check-in" : "Ventana cerrada"}
              </div>
              <div style={{ fontSize: 12, color: t.textSub, lineHeight: 1.5 }}>
                {thisWeekWin.status === "before"
                  ? `Podrás rellenar el check-in de esta semana a partir del ${fmtCheckinDate(thisWeekWin.openDate)} (sábado).${!lastWeekDone ? " El de la semana pasada ya cerró." : ""}`
                  : `La ventana del check-in cerró el ${fmtCheckinDate(thisWeekWin.closeDate)}.`}
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Week selector — show when no week selected and current week not done AND window open */}
      {!selectedWeek && ((!thisWeekDone && thisWeekWin.open) || (!lastWeekDone && lastWeekWin.open)) && (
        <Card accent style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: t.text, marginBottom: 4 }}>¿De qué semana es este check-in?</div>
          <div style={{ fontSize: 12, color: t.textSub, marginBottom: 14 }}>Elige la semana que quieres registrar.</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {!thisWeekDone && thisWeekWin.open && (
              <button onClick={() => setSelectedWeek(thisWeekKey)}
                style={{ background: t.accentAlpha, border: `1.5px solid rgba(229,140,196,0.3)`, borderRadius: 12, padding: "14px 16px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", display: "flex", alignItems: "center", gap: 12 }}>
                <span style={{ fontSize: 20 }}>📅</span>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: t.accent }}>Esta semana</div>
                  <div style={{ fontSize: 12, color: t.textSub, marginTop: 2 }}>{getCalWeekRange(new Date())}</div>
                </div>
              </button>
            )}
            {!lastWeekDone && lastWeekWin.open && (
              <button onClick={() => setSelectedWeek(lastWeekKey)}
                style={{ background: t.bgElevated, border: `1.5px solid ${t.border}`, borderRadius: 12, padding: "14px 16px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", display: "flex", alignItems: "center", gap: 12 }}>
                <span style={{ fontSize: 20 }}>📆</span>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>Semana pasada</div>
                  <div style={{ fontSize: 12, color: t.textSub, marginTop: 2 }}>
                    {getCalWeekRange(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000))}
                    <span style={{ color: "#f0a030", fontWeight: 600, marginLeft: 4 }}>· cierra {fmtCheckinDate(lastWeekWin.closeDate)}</span>
                  </div>
                </div>
              </button>
            )}
          </div>
        </Card>
      )}

      {/* Current/selected week form */}
      {selectedWeek && !checkins[selectedWeek] && (
        <Card accent style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
            <button onClick={() => setSelectedWeek(null)}
              style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, padding: "6px 10px", cursor: "pointer", color: t.textSub, fontFamily: "inherit", fontSize: 12, fontWeight: 700 }}>
              ← Cambiar
            </button>
            <div>
              <div style={{ fontSize: 13, fontWeight: 800, color: t.text }}>Check-in</div>
              <div style={{ fontSize: 11, color: t.textSub }}>{selectedWeek === thisWeekKey ? getCalWeekRange(new Date()) : getCalWeekRange(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000))}</div>
            </div>
          </div>
          <CheckInForm key={selectedWeek} client={client} weekNum={selectedWeek} db={db} setDb={setDb} onSaved={c => handleSaved(selectedWeek, c)}/>
        </Card>
      )}

      {/* List of all weeks */}
      <div style={{ fontSize: 11, color: t.textSub, fontWeight: 700, letterSpacing: "0.06em", marginBottom: 10, marginTop: 4 }}>
        HISTORIAL DE CHECK-INS
      </div>

      {visibleKeys.map(weekKey => {
        const isOpen = openWeek === weekKey;
        const done = !!checkins[weekKey];
        const isThisWeek = weekKey === thisWeekKey;
        const weekDate = mondayOfWeekKey(weekKey);
        const range = getCalWeekRange(weekDate);
        const seqNum = weekNumMap[weekKey];
        const weekLabel = seqNum ? `Semana ${seqNum} · ${range}` : range;

        return (
          <div key={weekKey} style={{ borderRadius: 16, border: `1.5px solid ${isOpen ? "rgba(229,140,196,0.35)" : done ? "rgba(229,140,196,0.18)" : t.border}`, background: t.bgCard, marginBottom: 10, overflow: "hidden" }}>
            <button onClick={() => setOpenWeek(isOpen ? null : weekKey)}
              style={{ width: "100%", background: "none", border: "none", cursor: "pointer", padding: "16px 18px", display: "flex", alignItems: "center", gap: 14, fontFamily: "inherit", textAlign: "left" }}>
              <div style={{ width: 42, height: 42, borderRadius: 12, background: done ? "rgba(229,140,196,0.15)" : t.bgElevated, border: `1.5px solid ${done ? "rgba(229,140,196,0.35)" : t.border}`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 18 }}>
                {done ? "✅" : isThisWeek ? "📝" : "⬜"}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 15, fontWeight: 800, color: t.text }}>{weekLabel}</span>
                  {isThisWeek && !done && <Pill color="accent">Esta semana</Pill>}
                  {done && <Pill color="accent">✓ Completada</Pill>}
                </div>
              </div>
              <Icon n="down" s={16} style={{ color: isOpen ? t.accent : t.textDim, transform: isOpen ? "rotate(180deg)" : "none", transition: "transform 0.2s", flexShrink: 0 }}/>
            </button>

            {isOpen && (
              <div style={{ padding: "0 18px 18px", animation: "fadeUp 0.2s ease" }}>
                <div style={{ height: 1, background: t.border, marginBottom: 16 }}/>
                {done && editingWeek !== weekKey
                  ? <>
                      <CheckInSummary checkin={checkins[weekKey]} weekNum={weekKey}/>
                      <div style={{ marginTop: 14 }}>
                        <Btn variant="ghost" size="sm" onClick={() => setEditingWeek(weekKey)}>
                          ✏️ Editar check-in
                        </Btn>
                      </div>
                    </>
                  : (editingWeek === weekKey)
                    ? <>
                        <div style={{ marginBottom: 12 }}>
                          <Btn variant="ghost" size="sm" onClick={() => setEditingWeek(null)}>← Cancelar edición</Btn>
                        </div>
                        <CheckInForm key={weekKey} client={client} weekNum={weekKey} db={db} setDb={setDb}
                          existing={checkins[weekKey]}
                          onSaved={c => handleSaved(weekKey, c)}/>
                      </>
                    : <div style={{ textAlign: "center", padding: "20px 0", color: t.textSub, fontSize: 13 }}>No hay check-in para esta semana.</div>
                }
              </div>
            )}
          </div>
        );
      })}

      {allKeys.length > 6 && (
        <button onClick={() => setShowAll(s => !s)}
          style={{ background: "none", border: "none", cursor: "pointer", color: t.accent, fontSize: 13, fontWeight: 700, fontFamily: "inherit", width: "100%", textAlign: "center", padding: "8px 0" }}>
          {showAll ? "Ver menos" : `Ver todas (${allKeys.length})`}
        </button>
      )}
    </div>
  );
};

// ─── ATrackingTab — admin view of check-ins ───────────────────────────────────
const ATrackingTab = ({ client }) => {
  const { db, loadFromSupabase, syncing } = useApp();
  const clientCheckins = (db.checkins || {})[client.id] || {};
  const completed = Object.entries(clientCheckins).sort((a, b) => a[0].localeCompare(b[0]));
  // Assign sequential numbers by submission order
  const weekNumMap = {};
  completed.forEach(([k], i) => { weekNumMap[k] = i + 1; });
  const completedDesc = [...completed].reverse();
  const cc = v => !isFinite(parseNum(v)) ? t.textDim : v >= 80 ? t.accent : v >= 50 ? t.warn : t.danger;

  return (
    <div>
      {/* Header + refresh */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <div style={{ fontSize: 13, color: t.textSub, fontWeight: 600 }}>
          {completed.length} check-in{completed.length !== 1 ? "s" : ""} completado{completed.length !== 1 ? "s" : ""}
        </div>
        <button onClick={() => loadFromSupabase()} disabled={syncing} aria-label="Actualizar datos"
          style={{ background: t.bgElevated, border: `1px solid ${t.border}`, borderRadius: 8, padding: "6px 12px", color: syncing ? t.accent : t.textSub, fontSize: 12, fontWeight: 700, cursor: syncing ? "default" : "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", gap: 5 }}>
          {syncing ? "↻ Cargando..." : "↻ Actualizar"}
        </button>
      </div>

      {completed.length === 0 && <Empty icon="lightning" text="La clienta aún no ha completado ningún check-in"/>}

      {completedDesc.map(([weekNum, ci]) => {
        const seqNum = weekNumMap[weekNum];
        const weekDate = mondayOfWeekKey(weekNum);
        const range = weekNum.includes("-") ? getCalWeekRange(weekDate) : `Semana ${weekNum}`;
        const title = seqNum ? `Semana ${seqNum}` : range;
        return (
        <Card key={weekNum} style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
            <div>
              <div style={{ fontSize: 16, fontWeight: 800, color: t.text }}>{title}</div>
              <div style={{ fontSize: 12, color: t.textSub, marginTop: 2 }}>{range}</div>
            </div>
            {ci.weight && (
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 22, fontWeight: 900, color: t.text, letterSpacing: "-0.03em" }}>{ci.weight} <span style={{ fontSize: 12, color: t.textDim, fontWeight: 400 }}>kg</span></div>
              </div>
            )}
          </div>

          {(ci.photoFront || ci.photoSide || ci.photoBack || ci.photo) && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginBottom: 8, letterSpacing: "0.06em" }}>FOTOS DE PROGRESO</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 }}>
                {[["photoFront","Frente"],["photoSide","Perfil"],["photoBack","Espalda"]].map(([key, label]) => {
                  const src = ci[key] || (key === "photoFront" ? ci.photo : null);
                  return src ? (
                    <div key={key}>
                      <img src={src} alt={label} style={{ width: "100%", aspectRatio: "3/4", objectFit: "cover", borderRadius: 10, border: `1px solid ${t.border}`, display: "block" }}/>
                      <div style={{ fontSize: 10, color: t.textSub, textAlign: "center", marginTop: 3, fontWeight: 600 }}>{label}</div>
                    </div>
                  ) : null;
                })}
              </div>
            </div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 7, marginBottom: 12 }}>
            {[["Dieta", ci.dietCompliance], ["Entreno", ci.trainingCompliance], ["Cardio", ci.cardioCompliance]].map(([l, v]) => (
              <div key={l} style={{ background: t.bgElevated, borderRadius: 9, padding: "9px 6px", textAlign: "center" }}>
                <div style={{ fontSize: 15, fontWeight: 900, color: cc(v) }}>{isFinite(parseNum(v)) ? `${parseNum(v)}%` : "—"}</div>
                <div style={{ fontSize: 10, color: t.textSub, marginTop: 1 }}>{l}</div>
              </div>
            ))}
          </div>

          <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: ci.comment ? 10 : 0 }}>
            {ci.energy != null && <Pill color="accent">⚡ Energía: {ci.energy}/10</Pill>}
            {ci.hunger && <Pill>🍽️ Hambre: {ci.hunger}</Pill>}
            {ci.sleep && <Pill color={ci.sleep==="Bueno"?"accent":ci.sleep==="Malo"?"danger":"default"}>😴 Sueño: {ci.sleep}</Pill>}
            {ci.trainingFeel && <Pill color={ci.trainingFeel==="Mejor"?"accent":"default"}>💪 Entreno: {ci.trainingFeel}</Pill>}
            {ci.discomfort && <Pill color={ci.discomfort==="Sin molestias"?"accent":ci.discomfort==="Muchas molestias"?"danger":"warn"}>🤕 Molestias: {ci.discomfort}</Pill>}
            {(ci.externalFactors || []).length > 0 && (
              <Pill>🌍 Factores: {(ci.externalFactors || []).join(", ")}</Pill>
            )}
          </div>

          <div style={{ marginTop: 10 }}><ReportDetails checkin={ci} /></div>

          {ci.comment && (
            <div style={{ background: t.bgElevated, borderRadius: 9, padding: "10px 12px", marginTop: 8 }}>
              <div style={{ fontSize: 10, color: t.textSub, fontWeight: 700, marginBottom: 4, letterSpacing: "0.06em" }}>COMENTARIO</div>
              <div style={{ fontSize: 13, color: t.text, lineHeight: 1.6 }}>{ci.comment}</div>
            </div>
          )}
        </Card>
        );
      })}
    </div>
  );
};

// ─── EMPTY ────────────────────────────────────────────────────────────────────
const Empty = ({ icon, text }) => (
  <div style={{ textAlign: "center", padding: "50px 20px" }}>
    <div style={{ color: t.textDim, display: "flex", justifyContent: "center", marginBottom: 14, opacity: 0.4 }}><Icon n={icon} s={36}/></div>
    <div style={{ color: t.textSub, fontSize: 15 }}>{text}</div>
  </div>
);

// ─── ERROR BOUNDARY ───────────────────────────────────────────────────────────
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { hasError: false, error: null }; }
  static getDerivedStateFromError(error) { return { hasError: true, error }; }
  componentDidCatch(error, errorInfo) {
    try {
      logError("react.boundary", error?.message || String(error), errorInfo?.componentStack || "", error?.stack || "");
    } catch {}
  }
  render() {
    if (this.state.hasError) return (
      <div style={{ minHeight: "100vh", background: "#0a0a0a", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ fontSize: 40, marginBottom: 16 }}>⚠️</div>
        <div style={{ fontSize: 18, fontWeight: 800, color: "#edf2f7", marginBottom: 8 }}>Algo salió mal</div>
        <div style={{ fontSize: 14, color: "#a8a8a8", marginBottom: 24, textAlign: "center" }}>La app encontró un error inesperado.</div>
        <button onClick={() => window.location.reload()}
          style={{ background: "linear-gradient(135deg, #e58cc4, #c45a9e)", color: "white", border: "none", borderRadius: 12, padding: "13px 24px", fontSize: 15, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
          Recargar app
        </button>
      </div>
    );
    return this.props.children;
  }
}

// ─── LOADING SCREEN ───────────────────────────────────────────────────────────
const LoadingScreen = ({ retry, error }) => (
  <div style={{ minHeight: "100vh", background: "#0a0a0a", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24, fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif" }}>
    <GlobalStyles/>
    <img src="/logo-mini.svg" alt="GluteFactoryy" style={{ width: 120, maxWidth: "50vw", height: "auto", display: "block", marginBottom: 20 }} />
    <div style={{ fontSize: 24, fontWeight: 900, color: "#e58cc4", letterSpacing: "-0.02em", marginBottom: 8, fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif" }}>Glute Factoryy</div>
    {error ? (
      <>
        <div style={{ fontSize: 14, color: "#e05a5a", marginBottom: 20, textAlign: "center" }}>No se pudo conectar. Revisa tu conexión.</div>
        <button onClick={retry}
          style={{ background: "linear-gradient(135deg, #e58cc4, #c45a9e)", color: "white", border: "none", borderRadius: 12, padding: "13px 24px", fontSize: 15, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
          Reintentar
        </button>
      </>
    ) : (
      <div style={{ fontSize: 14, color: "#a8a8a8", animation: "pulse 1.5s infinite" }}>Conectando...</div>
    )}
  </div>
);

// ═══════════════════════════════════════════════════════════════════════════════
// ─── ROOT ─────────────────────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════
export default function App() {
  const [db, setDb] = useState(INITIAL_DB);
  const [currentUser, setCurrentUser] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [appReady, setAppReady] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [customFoods, setCustomFoods] = useState([]);
  const [customExercises, setCustomExercises] = useState([]);
  const [subscriptions, setSubscriptions] = useState([]);
  const [admins, setAdmins] = useState([]);
  const [secondaryErrors, setSecondaryErrors] = useState([]);
  // Ensure viewport is set correctly for mobile (no pinch-zoom-out needed)
  useEffect(() => {
    if (typeof document === "undefined") return;
    let vp = document.querySelector('meta[name="viewport"]');
    if (!vp) {
      vp = document.createElement("meta");
      vp.name = "viewport";
      document.head.appendChild(vp);
    }
    vp.content = "width=device-width, initial-scale=1, viewport-fit=cover";

    // Also prevent automatic iOS zoom when focusing inputs (requires font-size ≥ 16px on inputs)
    const style = document.createElement("style");
    style.id = "gf-mobile-fix";
    style.textContent = `
      html, body { -webkit-text-size-adjust: 100%; touch-action: manipulation; }
      input, select, textarea { font-size: 16px !important; }
      * { -webkit-tap-highlight-color: transparent; }
    `;
    if (!document.getElementById("gf-mobile-fix")) document.head.appendChild(style);
  }, []);

  // Cargas secundarias: devuelven exito/fallo, no bloquean la entrada y si
  // fallan queda un aviso visible (banner) en vez de fallar en silencio.
  const noteSecondary = useCallback((label, ok) => {
    setSecondaryErrors(prev => ok
      ? prev.filter(x => x !== label)
      : (prev.includes(label) ? prev : [...prev, label]));
  }, []);

  const loadCustomFoods = useCallback(async () => {
    const rows = await sb.selectAll("custom_foods", "?order=name,id");
    if (Array.isArray(rows)) { setCustomFoods(rows); noteSecondary("alimentos", true); return true; }
    noteSecondary("alimentos", false);
    return false;
  }, [noteSecondary]);

  const loadCustomExercises = useCallback(async () => {
    const rows = await sb.selectAll("custom_exercises", "?order=name,id");
    if (Array.isArray(rows)) { setCustomExercises(rows); noteSecondary("ejercicios", true); return true; }
    noteSecondary("ejercicios", false);
    return false;
  }, [noteSecondary]);

  const loadAdmins = useCallback(async () => {
    const rows = await sb.selectAll("admins", "?select=id,name,email,role&order=name,id");
    if (Array.isArray(rows)) { setAdmins(rows); noteSecondary("administradores", true); return true; }
    noteSecondary("administradores", false);
    return false;
  }, [noteSecondary]);

  const loadFromSupabase = useCallback(async (asUser = null) => {
    setSyncing(true);
    setLoadError(false);
    try {
      const [clients, weights, notes, clientData, checkins, subscriptions] = await Promise.all([
        sb.selectAll("clients", "?select=*&order=created_at,id"),
        sb.selectAll("weight_entries", "?select=*&order=date,id"),
        sb.selectAll("coach_notes", "?select=*&order=created_at.desc,id"),
        sb.selectAll("client_data", "?select=*&order=client_id"),
        sb.selectAll("checkins", "?select=*&order=week_number.desc,id"),
        sb.selectAll("client_subscriptions", "?select=*&order=client_id"),
      ]);
      if (![clients, weights, notes, clientData, checkins, subscriptions].every(Array.isArray)) throw new Error(sbErr("No se pudo cargar la base de datos completa"));
      setDb(prev => mergeSupabaseIntoDb(prev, { clients, weights, notes, clientData, checkins }));
      setSubscriptions(subscriptions);
      // Secundarias en paralelo: si fallan, banner, pero no bloquean la entrada
      await Promise.all([loadCustomFoods(), loadCustomExercises(), loadAdmins()]);
      // Avisos de renovacion (solo admins): tampoco bloquean la entrada
      const who = asUser || currentUser;
      if (who && (who.role === "admin" || who.role === "superadmin")) {
        try { await checkRenewalNotifications(subscriptions || [], clients || []); } catch {}
      }
      setSyncing(false);
      return true;
    } catch (e) {
      console.error("Supabase load error:", e);
      setLoadError(true);
      setSyncing(false);
      return false;
    }
  }, [loadCustomFoods, loadCustomExercises, loadAdmins, currentUser]);

  // Initial load on mount
  useEffect(() => {
    // Migracion: si gf_currentUser guardaba la contraseña, reescribir sin ella
    try {
      const raw = localStorage.getItem("gf_currentUser");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && "password" in parsed) persistCurrentUser(parsed);
      }
    } catch {}
    const init = async () => {
      const ok = await loadFromSupabase();
      if (ok) setAppReady(true); // si falla, se queda la pantalla de error con Reintentar
    };
    init();
  }, []);

  // Devuelve true, false (credenciales), "blocked", "inactive" o "network".
  // "network" = no se pudo comprobar (sb.select null): no cuenta como fallo
  // ni debe borrar el usuario recordado.
  const login = useCallback(async (rawEmail, password) => {
    const email = cleanEmailOf(rawEmail);
    if (!email || !password) return false;
    const emailPattern = ilikePattern(email);
    // ── Brute force: 5 fallos seguidos en 15 min, contando solo los
    // posteriores al ultimo acceso correcto ──────────────────────────────
    const since = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const attempts = await sb.select("login_attempts",
      `?email=ilike.${encodeURIComponent(emailPattern)}&created_at=gte.${encodeURIComponent(since)}&order=created_at.desc&select=success,created_at`);
    if (!Array.isArray(attempts)) return "network";
    let recentFails = 0;
    for (const a of attempts) {
      if (a.success) break;
      recentFails++;
    }
    if (recentFails >= 5) return "blocked";

    // Buscar por email y comparar la contraseña en cliente: nunca viaja en
    // la query string. Siempre revalidar contra Supabase.
    const adminRows = await sb.select("admins", `?email=ilike.${encodeURIComponent(emailPattern)}`);
    if (!Array.isArray(adminRows)) return "network";
    const a = adminRows.find(x => x.password === password);
    if (a) {
      const adminUser = { id: a.id, email: a.email, role: a.role, name: a.name, passwordChanged: a.password_changed || false };
      setDb(p => ({ ...p, users: p.users.find(u => u.id === a.id) ? p.users : [...p.users, { ...adminUser, password: a.password }] }));
      await sb.insert("login_attempts", { email, success: true });
      // Entrar solo cuando los datos han cargado (si no, ClientApp/AdminApp
      // verian una BD vacia y podrian expulsar)
      const loaded = await loadFromSupabase(adminUser);
      if (!loaded) return "network";
      persistCurrentUser(adminUser);
      setCurrentUser(adminUser);
      return true;
    }

    const clientRows = await sb.select("clients", `?email=ilike.${encodeURIComponent(emailPattern)}`);
    if (!Array.isArray(clientRows)) return "network";
    const c = clientRows.find(x => x.password === password);
    if (c) {
      if (c.status && c.status !== "active") return "inactive";
      const clientUser = {
        id: c.user_id || c.id, email: c.email,
        role: "client", name: c.name, clientId: c.id,
      };
      setDb(p => ({ ...p, users: p.users.find(u => u.id === clientUser.id) ? p.users : [...p.users, { ...clientUser, password: c.password }] }));
      await sb.insert("login_attempts", { email, success: true });
      const loaded = await loadFromSupabase(clientUser);
      if (!loaded) return "network";
      persistCurrentUser(clientUser);
      setCurrentUser(clientUser);
      return true;
    }

    // Credenciales incorrectas (comprobado): registrar el fallo
    await sb.insert("login_attempts", { email, success: false });
    return false;
  }, [loadFromSupabase]);

  const logout = useCallback(() => {
    try {
      localStorage.removeItem("gf_currentUser");
      localStorage.removeItem("gf_rememberMe");
      // Borradores locales con datos de salud: no dejarlos en un dispositivo compartido
      Object.keys(localStorage)
        .filter(k => k.startsWith("gf_questionnaire_") || k.startsWith("checkin:"))
        .forEach(k => localStorage.removeItem(k));
    } catch {}
    setCurrentUser(null);
  }, []);

  // Show loading screen until app is ready
  if (!appReady) return <LoadingScreen error={loadError} retry={async () => { const ok = await loadFromSupabase(); if (ok) setAppReady(true); }}/>;

  return (
    <ErrorBoundary>
      <Ctx.Provider value={{ currentUser, setCurrentUser, db, setDb, login, logout, syncing, loadFromSupabase, loadError, secondaryErrors, customFoods, loadCustomFoods, customExercises, loadCustomExercises, subscriptions, setSubscriptions, admins, loadAdmins }}>
        <GlobalStyles/>
        {(loadError || secondaryErrors.length > 0) && (
          <div role="alert" style={{ position: "sticky", top: 0, zIndex: 200, background: "rgba(224,90,90,0.16)", borderBottom: "1.5px solid rgba(224,90,90,0.4)", color: "#ffb3b3", padding: "calc(env(safe-area-inset-top, 0px) + 10px) 16px 10px", fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span>{loadError
              ? "⚠️ No se pudieron cargar los datos. Puede que veas información desactualizada."
              : `⚠️ No se pudo cargar: ${secondaryErrors.join(", ")}.`}</span>
            <button onClick={() => loadFromSupabase()} disabled={syncing}
              style={{ background: "none", border: "1.5px solid rgba(224,90,90,0.5)", borderRadius: 8, color: "#ffb3b3", fontFamily: "inherit", fontSize: 12, fontWeight: 800, cursor: syncing ? "default" : "pointer", padding: "6px 12px", minHeight: 40, flexShrink: 0 }}>
              {syncing ? "Cargando…" : "Reintentar"}
            </button>
          </div>
        )}
        {!currentUser
          ? <Login/>
          : (currentUser.role === "superadmin" || currentUser.role === "admin")
            ? <AdminApp/>
            : <ClientApp/>
        }
      </Ctx.Provider>
    </ErrorBoundary>
  );
}
