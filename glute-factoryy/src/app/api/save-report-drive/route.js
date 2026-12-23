// POST /api/save-report-drive
// Botón «Descargar reporte» (Pol, 2026-12-19): genera el PDF del check-in
// (respuestas, peso, fechas y fotos) y lo guarda automáticamente en Google
// Drive, en CLIENTAS/<CLIENTA>/REPORTES, creando carpeta/subcarpeta si no
// existen y sin duplicar (si el PDF de ese check-in ya está, se actualiza).
//
// Mismo patrón de seguridad que /api/create-drive-folder: admin verificado
// contra `admins`, datos leídos de la BD en servidor, credenciales Google
// solo en variables de Vercel, límite por admin/IP, sin secretos en logs.
import { createSign } from "node:crypto";
import { verifyAdmin } from "../../../lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SB_URL = process.env.SUPABASE_URL || "https://ndaryiybcfgcqrypmpkk.supabase.co";
// Sin service_role: clave publicable + JWT del admin reenviado (RLS decide).
const SB_KEY = process.env.SUPABASE_PUBLISHABLE_KEY
  || "sb_publishable_Kl5tM_Lsi9BR7cYCL0DigA_S16rNYn2";
const DEFAULT_CLIENTAS_ID = "1yHRhKxP-5GjFNyoi3CL3hzUJFaGRm9dZ";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

const cleanEmail = v => String(v || "").trim().toLowerCase();
const cleanPassword = v => String(v || "").trim();
const ilikePattern = v => String(v || "").replace(/[%_\\]/g, "\\$&");
const folderNameOf = name => String(name || "").trim().replace(/\s+/g, " ").toUpperCase();
const normFolder = v => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .trim().toLowerCase().replace(/\s+/g, " ");

async function sbSelect(table, query, token) {
  const r = await fetch(`${SB_URL}/rest/v1/${table}${query}`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) return null;
  const data = await r.json().catch(() => null);
  return Array.isArray(data) ? data : null;
}

// ─── Token de Google Drive (mismo que create-drive-folder) ──────────────────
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
    } catch { /* no configurado */ }
  }
  if (!email || !key) return null;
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

// ─── PDF sin dependencias ────────────────────────────────────────────────────
// Texto WinAnsi (latin1) con Helvetica; fotos JPEG incrustadas tal cual.
const pdfEscape = s => String(s || "")
  .replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
const toLatin1 = s => Buffer.from(String(s || ""), "latin1");

function wrapText(text, maxChars) {
  const out = [];
  for (const para of String(text || "").split(/\n+/)) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(""); continue; }
    let line = "";
    for (const w of words) {
      if (line && (line + " " + w).length > maxChars) { out.push(line); line = w; }
      else line = line ? line + " " + w : w;
      while (line.length > maxChars) { out.push(line.slice(0, maxChars)); line = line.slice(maxChars); }
    }
    if (line) out.push(line);
  }
  return out;
}

function jpegSize(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xFF) { i++; continue; }
    const marker = buf[i + 1];
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

