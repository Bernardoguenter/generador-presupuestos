// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createBotBudget,
  getPdfData,
  normalizeRequest,
  signPdfLink,
  type BotDeps,
} from "../botBudget";
import { buildStructureQuote } from "@/helpers/structureQuote";
import type { Preferences } from "@/types";

const preferences = {
  company_id: "c1",
  dollar_quote: 1500,
  default_markup: 10,
  km_price: 2,
  colored_sheet_difference: 3,
  u_profile_cost: 60,
  twisted_iron_cost: 50,
  enclousure_cost: 20,
  gutter_price: 15,
  gate_price: 40,
  iva_percentage: 10.5,
  twisted_iron_column_cost: 30,
  u_profile_column_cost: 35,
  solid_web_price_list: { 8: 70, 12: 72, 16: 74, 20: 76, 25: 78, 30: 80 },
  solid_web_columns_price_list: { 8: 40, 12: 40, 16: 40, 20: 40, 25: 40, 30: 40 },
  feeder_silos: {},
  airbase_silos: {},
  cone_base_45: 0,
  cone_base_55: 0,
  estimated_delivery_structures: 45,
  estimated_delivery_silos: 30,
  sheets_options: { "Chapa panel 30mm": 25, "Trapezoidal prepintada": 5 },
  membrane_cost: 6,
  fiber_base_cost: 0,
} as unknown as Preferences;

const company = {
  id: "c1",
  company_name: "Metalúrgica Remeco",
  address: { address: "Colonia Menonita, La Pampa", lat: -36.0, lng: -63.6 },
};

/** Supabase falso: guarda lo que se inserta y responde lo mínimo. */
const fakeDb = () => {
  const inserted: Record<string, unknown>[] = [];
  const builder = (table: string) => {
    let filters: Record<string, unknown> = {};
    let head = false;
    let insertRow: Record<string, unknown> | null = null;
    const result = () => {
      if (insertRow) {
        const row = { ...insertRow, id: "b-1", created_at: "2026-12-26T16:00:00.000Z" };
        inserted.push(row);
        return { data: row, error: null };
      }
      if (table === "users" && filters.email) return { data: { id: "u-bot", company_id: "c1" }, error: null };
      if (table === "users" && filters.id) return { data: { company_id: "c1" }, error: null };
      if (table === "users") return { data: [{ id: "u-bot" }, { id: "u-2" }], error: null };
      if (table === "companies") return { data: company, error: null };
      if (table === "company_settings") return { data: preferences, error: null };
      if (table === "budgets_structures" && head) return { count: 600, error: null };
      if (table === "budgets_silo" && head) return { count: 40, error: null };
      if (table === "budgets_structures") return { data: inserted[0] ?? null, error: null };
      return { data: null, error: null };
    };
    const q: Record<string, unknown> = {
      select: (_c?: string, o?: { head?: boolean }) => {
        head = !!o?.head;
        return q;
      },
      insert: (row: Record<string, unknown>) => {
        insertRow = row;
        return q;
      },
      eq: (k: string, v: unknown) => {
        filters = { ...filters, [k]: v };
        return q;
      },
      in: () => q,
      gte: () => q,
      lte: () => q,
      single: () => Promise.resolve(result()),
      maybeSingle: () => Promise.resolve(result()),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve(result()).then(res, rej),
    };
    return q;
  };
  return { db: { from: builder } as unknown as SupabaseClient, inserted };
};

const googleFetch = (found = true) =>
  (async (url: string | URL) => {
    const u = String(url);
    if (u.includes("geocode")) {
      return new Response(
        JSON.stringify(
          found
            ? {
                status: "OK",
                results: [
                  { formatted_address: "Catriló, La Pampa, Argentina", geometry: { location: { lat: -36.4, lng: -63.4 } } },
                ],
              }
            : { status: "ZERO_RESULTS", results: [] },
        ),
      );
    }
    if (u.includes("routes.googleapis.com")) {
      return new Response(JSON.stringify({ routes: [{ distanceMeters: 61200 }] }));
    }
    throw new Error("url inesperada " + u);
  }) as typeof fetch;

const env = {
  BOT_API_KEY: "clave-secreta",
  BOT_USER_EMAIL: "bot@remeco.com",
  GOOGLE_MAPS_SERVER_KEY: "g",
  SUPABASE_URL: "https://x.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "s",
};

