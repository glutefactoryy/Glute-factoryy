// POST /api/create-drive-folder
// Crea (si no existe) la carpeta de una clienta/usuario en Google Drive
// GLUTEFACTORYY > CLIENTAS, con su nombre en mayúsculas (convención actual:
// "LORENA ASENSI", "IRENE RIPOLL"...), y guarda el enlace en su ficha
// (clients/admins.drive_folder_id + drive_folder_url si las columnas existen).
//
// Credenciales SOLO en servidor (Vercel → Settings → Environment Variables).
// Opción A (recomendada): cuenta de servicio de Google Cloud con la carpeta
// CLIENTAS compartida con su email como Editor:
//   GOOGLE_SERVICE_ACCOUNT_EMAIL       = ...@....iam.gserviceaccount.com
//   GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = clave privada del JSON (con \n)
//   (o GOOGLE_SERVICE_ACCOUNT_JSON con el JSON completo de la clave)
// Opción B: OAuth de la cuenta dueña del Drive:
//   GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET /
//   GOOGLE_DRIVE_REFRESH_TOKEN
// Opcional: GOOGLE_DRIVE_CLIENTAS_FOLDER_ID (por defecto, la CLIENTAS actual).
// Sin credenciales responde 503 { ok:false, notConfigured:true } y la UI lo
// dice sin fingir que la carpeta existe.
//
// Seguridad (mismo patrón que /api/send-access-email):
//  1. Exige credenciales de un admin real, verificadas contra `admins`.
//  2. La persona debe existir en `clients` o `admins`; el nombre de la
//     carpeta sale de la base de datos, nunca de texto libre del cliente.
//  3. Idempotente: si ya hay carpeta con ese nombre (sin acentos/mayúsculas/
//     espacios extra) en CLIENTAS, devuelve esa y no crea duplicada.
//  4. Límite por admin/IP. Nunca se registran secretos ni contraseñas.
import { createSign, timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SB_URL = process.env.SUPABASE_URL || "https://ndaryiybcfgcqrypmpkk.supabase.co";
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
  || process.env.SUPABASE_PUBLISHABLE_KEY
  || "sb_publishable_Kl5tM_Lsi9BR7cYCL0DigA_S16rNYn2";
// Carpeta CLIENTAS actual (GLUTEFACTORYY > CLIENTAS). No es un secreto:
// sin credenciales de Google no da acceso a nada.
const DEFAULT_CLIENTAS_ID = "1yHRhKxP-5GjFNyoi3CL3hzUJFaGRm9dZ";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

const cleanEmail = v => String(v || "").trim().toLowerCase();
const cleanPassword = v => String(v || "").trim();
const ilikePattern = v => String(v || "").replace(/[%_\\]/g, "\\$&");
// Nombre de carpeta: mayúsculas y espacios simples, como las carpetas actuales.
const folderNameOf = name => String(name || "").trim().replace(/\s+/g, " ").toUpperCase();
// Comparación para no duplicar: sin acentos, mayúsculas ni espacios extra
// (hay carpetas actuales con espacio final, p. ej. "LORENA ASENSI ").
const normFolder = v => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .trim().toLowerCase().replace(/\s+/g, " ");

const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

async function sbSelect(table, query) {
  const r = await fetch(`${SB_URL}/rest/v1/${table}${query}`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) return null;
  const data = await r.json().catch(() => null);
  return Array.isArray(data) ? data : null;
}

// Guarda el enlace en la ficha. Si las columnas aún no existen (falta la
// migración SQL), devuelve false sin romper la creación de la carpeta.
async function sbSaveFolderLink(table, id, folderId, folderUrl) {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: {
        apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`,
        "Content-Type": "application/json", Prefer: "return=minimal",
      },
      body: JSON.stringify({ drive_folder_id: folderId, drive_folder_url: folderUrl }),
      signal: AbortSignal.timeout(15000),
    });
    return r.ok;
  } catch { return false; }
}

// ─── Token de Google Drive ───────────────────────────────────────────────────
const b64url = buf => Buffer.from(buf).toString("base64url");

function serviceAccount() {
  let email = String(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || "").trim();
  let key = String(process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || "").trim();
  const rawJson = String(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "").trim();
  if ((!email || !key) && rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      email = email || String(parsed.client_email || "").trim();
      key = key || String(parsed.private_key || "").trim();
    } catch { /* JSON inválido: se trata como no configurado */ }
  }
  if (!email || !key) return null;
  // En Vercel la clave suele pegarse con \n literales.
  return { email, key: key.replace(/\\n/g, "\n") };
}

function oauthConfig() {
  const clientId = String(process.env.GOOGLE_DRIVE_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.GOOGLE_DRIVE_CLIENT_SECRET || "").trim();
  const refreshToken = String(process.env.GOOGLE_DRIVE_REFRESH_TOKEN || "").trim();
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

async function googleAccessToken() {
  // OAuth de la cuenta dueña primero: la cuenta de servicio no tiene cuota
  // para ser dueña de archivos en un Drive personal (403 al subir PDF).
  const oauth = oauthConfig();
  if (oauth) {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        refresh_token: oauth.refreshToken,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw Object.assign(new Error("google_token"), { code: `google_token_${r.status}` });
    const data = await r.json().catch(() => null);
    if (!data?.access_token) throw Object.assign(new Error("google_token"), { code: "google_token_empty" });
    return data.access_token;
  }
  const sa = serviceAccount();
  if (sa) {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = b64url(JSON.stringify({
      iss: sa.email, scope: DRIVE_SCOPE,
      aud: "https://oauth2.googleapis.com/token",
      iat: now, exp: now + 3600,
    }));
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${claims}`);
    const jwt = `${header}.${claims}.${b64url(signer.sign(sa.key))}`;
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw Object.assign(new Error("google_token"), { code: `google_token_${r.status}` });
    const data = await r.json().catch(() => null);
    if (!data?.access_token) throw Object.assign(new Error("google_token"), { code: "google_token_empty" });
    return data.access_token;
  }
  return null;
}