function buildPdf({ title, lines, photos }) {
  // lines: [{text, size, bold, gap}]
  const PAGE_W = 595, PAGE_H = 842, MARGIN = 48;
  const pages = [];
  let page = { ops: [], y: PAGE_H - MARGIN };
  const newPage = () => { pages.push(page); page = { ops: [], y: PAGE_H - MARGIN }; };
  const drawText = (text, size, bold) => {
    const lh = size * 1.45;
    if (page.y - lh < MARGIN) newPage();
    page.y -= lh;
    page.ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${MARGIN} ${page.y.toFixed(1)} Td (${pdfEscape(text)}) Tj ET`);
  };
  drawText(title, 20, true);
  page.y -= 6;
  for (const l of lines) {
    if (l.gap) page.y -= l.gap;
    const maxChars = l.size >= 13 ? 62 : 92;
    for (const w of wrapText(l.text, maxChars)) drawText(w, l.size || 11, l.bold);
  }
  for (const ph of photos) {
    const maxW = PAGE_W - MARGIN * 2, maxH = 460;
    const scale = Math.min(maxW / ph.width, maxH / ph.height);
    const w = Math.round(ph.width * scale), h = Math.round(ph.height * scale);
    if (page.y - h - 30 < MARGIN) newPage();
    page.y -= 22;
    page.ops.push(`BT /F2 12 Tf ${MARGIN} ${page.y.toFixed(1)} Td (${pdfEscape(ph.label)}) Tj ET`);
    page.y -= h + 8;
    page.ops.push(`q ${w} 0 0 ${h} ${MARGIN} ${page.y.toFixed(1)} cm /Im${ph.index} Do Q`);
  }
  pages.push(page);

  // Objetos: 1 catálogo, 2 páginas, 3/4 fuentes, luego imágenes y páginas.
  const objects = [];
  const addObj = body => { objects.push(body); return objects.length; };
  addObj(null); // 1 catalog (rellenar al final)
  addObj(null); // 2 pages
  addObj(toLatin1("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"));
  addObj(toLatin1("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"));
  const imageObjNums = photos.map(ph => addObj(Buffer.concat([
    toLatin1(`<< /Type /XObject /Subtype /Image /Width ${ph.width} /Height ${ph.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${ph.data.length} >>\nstream\n`),
    ph.data,
    toLatin1("\nendstream"),
  ])));
  const pageObjNums = [];
  for (const p of pages) {
    const content = toLatin1(p.ops.join("\n"));
    const contentNum = addObj(Buffer.concat([
      toLatin1(`<< /Length ${content.length} >>\nstream\n`), content, toLatin1("\nendstream"),
    ]));
    const xobj = photos.length
      ? ` /XObject << ${photos.map((ph, i) => `/Im${ph.index} ${imageObjNums[i]} 0 R`).join(" ")} >>`
      : "";
    pageObjNums.push(addObj(toLatin1(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobj} >> /Contents ${contentNum} 0 R >>`)));
  }
  objects[0] = toLatin1("<< /Type /Catalog /Pages 2 0 R >>");
  objects[1] = toLatin1(`<< /Type /Pages /Kids [${pageObjNums.map(n => `${n} 0 R`).join(" ")}] /Count ${pageObjNums.length} >>`);

  const chunks = [toLatin1("%PDF-1.4\n")];
  const offsets = [0];
  let pos = chunks[0].length;
  objects.forEach((body, i) => {
    offsets[i + 1] = pos;
    const head = toLatin1(`${i + 1} 0 obj\n`);
    const tail = toLatin1("\nendobj\n");
    chunks.push(head, body, tail);
    pos += head.length + body.length + tail.length;
  });
  const xrefPos = pos;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  chunks.push(toLatin1(xref));
  return Buffer.concat(chunks);
}

// ─── Contenido del reporte ───────────────────────────────────────────────────
const fmtDate = v => {
  const s = String(v || "").slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
};

