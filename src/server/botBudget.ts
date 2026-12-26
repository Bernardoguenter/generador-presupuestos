/**
 * Conexión para el bot de WhatsApp: crea un presupuesto de galpón/tinglado
 * sin entrar a la página, con los precios y el dólar de Preferencias.
 *
 * Corre en el servidor (Vercel, carpeta /api). Por eso los imports llevan
 * ".js" al final: Node los necesita así.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { buildStructureQuote, type StructureQuoteInput } from "../helpers/structureQuote.js";
import { getStructureDefaultsByWidth } from "../helpers/structureDefaults.js";
import {
  formatDetails,
  getDefaultCaption,
  getStructureDefaultDescription,
} from "../helpers/formatData.js";
import { paymentMethods } from "../helpers/staticData.js";
import { BUDGET_NUMBER_START } from "../common/lib/stats/numbering.js";
import type { Address, Company, Preferences, StructureBudget } from "@/types";

// ---------------------------------------------------------------------------
// Configuración (variables de entorno de Vercel)
// ---------------------------------------------------------------------------

export type BotEnv = {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** Clave privada que manda el bot en el encabezado Authorization */
  BOT_API_KEY?: string;
  /** Mail del usuario de la calculadora a nombre de quien se guardan los presupuestos del bot */
  BOT_USER_EMAIL?: string;
  /** Clave de Google Maps para el servidor (Geocoding API + Routes API) */
  GOOGLE_MAPS_SERVER_KEY?: string;
  /** Opcional: clave para firmar los links del PDF (si no está, se usa BOT_API_KEY) */
  PDF_LINK_SECRET?: string;
};

export const readEnv = (env: Record<string, string | undefined>): BotEnv => ({
  SUPABASE_URL: env.SUPABASE_URL || env.VITE_SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
  BOT_API_KEY: env.BOT_API_KEY,
  BOT_USER_EMAIL: env.BOT_USER_EMAIL,
  GOOGLE_MAPS_SERVER_KEY: env.GOOGLE_MAPS_SERVER_KEY || env.VITE_GOOGLE_API_KEY,
  PDF_LINK_SECRET: env.PDF_LINK_SECRET,
});

export type BotDeps = {
  env: BotEnv;
  fetch: typeof fetch;
  /** Para las pruebas: un cliente de Supabase falso */
  supabase?: SupabaseClient;
  now?: () => Date;
};

// ---------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------

type ErrorItem = { campo: string; mensaje: string };

export class BotError extends Error {
  status: number;
  codigo: string;
  campo?: string;
  errores?: ErrorItem[];
  constructor(
    status: number,
    codigo: string,
    message: string,
    extra: { campo?: string; errores?: ErrorItem[] } = {},
  ) {
    super(message);
    this.status = status;
    this.codigo = codigo;
    this.campo = extra.campo;
    this.errores = extra.errores;
  }
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Api-Key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS },
  });

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export const errorResponse = (error: unknown) => {
  if (error instanceof BotError) {
    return json(error.status, {
      ok: false,
      codigo: error.codigo,
      error: error.message,
      ...(error.campo ? { campo: error.campo } : {}),
      ...(error.errores ? { errores: error.errores } : {}),
    });
  }
  console.error(error);
  return json(500, {
    ok: false,
    codigo: "error_interno",
    error: "Hubo un error al armar el presupuesto. Probá de nuevo en un rato.",
  });
};

// ---------------------------------------------------------------------------
// Clave privada y links firmados
// ---------------------------------------------------------------------------

