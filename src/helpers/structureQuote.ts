import {
  calculateColumnsCost,
  calculateEnclousureArea,
  calculateFreightPrice,
  calculateGatePrice,
  calculalteGutterPrice,
  calculatePricePerMeter,
  getSheetsFactor,
  getStructureBudgetTotal,
} from "./formulas.js";
import type { GatesMeasurements, Preferences } from "@/types";

/**
 * Cuenta de un galpón/tinglado separada por rubros, con las mismas fórmulas
 * que usa el formulario de la calculadora (getStructureBudgetTotal).
 *
 * La usa la conexión del bot (api/presupuestos.ts) para devolver el detalle.
 * Sin dependencias del navegador: corre también en el servidor.
 */

export type StructureQuoteInput = {
  structure_type: "Galpón" | "Tinglado";
  material: string;
  width: number;
  length: number;
  height: number;
  /** Metros de chapa: [izquierdo, derecho, frente, fondo] (o uno solo, igual en los 4 lados) */
  enclousure_height: number[];
  roof_sheets_option: string;
  sides_sheets_option: string;
  color_roof_sheet: boolean;
  color_side_sheet: boolean;
  has_roof_membrane: boolean;
  has_sides_membrane: boolean;
  gates_measurements: GatesMeasurements[];
  gutter_metters: number;
  includes_taxes: boolean;
  /** Km de flete (solo ida). 0 = sin flete */
  freight_km: number;
};

export type QuoteItem = {
  /** Clave fija, para que el bot la pueda leer */
  clave: string;
  concepto: string;
  /** Cómo se calculó, en palabras */
  calculo: string;
  /** Dólares antes de IVA y margen (como en Preferencias) */
  usd_base: number;
};

export type StructureQuote = {
  items: QuoteItem[];
  /** Suma de los rubros, antes del ajuste de IVA y el margen general */
  subtotal_usd: number;
  /** Total en dólares (lo que se guarda en la base), igual que el formulario */
  total_usd: number;
  /** total_usd / subtotal_usd: lo que se multiplica a cada rubro */
  factor: number;
  floor_area: number;
  enclosure_area: number;
  gate_area: number;
  freight_price_usd: number;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) =>
  new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 }).format(n);