function reportLines(client, ci) {
  const r = (ci.external_factors && typeof ci.external_factors === "object" && !Array.isArray(ci.external_factors))
    ? (ci.external_factors.report || {}) : {};
  const factors = Array.isArray(ci.external_factors) ? ci.external_factors
    : (Array.isArray(ci.external_factors?.factors) ? ci.external_factors.factors : []);
  const week = String(ci.week_number || "").split("#")[0];
  const isExtra = String(ci.week_number || "").includes("#");
  const rows = [
    ["Clienta", client.name],
    ["Fecha del reporte", fmtDate(r.date || ci.saved_at)],
    ["Semana", `${week}${isExtra ? " (check-in extra)" : ""}`],
    ["Peso", ci.weight_kg != null ? `${ci.weight_kg} kg` : ""],
    ["Peso semana pasada", r.prevWeight ? `${r.prevWeight} kg` : ""],
    ["Diferencia de peso", (r.weightDiff !== "" && r.weightDiff != null) ? `${Number(r.weightDiff) > 0 ? "+" : ""}${r.weightDiff} kg` : ""],
    ["Estatura", r.height ? `${r.height} cm` : ""],
    ["Cumplimiento dieta", ci.diet_compliance != null ? `${ci.diet_compliance}%` : ""],
    ["Cumplimiento entreno", ci.training_compliance != null ? `${ci.training_compliance}%` : ""],
    ["Cumplimiento cardio", ci.cardio_compliance != null ? `${ci.cardio_compliance}%` : ""],
    ["Energía", ci.energy != null ? `${ci.energy}/10` : ""],
    ["Alimentación - explicación", r.dietText],
    ["Alimentos a cambiar / que no le gustan", r.foodsChange],
    ["Nivel de apetito", r.appetite || ci.hunger],
    ["Digestiones", r.digestion],
    ["Sesiones de entrenamiento esta semana", r.trainingSessions],
    ["Sensaciones - fuerza", r.strength],
    ["Sensaciones - congestión", r.congestion],
    ["Sensaciones - recuperación", r.trainingRecovery],
    ["Rendimiento del entrenamiento", r.performanceText],
    ["Cambio de rendimiento vs semana pasada", r.performanceChange],
    ["Horas dormidas", r.sleepHours ? `${r.sleepHours} h` : ""],
    ["Recuperación / descanso en su día a día", r.dailyRecovery || ci.sleep_quality],
    ["Estrés", r.stress],
    ["Cardio - duración", r.cardioDuration],
    ["Cardio - sesiones esta semana", r.cardioSessions],
    ["Día del ciclo menstrual", r.cycleDay],
    ["Hinchazón zona baja abdominal", r.symptoms?.bloating],
    ["Dolores y cólicos", r.symptoms?.cramps],
    ["Dolor articular", r.symptoms?.jointPain],
    ["Fatiga o cansancio", r.symptoms?.fatigue],
    ["Ansiedad o antojos", r.symptoms?.anxietyCravings],
    ["Duración de los síntomas", r.symptomDuration],
    ["Molestias", ci.discomfort],
    ["Factores externos", factors.join(", ")],
    ["Comentario", ci.comment],
  ].filter(([, v]) => v !== "" && v != null && String(v).trim() !== "");
  const lines = [{ text: "GluteFactory - Reporte de check-in", size: 13, bold: true, gap: 4 }];
  for (const [label, v] of rows) lines.push({ text: `${label}: ${v}`, size: 11, gap: 2 });
  return { lines, week, date: fmtDate(r.date || ci.saved_at) };
}

async function fetchPhoto(url, label, index, token) {
  if (!url) return null;
  try {
    // Bucket privado: extraer la ruta y leerla con la clave de servidor
    // (JWT del admin, política Storage admin_all). URL externa: no se sigue.
    let target = null;
    for (const marker of ["/storage/v1/object/public/checkin-photos/", "/storage/v1/object/sign/checkin-photos/", "/storage/v1/object/checkin-photos/"]) {
      const idx = String(url).indexOf(marker);
      if (idx >= 0) { target = `${SB_URL}/storage/v1/object/checkin-photos/${String(url).slice(idx + marker.length).split("?")[0]}`; break; }
    }
    if (!target && !/^https?:\/\//i.test(String(url))) {
      target = `${SB_URL}/storage/v1/object/checkin-photos/${String(url).split("/").map(encodeURIComponent).join("/")}`;
    }
    if (!target) return null;
    const r = await fetch(target, {
      headers: { apikey: SB_KEY, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) return null;
    const data = Buffer.from(await r.arrayBuffer());
    if (data.length > 8 * 1024 * 1024) return null;
    const size = jpegSize(data);
    if (!size) return null;
    return { label, index, data, ...size };
  } catch { return null; }
}

// ─── Drive: carpeta hija por nombre (sin duplicar) ───────────────────────────
async function findChildFolder(token, parentId, name) {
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
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw Object.assign(new Error("drive_list"), { code: `drive_list_${r.status}` });
    const data = await r.json().catch(() => null);
    const found = (data?.files || []).find(f => normFolder(f.name) === normFolder(name));
    if (found) return found;
    pageToken = data?.nextPageToken || "";
  } while (pageToken);
  return null;
}

async function ensureFolder(token, parentId, name) {
  const existing = await findChildFolder(token, parentId, name);
  if (existing) return existing;
  const r = await fetch(
    "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,webViewLink",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parentId] }),
      signal: AbortSignal.timeout(20000),
    });
  if (!r.ok) throw Object.assign(new Error("drive_create"), { code: `drive_create_${r.status}` });
  const folder = await r.json().catch(() => null);
  if (!folder?.id) throw Object.assign(new Error("drive_create"), { code: "drive_create_empty" });
  return folder;
}