const sameText = (a: string, b: string) => {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

export const checkApiKey = (req: Request, env: BotEnv) => {
  if (!env.BOT_API_KEY) {
    throw new BotError(
      503,
      "sin_configurar",
      "La conexión del bot todavía no está configurada (falta BOT_API_KEY en Vercel).",
    );
  }
  const auth = req.headers.get("authorization") ?? "";
  const key = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : (req.headers.get("x-api-key") ?? "").trim();
  if (!key || !sameText(key, env.BOT_API_KEY)) {
    throw new BotError(401, "clave_invalida", "Falta la clave privada o no es correcta.");
  }
};

export type PdfLinkParams = {
  id: string;
  /** Dólar con el que se cotizó, así el PDF da el mismo importe que el bot */
  dolar: number;
  aguas: 1 | 2;
  fotos: boolean;
};

const linkPayload = (p: PdfLinkParams) =>
  `${p.id}|${p.dolar}|${p.aguas}|${p.fotos ? 1 : 0}`;

export const signPdfLink = (p: PdfLinkParams, env: BotEnv) => {
  const secret = env.PDF_LINK_SECRET || env.BOT_API_KEY;
  if (!secret) throw new BotError(503, "sin_configurar", "Falta BOT_API_KEY en Vercel.");
  return createHmac("sha256", secret).update(linkPayload(p)).digest("base64url").slice(0, 32);
};

export const buildPdfUrl = (origin: string, p: PdfLinkParams, env: BotEnv) => {
  const q = new URLSearchParams({
    d: String(p.dolar),
    a: String(p.aguas),
    f: p.fotos ? "1" : "0",
    t: signPdfLink(p, env),
  });
  return `${origin}/presupuesto/${encodeURIComponent(p.id)}/pdf?${q.toString()}`;
};

export const verifyPdfLink = (p: PdfLinkParams, token: string, env: BotEnv) => {
  const secret = env.PDF_LINK_SECRET || env.BOT_API_KEY;
  return !!secret && !!token && sameText(token, signPdfLink(p, env));
};

// ---------------------------------------------------------------------------
// Datos que manda el bot
// ---------------------------------------------------------------------------

const SIN_FACTOR = ["Cincalum n°25 acanalada", "Cincalum n°25 trapezoidal"];

const MATERIALES: Record<string, string> = {
  torsionado: "Hierro torsionado",
  "hierro torsionado": "Hierro torsionado",
  hierro: "Hierro torsionado",
  perfil: "Perfil u Ángulo",
  perfil_u: "Perfil u Ángulo",
  "perfil u": "Perfil u Ángulo",
  "perfil u ángulo": "Perfil u Ángulo",
  "perfil u angulo": "Perfil u Ángulo",
  "perfil u y ángulo": "Perfil u Ángulo",
  "perfil u y angulo": "Perfil u Ángulo",
  alma: "Alma llena",
  alma_llena: "Alma llena",
  "alma llena": "Alma llena",
};

const TIPOS: Record<string, "Galpón" | "Tinglado"> = {
  galpon: "Galpón",
  "galpón": "Galpón",
  tinglado: "Tinglado",
};

const sinAcentos = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

const numero = (campo: string, { min = 0, max = 1000 } = {}) =>
  z.coerce
    .number({
      required_error: `Falta ${campo}`,
      invalid_type_error: `${campo} tiene que ser un número`,
    })
    .refine((n) => Number.isFinite(n), `${campo} tiene que ser un número`)
    .refine((n) => n > min, `${campo} tiene que ser mayor a ${min}`)
    .refine((n) => n <= max, `${campo} no puede ser mayor a ${max}`);

const siNo = (campo: string) =>
  z.preprocess(
    (v) => {
      if (typeof v === "string") {
        const s = sinAcentos(v);
        if (["si", "true", "1", "con"].includes(s)) return true;
        if (["no", "false", "0", "sin", ""].includes(s)) return false;
      }
      if (v === 1) return true;
      if (v === 0) return false;
      return v;
    },
    z.boolean({ invalid_type_error: `${campo} tiene que ser sí o no (true/false)` }),
  );

const portonSchema = z.object({
  ancho: numero("el ancho del portón", { max: 30 }),
  alto: numero("el alto del portón", { max: 15 }),
});

const cerramientoSchema = z.union([
  z.coerce.number({ invalid_type_error: "cerramiento tiene que ser un número de metros" }).min(0),
  z.object({
    izquierdo: z.coerce.number().min(0),
    derecho: z.coerce.number().min(0),
    frente: z.coerce.number().min(0),
    fondo: z.coerce.number().min(0),
  }),
]);

export const botRequestSchema = z.object({
  cliente: z
    .string({ required_error: "Falta el nombre del cliente", invalid_type_error: "cliente tiene que ser un texto" })
    .trim()
    .min(1, "Falta el nombre del cliente")
    .max(120, "El nombre del cliente es muy largo"),
  material: z.string({ required_error: "Falta el material (torsionado, perfil_u o alma_llena)" }),
  tipo: z.string({ required_error: "Falta el tipo: galpon o tinglado" }),
  ancho: numero("el ancho", { max: 100 }),
  largo: numero("el largo", { max: 500 }),
  alto: numero("el alto", { max: 20 }).optional(),
  aguas: z.coerce
    .number({ invalid_type_error: "aguas tiene que ser 1 o 2" })
    .refine((n) => n === 1 || n === 2, "aguas tiene que ser 1 (un agua) o 2 (dos aguas)")
    .optional(),
  chapa_techo: z.string().optional(),
  chapa_lateral: z.string().optional(),
  chapa_color: siNo("chapa_color").optional(),
  chapa_color_techo: siNo("chapa_color_techo").optional(),
  chapa_color_lateral: siNo("chapa_color_lateral").optional(),
  membrana: siNo("membrana").optional(),
  membrana_techo: siNo("membrana_techo").optional(),
  membrana_lateral: siNo("membrana_lateral").optional(),
  cerramiento: cerramientoSchema.optional(),
  portones: z.array(portonSchema).max(10, "Como máximo 10 portones").optional(),
  canaletas: z.coerce.number({ invalid_type_error: "canaletas tiene que ser los metros de canaleta" }).min(0).max(2000).optional(),
  flete_localidad: z.string().trim().max(200).optional(),
  flete_km: z.coerce.number({ invalid_type_error: "flete_km tiene que ser un número" }).min(0).max(5000).optional(),
  iva: siNo("iva").optional(),
  margen_extra: z.coerce.number({ invalid_type_error: "margen_extra tiene que ser un número (%)" }).min(-50).max(200).optional(),
  fotos_3d: siNo("fotos_3d").optional(),
});

export type BotRequest = z.infer<typeof botRequestSchema>;

export type NormalizedRequest = StructureQuoteInput & {
  customer: string;
  roof_slopes: 1 | 2;
  budget_markup: number;
  include_renders: boolean;
  flete_localidad: string | null;
};

const zodErrors = (error: z.ZodError): ErrorItem[] =>
  error.issues.map((i) => ({
    campo: i.path.join(".") || "(cuerpo)",
    mensaje:
      i.code === "invalid_type" && i.received === "undefined"
        ? i.message.startsWith("Falta") ? i.message : `Falta ${i.path.join(".")}`
        : i.message,
  }));

/** Opciones de chapa válidas (las de Preferencias + Cincalum n°25). */
export const sheetOptions = (preferences: Preferences) => {
  const all = [...SIN_FACTOR, ...Object.keys(preferences.sheets_options ?? {})];
  return {
    techo: all.filter((k) => !k.toLowerCase().includes("panel") || SIN_FACTOR.includes(k)),
    lateral: all,
  };
};

const findSheet = (value: string | undefined, options: string[]) => {
  if (!value) return SIN_FACTOR[0];
  const v = sinAcentos(value).replace(/\s+/g, " ");
  return (
    options.find((o) => sinAcentos(o).replace(/\s+/g, " ") === v) ??
    // "cincalum acanalada", "acanalada", "trapezoidal"...
    (v.includes("trapezoidal") && !/(panel|color|exterior)/.test(v) && options.includes(SIN_FACTOR[1])
      ? SIN_FACTOR[1]
      : (v === "cincalum" || v === "acanalada" || v === "cincalum acanalada") ? SIN_FACTOR[0] : undefined)
  );
};

/** Valida lo que manda el bot y completa lo que falta con los valores de la calculadora. */
export const normalizeRequest = (body: unknown, preferences: Preferences): NormalizedRequest => {
  if (!body || typeof body !== "object") {
    throw new BotError(400, "datos_invalidos", "El cuerpo tiene que ser un JSON con los datos del galpón.");
  }
  const parsed = botRequestSchema.safeParse(body);
  const errores: ErrorItem[] = parsed.success ? [] : zodErrors(parsed.error);
  const d = (parsed.success ? parsed.data : {}) as Partial<BotRequest>;
  const raw = body as Record<string, unknown>;

  const material = typeof raw.material === "string" ? MATERIALES[sinAcentos(raw.material)] : undefined;
  if (typeof raw.material === "string" && !material)
    errores.push({ campo: "material", mensaje: "El material tiene que ser torsionado, perfil_u o alma_llena" });
  const tipo = typeof raw.tipo === "string" ? TIPOS[sinAcentos(raw.tipo)] : undefined;
  if (typeof raw.tipo === "string" && !tipo)
    errores.push({ campo: "tipo", mensaje: "El tipo tiene que ser galpon o tinglado" });

  const opciones = sheetOptions(preferences);
  const chapaTecho = findSheet(d.chapa_techo, opciones.techo);
  if (d.chapa_techo && !chapaTecho)
    errores.push({ campo: "chapa_techo", mensaje: `No conozco la chapa "${d.chapa_techo}". Opciones: ${opciones.techo.join(" | ")}` });
  const chapaLateral = findSheet(d.chapa_lateral, opciones.lateral);
  if (d.chapa_lateral && !chapaLateral)
    errores.push({ campo: "chapa_lateral", mensaje: `No conozco la chapa "${d.chapa_lateral}". Opciones: ${opciones.lateral.join(" | ")}` });

  if (d.flete_localidad && d.flete_km)
    errores.push({ campo: "flete_km", mensaje: "Mandá flete_localidad o flete_km, no los dos" });

  if (errores.length || !parsed.success || !material || !tipo) {
    throw new BotError(400, "datos_invalidos", "Faltan datos o hay datos mal cargados.", { errores });
  }

  const ancho = d.ancho!;
  const largo = d.largo!;
  const defaults = getStructureDefaultsByWidth(ancho);
  const alto = d.alto ?? defaults.height;
  const isGalpon = tipo === "Galpón";

  let enclousure_height: number[] = [0];
  if (isGalpon) {
    const c = d.cerramiento ?? defaults.enclousure;
    enclousure_height =
      typeof c === "number" ? [c, c, c, c] : [c.izquierdo, c.derecho, c.frente, c.fondo];
    const errs = enclousure_height
      .map((h, i) => ({ h, lado: ["izquierdo", "derecho", "frente", "fondo"][i] }))
      .filter(({ h }) => h > alto + 0.01);
    if (errs.length) {
      throw new BotError(400, "datos_invalidos", "Faltan datos o hay datos mal cargados.", {
        errores: errs.map(({ lado }) => ({
          campo: "cerramiento",
          mensaje: `El cerramiento ${lado} no puede ser más alto que el galpón (${alto} m)`,
        })),
      });
    }
  }

  const portones = isGalpon
    ? (d.portones ?? [{ ancho: defaults.gate.width, alto: defaults.gate.height }]).map((p) => ({
        width: p.ancho,
        height: p.alto,
      }))
    : [];
  const portonAlto = portones.find((p) => p.height > alto + 0.01);
  if (portonAlto) {
    throw new BotError(400, "datos_invalidos", "Faltan datos o hay datos mal cargados.", {
      errores: [{ campo: "portones", mensaje: `Un portón de ${portonAlto.height} m de alto no entra en un galpón de ${alto} m` }],
    });
  }

  return {
    customer: d.cliente!,
    structure_type: tipo,
    material,
    width: ancho,
    length: largo,
    height: alto,
    enclousure_height,
    roof_sheets_option: chapaTecho!,
    sides_sheets_option: isGalpon ? chapaLateral! : SIN_FACTOR[0],
    color_roof_sheet: d.chapa_color_techo ?? d.chapa_color ?? false,
    color_side_sheet: isGalpon ? (d.chapa_color_lateral ?? d.chapa_color ?? false) : false,
    has_roof_membrane: d.membrana_techo ?? d.membrana ?? false,
    has_sides_membrane: isGalpon ? (d.membrana_lateral ?? d.membrana ?? false) : false,
    gates_measurements: portones,
    gutter_metters: d.canaletas ?? 0,
    includes_taxes: d.iva ?? true,
    freight_km: d.flete_km ?? 0,
    roof_slopes: d.aguas === 1 ? 1 : 2,
    budget_markup: d.margen_extra ?? 0,
    include_renders: d.fotos_3d ?? true,
    flete_localidad: d.flete_localidad || null,
  };
};

// ---------------------------------------------------------------------------
// Google Maps: localidad → coordenadas → km por ruta (solo ida)
// ---------------------------------------------------------------------------

export type Place = Address & { address: string };

export const geocodeLocality = async (
  localidad: string,
  deps: BotDeps,
): Promise<Place> => {
  const key = deps.env.GOOGLE_MAPS_SERVER_KEY;
  if (!key) throw new BotError(503, "sin_configurar", "Falta GOOGLE_MAPS_SERVER_KEY en Vercel para calcular el flete.");
  const url =
    "https://maps.googleapis.com/maps/api/geocode/json?" +
    new URLSearchParams({ address: localidad, components: "country:AR", language: "es", region: "ar", key });
  const res = await deps.fetch(url);
  const data = (await res.json().catch(() => null)) as {
    status?: string;
    error_message?: string;
    results?: { formatted_address: string; geometry: { location: { lat: number; lng: number } } }[];
  } | null;
  if (data?.status === "ZERO_RESULTS" || (data?.status === "OK" && !data.results?.length)) {
    throw new BotError(
      422,
      "localidad_no_encontrada",
      `No encontré la localidad "${localidad}". Probá con "Localidad, Provincia" (por ejemplo "Catriló, La Pampa") o mandá flete_km.`,
      { campo: "flete_localidad" },
    );
  }
  if (!res.ok || data?.status !== "OK" || !data.results) {
    console.error("Geocoding", data?.status, data?.error_message);
    throw new BotError(502, "error_mapas", "Google Maps no respondió para calcular el flete. Probá de nuevo o mandá flete_km.");
  }
  const r = data.results[0];
  return { address: r.formatted_address, lat: r.geometry.location.lat, lng: r.geometry.location.lng };
};

/** Km por ruta en auto, redondeados para arriba (igual que la calculadora). */
export const drivingKm = async (from: Address, to: Address, deps: BotDeps): Promise<number> => {
  const key = deps.env.GOOGLE_MAPS_SERVER_KEY!;
  const res = await deps.fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "routes.distanceMeters",
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
      destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
      travelMode: "DRIVE",
      units: "METRIC",
    }),
  });
  const data = (await res.json().catch(() => null)) as {
    routes?: { distanceMeters?: number }[];
    error?: { message?: string };
  } | null;
  const meters = data?.routes?.[0]?.distanceMeters;
  if (!res.ok || typeof meters !== "number") {
    if (res.ok) {
      throw new BotError(422, "sin_ruta", "No encontré un camino por ruta hasta esa localidad. Mandá flete_km.", {
        campo: "flete_localidad",
      });
    }
    console.error("Routes", res.status, data?.error?.message);
    throw new BotError(502, "error_mapas", "Google Maps no respondió para calcular el flete. Probá de nuevo o mandá flete_km.");
  }
  return Math.ceil(meters / 1000);
};