// Límite best effort por instancia: 30 carpetas / 10 min por admin+IP.
const hits = new Map();
function rateLimited(key) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const list = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (list.length >= 30) { hits.set(key, list); return true; }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 500) for (const [k, v] of hits) if (!v.some(t => now - t < windowMs)) hits.delete(k);
  return false;
}

const json = (status, body) => Response.json(body, { status });

export async function POST(req) {
  if (!serviceAccount() && !oauthConfig()) return json(503, { ok: false, notConfigured: true });

  let body;
  try { body = await req.json(); } catch { return json(400, { ok: false }); }
  const clientId = String(body?.clientId || "").trim();
  const email = cleanEmail(body?.email);
  const adminEmail = cleanEmail(body?.adminEmail);
  const adminPassword = cleanPassword(body?.adminPassword);
  if ((!clientId && !email) || !adminEmail || !adminPassword) return json(400, { ok: false });

  // 1) Admin válido, verificado en servidor contra la BD.
  const admins = await sbSelect("admins",
    `?email=ilike.${encodeURIComponent(ilikePattern(adminEmail))}&select=id,name,email,password`);
  if (!admins) return json(502, { ok: false });
  const admin = admins.find(a => safeEqual(cleanPassword(a.password), adminPassword));
  if (!admin) return json(401, { ok: false });

  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  if (rateLimited(`${admin.id}:${ip}`)) return json(429, { ok: false });

  // 2) Persona real en clients o admins; nombre desde la BD.
  let target = null;
  let table = "clients";
  if (clientId) {
    const rows = await sbSelect("clients",
      `?id=eq.${encodeURIComponent(clientId)}&select=id,name,email`);
    if (!rows) return json(502, { ok: false });
    target = rows[0] || null;
  }
  if (!target && email) {
    const pat = encodeURIComponent(ilikePattern(email));
    const [clients, adminTargets] = await Promise.all([
      sbSelect("clients", `?email=ilike.${pat}&select=id,name,email`),
      sbSelect("admins", `?email=ilike.${pat}&select=id,name,email`),
    ]);
    if (!clients || !adminTargets) return json(502, { ok: false });
    target = clients.find(u => cleanEmail(u.email) === email) || null;
    if (!target) {
      target = adminTargets.find(u => cleanEmail(u.email) === email) || null;
      table = "admins";
    }
  }
  if (!target) return json(404, { ok: false });
  const folderName = folderNameOf(target.name);
  if (!folderName) return json(400, { ok: false });

  const parentId = String(process.env.GOOGLE_DRIVE_CLIENTAS_FOLDER_ID || "").trim() || DEFAULT_CLIENTAS_ID;

  try {
    const token = await googleAccessToken();
    const driveHeaders = { Authorization: `Bearer ${token}` };

    // 3) ¿Ya existe? Listar CLIENTAS y comparar normalizado (sin duplicar).
    let existing = null;
    let pageToken = "";
    do {
      const params = new URLSearchParams({
        q: `'${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
        fields: "nextPageToken,files(id,name,webViewLink)",
        pageSize: "1000",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const r = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
        headers: driveHeaders, signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) throw Object.assign(new Error("drive_list"), { code: `drive_list_${r.status}` });
      const data = await r.json().catch(() => null);
      existing = (data?.files || []).find(f => normFolder(f.name) === normFolder(folderName)) || null;
      pageToken = data?.nextPageToken || "";
    } while (!existing && pageToken);

    let folder = existing;
    if (!folder) {
      const r = await fetch(
        "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,webViewLink",
        {
          method: "POST",
          headers: { ...driveHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: folderName,
            mimeType: "application/vnd.google-apps.folder",
            parents: [parentId],
          }),
          signal: AbortSignal.timeout(20000),
        });
      if (!r.ok) throw Object.assign(new Error("drive_create"), { code: `drive_create_${r.status}` });
      folder = await r.json().catch(() => null);
      if (!folder?.id) throw Object.assign(new Error("drive_create"), { code: "drive_create_empty" });
    }

    const folderUrl = folder.webViewLink || `https://drive.google.com/drive/folders/${folder.id}`;
    const linked = await sbSaveFolderLink(table, target.id, folder.id, folderUrl);
    return json(200, {
      ok: true,
      folderId: folder.id,
      folderUrl,
      folderName: folder.name || folderName,
      existed: Boolean(existing),
      linked,
    });
  } catch (e) {
    // Sin secretos en logs; solo el código de error.
    console.error("create-drive-folder failed:", e?.code || "unknown");
    return json(502, { ok: false });
  }
}