const post = (body: unknown, key = "clave-secreta") =>
  new Request("https://calculadoragalpones.com/api/presupuestos", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const base = { cliente: "Juan Pérez", material: "torsionado", tipo: "galpon", ancho: 15, largo: 25 };

describe("buildStructureQuote", () => {
  it("da el mismo total que el formulario y el detalle suma lo mismo", () => {
    const input = normalizeRequest(
      { ...base, alto: 6, membrana: true, chapa_color: true, canaletas: 50, portones: [{ ancho: 5, alto: 5 }], iva: false },
      preferences,
    );
    input.freight_km = 120;
    const q = buildStructureQuote(input, preferences);
    const sum = q.items.reduce((s, i) => s + i.usd_base * q.factor, 0);
    expect(sum).toBeCloseTo(q.total_usd, 1);
    // 15x25 = 375 m² × 50; columnas (25/5+1)*2 = 12 × 1 m × 30; ...
    expect(q.items.find((i) => i.clave === "estructura")?.usd_base).toBe(18750);
    expect(q.items.find((i) => i.clave === "columnas_altura")?.usd_base).toBe(360);
    // portón 25 m² − 22,5 = 2,5 × 40
    expect(q.items.find((i) => i.clave === "portones")?.usd_base).toBe(100);
    expect(q.items.find((i) => i.clave === "flete")?.usd_base).toBe(240);
    // sin IVA: × 0,895; margen 10 %: × 1,1
    expect(q.factor).toBeCloseTo(0.895 * 1.1, 6);
  });

  it("tinglado: sin cerramiento ni portones", () => {
    const input = normalizeRequest({ ...base, tipo: "tinglado", portones: [{ ancho: 6, alto: 5 }] }, preferences);
    const q = buildStructureQuote(input, preferences);
    expect(q.items.map((i) => i.clave)).toEqual(["estructura"]);
  });
});

describe("normalizeRequest", () => {
  it("completa con los valores de la calculadora según el ancho", () => {
    const n = normalizeRequest({ ...base, ancho: 10, largo: 20 }, preferences);
    expect(n.height).toBe(4.5);
    expect(n.enclousure_height).toEqual([4, 4, 4, 4]);
    expect(n.gates_measurements).toEqual([{ width: 4.5, height: 4.5 }]);
    expect(n.roof_sheets_option).toBe("Cincalum n°25 acanalada");
    expect(n.includes_taxes).toBe(true);
    expect(n.roof_slopes).toBe(2);
  });

  it("avisa qué falta", () => {
    try {
      normalizeRequest({ material: "madera", ancho: "x" }, preferences);
      throw new Error("no falló");
    } catch (e) {
      const err = e as { status: number; errores: { campo: string }[] };
      expect(err.status).toBe(400);
      const campos = err.errores.map((x) => x.campo);
      expect(campos).toEqual(expect.arrayContaining(["cliente", "tipo", "ancho", "largo", "material"]));
    }
  });

  it("rechaza una chapa que no está en Preferencias y lista las opciones", () => {
    expect(() => normalizeRequest({ ...base, chapa_lateral: "chapa de oro" }, preferences)).toThrow();
    const n = normalizeRequest({ ...base, chapa_lateral: "chapa panel 30MM" }, preferences);
    expect(n.sides_sheets_option).toBe("Chapa panel 30mm");
  });
});

describe("POST /api/presupuestos", () => {
  it("rechaza sin la clave", async () => {
    const { db } = fakeDb();
    const deps: BotDeps = { env, fetch: googleFetch(), supabase: db };
    await expect(createBotBudget(post(base, "otra"), deps)).rejects.toMatchObject({ status: 401 });
  });

  it("crea el presupuesto con flete por localidad, N° y link al PDF", async () => {
    const { db, inserted } = fakeDb();
    const deps: BotDeps = { env, fetch: googleFetch(), supabase: db };
    const res = await createBotBudget(post({ ...base, flete_localidad: "Catriló" }), deps);
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.numero).toBe(640);
    expect(body.numero_texto).toBe("0640");
    expect(body.flete).toMatchObject({ km: 62, tramo: "solo ida", hasta: "Catriló, La Pampa, Argentina" });
    expect(body.pdf_url).toMatch(/^https:\/\/calculadoragalpones\.com\/presupuesto\/b-1\/pdf\?d=1500&a=2&f=1&t=/);
    expect(body.total_ars % 1000).toBe(0);
    const sum = body.detalle.reduce((s: number, i: { importe_ars: number }) => s + i.importe_ars, 0);
    expect(sum + body.redondeo_ars).toBe(body.total_ars);
    expect(inserted[0]).toMatchObject({ created_by: "u-bot", distance: 62, includes_freight: true, customer: "Juan Pérez" });
    // Lo guardado da el mismo importe en la calculadora: total (U$D) × dólar, a miles
    expect(Math.floor(((inserted[0].total as number) * 1500) / 1000) * 1000).toBe(body.total_ars);
  });

  it("avisa si no encuentra la localidad", async () => {
    const { db } = fakeDb();
    const deps: BotDeps = { env, fetch: googleFetch(false), supabase: db };
    await expect(createBotBudget(post({ ...base, flete_localidad: "Xyzzy" }), deps)).rejects.toMatchObject({
      status: 422,
      codigo: "localidad_no_encontrada",
    });
  });
});

describe("GET /api/presupuesto-pdf", () => {
  it("solo con el link firmado", async () => {
    const { db } = fakeDb();
    const deps: BotDeps = { env, fetch: googleFetch(), supabase: db };
    await createBotBudget(post(base), deps);
    const t = signPdfLink({ id: "b-1", dolar: 1500, aguas: 2, fotos: true }, env);
    const ok = await getPdfData(new Request(`https://x/api/presupuesto-pdf?id=b-1&d=1500&a=2&f=1&t=${t}`), deps);
    expect(ok.status).toBe(200);
    expect((await ok.json()).numero).toBe(640);
    // Cambiar el dólar en el link lo invalida
    await expect(
      getPdfData(new Request(`https://x/api/presupuesto-pdf?id=b-1&d=1000&a=2&f=1&t=${t}`), deps),
    ).rejects.toMatchObject({ status: 403 });
  });
});