// ---------------------------------------------------------------------------
// Base de datos
// ---------------------------------------------------------------------------

const getSupabase = (deps: BotDeps) => {
  if (deps.supabase) return deps.supabase;
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = deps.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new BotError(503, "sin_configurar", "Falta SUPABASE_SERVICE_ROLE_KEY en Vercel.");
  }
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
};

type BotContext = {
  db: SupabaseClient;
  user: { id: string; company_id: string };
  company: Company;
  preferences: Preferences;
};

export const loadContext = async (deps: BotDeps): Promise<BotContext> => {
  const db = getSupabase(deps);
  const email = deps.env.BOT_USER_EMAIL;
  if (!email) throw new BotError(503, "sin_configurar", "Falta BOT_USER_EMAIL en Vercel.");

  const { data: user, error: userError } = await db
    .from("users")
    .select("id, company_id")
    .eq("email", email)
    .maybeSingle();
  if (userError) throw userError;
  if (!user?.company_id) {
    throw new BotError(503, "sin_configurar", `No existe en la calculadora el usuario ${email} (BOT_USER_EMAIL).`);
  }

  const [{ data: company, error: companyError }, { data: preferences, error: prefError }] =
    await Promise.all([
      db.from("companies").select("*").eq("id", user.company_id).single(),
      db.from("company_settings").select("*").eq("company_id", user.company_id).single(),
    ]);
  if (companyError) throw companyError;
  if (prefError) throw prefError;

  return { db, user, company: company as Company, preferences: preferences as Preferences };
};