async function findChildFile(token, parentId, name) {
  const params = new URLSearchParams({
    q: `'${parentId}' in parents and trashed = false`,
    fields: "files(id,name,webViewLink)",
    pageSize: "1000",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const r = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw Object.assign(new Error("drive_list"), { code: `drive_list_${r.status}` });
  const data = await r.json().catch(() => null);
  return (data?.files || []).find(f => normFolder(f.name) === normFolder(name)) || null;
}

export async function POST(req) {
  if (!serviceAccount() && !oauthConfig()) return json(503, { ok: false, notConfigured: true });

  let body;
  try { body = await req.json(); } catch { return json(400, { ok: false }); }
  const clientId = String(body?.clientId || "").trim();
  const weekNumber = String(body?.weekNumber || "").trim();
  if (!clientId || !weekNumber) return json(400, { ok: false });

  // Admin válido por su JWT de Supabase Auth (tabla admins).
  const admin = await verifyAdmin(req);
  if (!admin) return json(401, { ok: false });

  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  if (rateLimited(`${admin.id}:${ip}`)) return json(429, { ok: false });

  const [clients, checkins] = await Promise.all([
    sbSelect("clients", `?id=eq.${encodeURIComponent(clientId)}&select=id,name,email`, admin.token),
    sbSelect("checkins", `?client_id=eq.${encodeURIComponent(clientId)}&week_number=eq.${encodeURIComponent(weekNumber)}&select=*`, admin.token),
  ]);
  if (!clients || !checkins) return json(502, { ok: false });
  const client = clients[0];
  const ci = checkins[0];
  if (!client || !ci) return json(404, { ok: false });

  try {
    const { lines, week, date } = reportLines(client, ci);
    const photoSpecs = [
      [ci.photo_url, "Foto frente"],
      [ci.photo_url_side, "Foto perfil"],
      [ci.photo_url_back, "Foto espalda"],
    ];
    const photos = (await Promise.all(photoSpecs.map(([url, label], i) => fetchPhoto(url, label, i, admin.token))))
      .filter(Boolean);
    const pdf = buildPdf({ title: `Reporte - ${client.name}`, lines, photos });
    const fileName = `Reporte ${date.replace(/\//g, "-")} semana ${week}${weekNumber.includes("#") ? " extra" : ""}.pdf`;

    const token = await googleAccessToken();
    const parentId = String(process.env.GOOGLE_DRIVE_CLIENTAS_FOLDER_ID || "").trim() || DEFAULT_CLIENTAS_ID;
    const clientFolder = await ensureFolder(token, parentId, folderNameOf(client.name));
    const reportesFolder = await ensureFolder(token, clientFolder.id, "REPORTES");
    const existingFile = await findChildFile(token, reportesFolder.id, fileName);

    let file;
    if (existingFile) {
      const r = await fetch(
        `https://www.googleapis.com/upload/drive/v3/files/${existingFile.id}?uploadType=media&supportsAllDrives=true&fields=id,name,webViewLink`,
        {
          method: "PATCH",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/pdf" },
          body: pdf,
          signal: AbortSignal.timeout(60000),
        });
      if (!r.ok) { const err = await r.json().catch(() => null); throw Object.assign(new Error("drive_update"), { code: `drive_update_${r.status}_${err?.error?.errors?.[0]?.reason || err?.error?.status || "?"}` }); }
      file = await r.json().catch(() => null);
    } else {
      const boundary = `gf-report-${Date.now()}`;
      const metadata = JSON.stringify({ name: fileName, parents: [reportesFolder.id], mimeType: "application/pdf" });
      const payload = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`),
        pdf,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      const r = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
          body: payload,
          signal: AbortSignal.timeout(60000),
        });
      if (!r.ok) { const err = await r.json().catch(() => null); throw Object.assign(new Error("drive_upload"), { code: `drive_upload_${r.status}_${err?.error?.errors?.[0]?.reason || err?.error?.status || "?"}` }); }
      file = await r.json().catch(() => null);
    }
    if (!file?.id) throw Object.assign(new Error("drive_upload"), { code: "drive_upload_empty" });

    return json(200, {
      ok: true,
      fileId: file.id,
      fileName: file.name || fileName,
      fileUrl: file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`,
      folderUrl: reportesFolder.webViewLink || `https://drive.google.com/drive/folders/${reportesFolder.id}`,
      updated: Boolean(existingFile),
      photos: photos.length,
    });
  } catch (e) {
    console.error("save-report-drive failed:", e?.code || "unknown");
    return json(502, { ok: false, code: e?.code || "unknown" });
  }
}
