/**
 * POST /api/presupuestos — el bot de WhatsApp crea un presupuesto de
 * galpón/tinglado. Ver docs/API-BOT.md.
 */
import { createBotBudget, errorResponse, json, preflight, readEnv } from "../src/server/botBudget.js";

const deps = () => ({ env: readEnv(process.env), fetch: globalThis.fetch });

export async function POST(request: Request) {
  try {
    return await createBotBudget(request, deps());
  } catch (error) {
    return errorResponse(error);
  }
}

export function GET() {
  return json(405, {
    ok: false,
    codigo: "metodo_invalido",
    error: "Usá POST con los datos del galpón en JSON. Ver docs/API-BOT.md.",
  });
}

export function OPTIONS() {
  return preflight();
}