/** N° del presupuesto: igual que la calculadora (cuenta los de la empresa desde el 9/11/2026). */
export const budgetNumber = async (
  db: SupabaseClient,
  companyId: string,
  createdAt: string,
): Promise<number | null> => {
  if (new Date(createdAt) < new Date(BUDGET_NUMBER_START)) return null;
  const { data: users, error } = await db.from("users").select("id").eq("company_id", companyId);
  if (error || !users?.length) return null;
  const ids = users.map((u: { id: string }) => u.id);
  const counts = await Promise.all(
    ["budgets_structures", "budgets_silo"].map(async (table) => {
      const { count, error: e } = await db
        .from(table)
        .select("id", { count: "exact", head: true })
        .in("created_by", ids)
        .gte("created_at", new Date(BUDGET_NUMBER_START).toISOString())
        .lte("created_at", createdAt);
      if (e) throw e;
      return count ?? 0;
    }),
  );
  return Math.max(counts[0] + counts[1], 1);
};

// ---------------------------------------------------------------------------
// Crear el presupuesto
// ---------------------------------------------------------------------------

/** Mismo redondeo que el PDF: pesos, para abajo a miles. */
export const totalArs = (totalUsd: number, budgetMarkup: number, dollar: number) =>
  Math.floor((totalUsd * (1 + budgetMarkup / 100) * dollar) / 1000) * 1000;

