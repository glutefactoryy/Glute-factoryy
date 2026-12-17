// POST /api/send-access-email
// Envía el email de acceso (usuario + contraseña) DESDE glutefactoryy@gmail.com
// vía Gmail SMTP autenticado con contraseña de aplicación de Google.
//
// Variables de entorno SOLO en servidor (Vercel → Settings → Environment Variables):
//   GMAIL_USER          = glutefactoryy@gmail.com
//   GMAIL_APP_PASSWORD  = contraseña de aplicación de 16 caracteres (con 2FA activo)
// Sin ellas responde 503 { ok:false, notConfigured:true } y la UI lo dice sin
// fingir envío (queda el mailto desde el correo de Pol).
//
// Anti-relay (aún sin Supabase Auth/RLS, ver revisión de seguridad pendiente):
//  1. Exige credenciales de un admin real (email + contraseña) y las verifica
//     contra la tabla `admins` en servidor. Sin admin válido: 401, no envía.
//  2. La destinataria debe existir en `clients` o `admins` y la contraseña a
//     enviar debe ser exactamente la guardada para esa cuenta. No se puede
//     enviar texto libre ni a direcciones arbitrarias: el contenido es fijo.
//  3. Límite de envíos por admin/IP (memoria de instancia, best effort).
// Nunca se registra ninguna contraseña en logs.
import nodemailer from "nodemailer";
import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SB_URL = process.env.SUPABASE_URL || "https://ndaryiybcfgcqrypmpkk.supabase.co";
// Clave publicable (ya viaja en el frontend); NO es un secreto. Si algún día
// se activa RLS, poner aquí la service role SOLO en variables de Vercel.
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
  || process.env.SUPABASE_PUBLISHABLE_KEY
  || "sb_publishable_Kl5tM_Lsi9BR7cYCL0DigA_S16rNYn2";

const cleanEmail = v => String(v || "").trim().toLowerCase();
const cleanPassword = v => String(v || "").trim();
const ilikePattern = v => String(v || "").replace(/[%_\\]/g, "\\$&");
const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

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

// Límite best effort por instancia: 20 envíos / 10 min por admin+IP.
const hits = new Map();
function rateLimited(key) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const list = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (list.length >= 20) { hits.set(key, list); return true; }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 500) for (const [k, v] of hits) if (!v.some(t => now - t < windowMs)) hits.delete(k);
  return false;
}

const json = (status, body) => Response.json(body, { status });

export async function POST(req) {
  const fromEmail = cleanEmail(process.env.EMAIL_FROM || "help@glutefactoryy.com");
  const resendKey = String(process.env.RESEND_API_KEY || "").trim();
  const smtpHost = String(process.env.SMTP_HOST || "").trim();
  const smtpPort = Number(process.env.SMTP_PORT || 465);
  const smtpUser = cleanEmail(process.env.SMTP_USER || fromEmail);
  const smtpPass = String(process.env.SMTP_PASSWORD || "").replace(/\s+/g, "");
  const gmailUser = cleanEmail(process.env.GMAIL_USER || "");
  const gmailPass = String(process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
  const configured = Boolean(resendKey || (smtpHost && smtpUser && smtpPass) || (gmailUser && gmailPass));
  if (!configured) return json(503, { ok: false, notConfigured: true });

  let body;
  try { body = await req.json(); } catch { return json(400, { ok: false }); }
  const email = cleanEmail(body?.email);
  const password = cleanPassword(body?.password);
  const adminEmail = cleanEmail(body?.adminEmail);
  const adminPassword = cleanPassword(body?.adminPassword);
  if (!isEmail(email) || !password || !adminEmail || !adminPassword) return json(400, { ok: false });

  // 1) Admin válido, verificado en servidor contra la BD.
  const admins = await sbSelect("admins",
    `?email=ilike.${encodeURIComponent(ilikePattern(adminEmail))}&select=id,name,email,password`);
  if (!admins) return json(502, { ok: false });
  const admin = admins.find(a => safeEqual(cleanPassword(a.password), adminPassword));
  if (!admin) return json(401, { ok: false });

  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  if (rateLimited(`${admin.id}:${ip}`)) return json(429, { ok: false });

  // 2) Destinataria real y contraseña idéntica a la guardada (contenido fijo).
  const pat = encodeURIComponent(ilikePattern(email));
  const [clients, adminTargets] = await Promise.all([
    sbSelect("clients", `?email=ilike.${pat}&select=id,name,email,password`),
    sbSelect("admins", `?email=ilike.${pat}&select=id,name,email,password`),
  ]);
  if (!clients || !adminTargets) return json(502, { ok: false });
  const target = [...clients, ...adminTargets]
    .find(u => cleanEmail(u.email) === email && safeEqual(cleanPassword(u.password), password));
  if (!target) return json(403, { ok: false });

  const name = String(target.name || "").trim();
  const text = [
    `Hola${name ? ` ${name}` : ""},`,
    "",
    "Ya tienes tu acceso a la app de GluteFactoryy:",
    "",
    "App: https://www.glutefactoryy.com",
    `Usuario: ${email}`,
    `Contraseña: ${password}`,
    "",
    "Al entrar por primera vez podrás cambiar la contraseña por una tuya.",
    "",
    "¡Bienvenida al equipo!",
  ].join("\n");

  try {
    if (resendKey) {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: `GluteFactoryy <${fromEmail}>`,
          to: [email],
          reply_to: fromEmail,
          subject: "Tu acceso a GluteFactoryy",
          text,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw Object.assign(new Error("resend"), { code: `resend_${r.status}` });
    } else {
      const useSmtp = Boolean(smtpHost && smtpUser && smtpPass);
      const transporter = nodemailer.createTransport(useSmtp ? {
        host: smtpHost,
        port: smtpPort,
        secure: smtpPort === 465,
        auth: { user: smtpUser, pass: smtpPass },
      } : {
        host: "smtp.gmail.com",
        port: 465,
        secure: true,
        auth: { user: gmailUser, pass: gmailPass },
      });
      await transporter.sendMail({
        from: `GluteFactoryy <${useSmtp ? fromEmail : gmailUser}>`,
        replyTo: fromEmail,
        to: email,
        subject: "Tu acceso a GluteFactoryy",
        text,
      });
    }
    return json(200, { ok: true });
  } catch (e) {
    // Sin contraseñas ni cuerpo en logs; solo el código de error SMTP.
    console.error("send-access-email failed:", e?.code || e?.responseCode || "unknown");
    return json(502, { ok: false });
  }
}