export const buildStructureQuote = (
  input: StructureQuoteInput,
  preferences: Preferences,
): StructureQuote => {
  const isGalpon = input.structure_type === "Galpón";
  const enclousure_height = isGalpon ? input.enclousure_height : [0];
  const gates = isGalpon ? input.gates_measurements : [];
  const has_gutter = input.gutter_metters > 0;
  const color_side_sheet = isGalpon ? input.color_side_sheet : false;
  const has_sides_membrane = isGalpon ? input.has_sides_membrane : false;

  const roofSheetFactor = getSheetsFactor(input.roof_sheets_option, preferences) ?? 0;
  const sideSheetFactor = isGalpon
    ? (getSheetsFactor(input.sides_sheets_option, preferences) ?? 0)
    : 0;

  const floorArea = input.width * input.length;
  const enclosureArea = isGalpon
    ? calculateEnclousureArea(input.width, input.length, enclousure_height)
    : 0;
  const gateArea = gates.reduce((s, g) => s + g.width * g.height, 0);
  const freight_price = calculateFreightPrice(input.freight_km, preferences.km_price);

  const pricePerMeter = calculatePricePerMeter(input.material, input.width, preferences);
  const columns = calculateColumnsCost(
    input.material,
    input.width,
    input.length,
    input.height,
    preferences,
  );
  const columnsCount = (Math.floor(input.length / 5) + 1) * 2;

  const items: QuoteItem[] = [];
  let subtotal = 0;
  const add = (clave: string, concepto: string, calculo: string, usd: number) => {
    if (usd === 0) return;
    subtotal += usd;
    items.push({ clave, concepto, calculo, usd_base: r2(usd) });
  };

  add(
    "estructura",
    "Estructura y techo",
    `${fmt(floorArea)} m² × U$D ${fmt(pricePerMeter)}/m² (${input.material}, alto base 5 m)`,
    floorArea * pricePerMeter,
  );
  add(
    "columnas_altura",
    input.height > 5 ? "Columnas más altas" : "Columnas más bajas",
    `${columnsCount} columnas × ${fmt(Math.abs(input.height - 5))} m ${input.height > 5 ? "de más" : "de menos"}`,
    columns,
  );
  add(
    "chapa_techo",
    `Chapa de techo ${input.roof_sheets_option}`,
    `${fmt(floorArea)} m² × U$D ${fmt(roofSheetFactor)}/m²`,
    roofSheetFactor > 0 ? floorArea * roofSheetFactor : 0,
  );
  add(
    "color_techo",
    "Chapa de techo color",
    `${fmt(floorArea)} m² × U$D ${fmt(preferences.colored_sheet_difference)}/m²`,
    input.color_roof_sheet ? floorArea * preferences.colored_sheet_difference : 0,
  );
  add(
    "membrana_techo",
    "Membrana en el techo",
    `${fmt(floorArea)} m² × U$D ${fmt(preferences.membrane_cost)}/m²`,
    input.has_roof_membrane ? floorArea * preferences.membrane_cost : 0,
  );
  if (isGalpon) {
    add(
      "cerramiento",
      "Cerramiento lateral",
      `${fmt(enclosureArea)} m² × U$D ${fmt(preferences.enclousure_cost + sideSheetFactor)}/m² (portones sin descontar)`,
      enclosureArea * (preferences.enclousure_cost + sideSheetFactor),
    );
    add(
      "membrana_lateral",
      "Membrana en los laterales",
      `${fmt(enclosureArea)} m² × U$D ${fmt(preferences.membrane_cost)}/m²`,
      has_sides_membrane ? enclosureArea * preferences.membrane_cost : 0,
    );
    add(
      "color_lateral",
      "Chapa lateral color",
      `${fmt(enclosureArea)} m² × U$D ${fmt(preferences.colored_sheet_difference)}/m²`,
      color_side_sheet ? enclosureArea * preferences.colored_sheet_difference : 0,
    );
    add(
      "portones",
      "Portones (lo que pasa de 22,5 m²)",
      `${fmt(gateArea)} m² de portón − 22,5 m² incluidos = ${fmt(Math.max(0, gateArea - 22.5))} m² × U$D ${fmt(preferences.gate_price)}/m²`,
      calculateGatePrice(gates, preferences.gate_price),
    );
  }
  add(
    "canaletas",
    "Canaletas",
    `${fmt(input.gutter_metters)} m × U$D ${fmt(preferences.gutter_price)}/m`,
    has_gutter ? calculalteGutterPrice(input.gutter_metters, preferences.gutter_price) : 0,
  );
  add(
    "flete",
    "Flete",
    `${fmt(input.freight_km)} km (solo ida) × U$D ${fmt(preferences.km_price)}/km`,
    freight_price,
  );

  // Total con la misma función que el formulario, para que dé exactamente igual
  const total_usd = getStructureBudgetTotal({
    preferences,
    width: input.width,
    length: input.length,
    height: input.height,
    enclousure_height,
    structure_type: input.structure_type,
    material: input.material,
    color_roof_sheet: input.color_roof_sheet,
    color_side_sheet,
    gutter_metters: has_gutter ? input.gutter_metters : 0,
    gates_measurements: gates,
    includes_gate: isGalpon && gates.length > 0,
    includes_taxes: input.includes_taxes,
    freight_price,
    has_gutter,
    has_roof_membrane: input.has_roof_membrane,
    has_sides_membrane,
    sideSheetFactor,
    roofSheetFactor,
  });

  return {
    items,
    subtotal_usd: r2(subtotal),
    total_usd,
    factor: subtotal ? total_usd / subtotal : 1,
    floor_area: floorArea,
    enclosure_area: enclosureArea,
    gate_area: gateArea,
    freight_price_usd: freight_price,
  };
};