export const createBotBudget = async (req: Request, deps: BotDeps) => {
  checkApiKey(req, deps.env);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new BotError(400, "datos_invalidos", "El cuerpo tiene que ser un JSON válido.");
  }

  const ctx = await loadContext(deps);
  const { preferences, company } = ctx;
  if (!preferences.dollar_quote) {
    throw new BotError(503, "sin_configurar", "Falta cargar el dólar en Preferencias.");
  }

  const input = normalizeRequest(body, preferences);

  // Flete: por localidad (Google Maps, solo ida desde la dirección de la empresa) o por km
  let destino: Place | null = null;
  if (input.flete_localidad) {
    if (!company.address?.lat || !company.address?.lng) {
      throw new BotError(503, "sin_configurar", "La empresa no tiene cargada su dirección para calcular el flete.");
    }
    destino = await geocodeLocality(input.flete_localidad, deps);
    input.freight_km = await drivingKm(company.address, destino, deps);
  }
  const includes_freight = input.freight_km > 0;

  const quote = buildStructureQuote(input, preferences);
  if (!(quote.total_usd > 0)) {
    throw new BotError(503, "sin_configurar", "El total dio 0: revisá los precios cargados en Preferencias.");
  }

  const isGalpon = input.structure_type === "Galpón";
  const gates = quote.gate_area > 0 ? input.gates_measurements : [];
  const has_gutter = input.gutter_metters > 0;
  const details = formatDetails(
    input.structure_type,
    input.material,
    input.color_roof_sheet,
    input.color_side_sheet,
    isGalpon && gates.length > 0,
    gates,
    has_gutter,
    input.gutter_metters,
    input.width,
    input.sides_sheets_option,
    input.roof_sheets_option,
    input.has_roof_membrane,
    input.has_sides_membrane,
  );

  const row = {
    material: input.material,
    customer: input.customer,
    structure_type: input.structure_type,
    width: input.width,
    length: input.length,
    height: input.height,
    includes_freight,
    includes_gate: isGalpon && gates.length > 0,
    includes_taxes: input.includes_taxes,
    created_by: ctx.user.id,
    details,
    freight_price: quote.freight_price_usd,
    total: quote.total_usd,
    gutter_metters: input.gutter_metters,
    enclousure_height: isGalpon ? input.enclousure_height : [0],
    gates_measurements: gates,
    number_of_gates: gates.length,
    color_side_sheet: input.color_side_sheet,
    color_roof_sheet: input.color_roof_sheet,
    has_gutter,
    address: destino,
    distance: includes_freight ? input.freight_km : null,
    description: getStructureDefaultDescription(
      input.structure_type,
      input.width,
      input.length,
      input.height,
      isGalpon ? input.enclousure_height : [0],
    ),
    paymentMethods: paymentMethods.Structure,
    caption: getDefaultCaption(includes_freight, input.includes_taxes, preferences.iva_percentage, "structure"),
    budget_markup: input.budget_markup,
    has_roof_membrane: input.has_roof_membrane,
    has_sides_membrane: input.has_sides_membrane,
    sides_sheets_option: input.sides_sheets_option,
    roof_sheets_option: input.roof_sheets_option,
    estimatedDelivery: /remeco/i.test(company.company_name ?? "")
      ? "50 a 60 días"
      : `${preferences.estimated_delivery_structures} días`,
  };

  const { data: saved, error } = await ctx.db
    .from("budgets_structures")
    .insert(row)
    .select()
    .single();
  if (error) throw error;
  const budget = saved as StructureBudget;

  const numeroPresupuesto = await budgetNumber(ctx.db, ctx.user.company_id, budget.created_at).catch(() => null);

  const dollar = preferences.dollar_quote;
  const markup = 1 + input.budget_markup / 100;
  const total_ars = totalArs(quote.total_usd, input.budget_markup, dollar);
  const origin = new URL(req.url).origin;
  const pdf_url = buildPdfUrl(
    origin,
    { id: budget.id, dolar: dollar, aguas: input.roof_slopes, fotos: input.include_renders },
    deps.env,
  );

  const detalle = quote.items.map((i) => ({
    clave: i.clave,
    concepto: i.concepto,
    calculo: i.calculo,
    importe_ars: Math.round(i.usd_base * quote.factor * markup * dollar),
  }));
  const sumaDetalle = detalle.reduce((s, i) => s + i.importe_ars, 0);

  return json(201, {
    ok: true,
    id: budget.id,
    numero: numeroPresupuesto,
    numero_texto: numeroPresupuesto ? String(numeroPresupuesto).padStart(4, "0") : null,
    fecha: budget.created_at,
    cliente: input.customer,
    descripcion: row.description,
    total_ars,
    total_texto: "$ " + new Intl.NumberFormat("es-AR").format(total_ars),
    total_usd: Math.round(quote.total_usd * markup * 100) / 100,
    dolar: dollar,
    iva: { incluido: input.includes_taxes, porcentaje: preferences.iva_percentage },
    detalle,
    // Lo que se pierde al redondear el total a miles (para que el detalle sume igual)
    redondeo_ars: total_ars - sumaDetalle,
    flete: includes_freight
      ? {
          km: input.freight_km,
          tramo: "solo ida",
          desde: company.address?.address ?? null,
          hasta: destino?.address ?? null,
          precio_km_usd: preferences.km_price,
          importe_ars: detalle.find((i) => i.clave === "flete")?.importe_ars ?? 0,
        }
      : null,
    datos_usados: {
      tipo: input.structure_type,
      material: input.material,
      ancho: input.width,
      largo: input.length,
      alto: input.height,
      aguas: input.roof_slopes,
      chapa_techo: input.roof_sheets_option + (input.color_roof_sheet ? " color" : ""),
      chapa_lateral: isGalpon ? input.sides_sheets_option + (input.color_side_sheet ? " color" : "") : null,
      membrana_techo: input.has_roof_membrane,
      membrana_lateral: input.has_sides_membrane,
      cerramiento: isGalpon
        ? {
            izquierdo: input.enclousure_height[0],
            derecho: input.enclousure_height[1],
            frente: input.enclousure_height[2],
            fondo: input.enclousure_height[3],
          }
        : null,
      portones: gates.map((g) => ({ ancho: g.width, alto: g.height })),
      canaletas: input.gutter_metters,
      margen_extra: input.budget_markup,
    },
    plazo_entrega: row.estimatedDelivery,
    pdf_url,
  });
};

// ---------------------------------------------------------------------------
// Datos para la página del PDF (link firmado, sin iniciar sesión)
// ---------------------------------------------------------------------------

export const getPdfData = async (req: Request, deps: BotDeps) => {
  const url = new URL(req.url);
  const id = url.searchParams.get("id") ?? "";
  const dolar = Number(url.searchParams.get("d"));
  const aguas = url.searchParams.get("a") === "1" ? 1 : 2;
  const fotos = url.searchParams.get("f") !== "0";
  const token = url.searchParams.get("t") ?? "";

  if (!id || !Number.isFinite(dolar) || dolar <= 0 || !verifyPdfLink({ id, dolar, aguas, fotos }, token, deps.env)) {
    throw new BotError(403, "link_invalido", "El link del presupuesto no es válido.");
  }

  const db = getSupabase(deps);
  const { data: budget, error } = await db.from("budgets_structures").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!budget) throw new BotError(404, "no_encontrado", "Ese presupuesto ya no existe.");

  const createdBy = (budget as StructureBudget).created_by;
  const { data: user } = await db
    .from("users")
    .select("company_id")
    .eq("id", typeof createdBy === "object" ? createdBy.id : createdBy)
    .maybeSingle();
  const [{ data: company }, { data: prefs }] = await Promise.all([
    db.from("companies").select("id, company_name, address, email, hasPdfAddress, pdfAddress").eq("id", user?.company_id ?? "").maybeSingle(),
    db.from("company_settings").select("iva_percentage").eq("company_id", user?.company_id ?? "").maybeSingle(),
  ]);
  const numeroPresupuesto = user?.company_id
    ? await budgetNumber(db, user.company_id, (budget as StructureBudget).created_at).catch(() => null)
    : null;

  return json(200, {
    ok: true,
    budget,
    company,
    numero: numeroPresupuesto,
    dolar,
    iva_porcentaje: (prefs as { iva_percentage?: number } | null)?.iva_percentage ?? 10.5,
    aguas,
    fotos,
  });
};
