/**
 * GET /api/presupuesto-pdf?id=&d=&a=&f=&t= — datos para la página que arma
 * el PDF (link firmado que devuelve /api/presupuestos, sin iniciar sesión).
 */
import { errorResponse, getPdfData, preflight, readEnv } from "../src/server/botBudget.js";

export async function GET(request: Request) {
  try {
    return await getPdfData(request, { env: readEnv(process.env), fetch: globalThis.fetch });
  } catch (error) {
    return errorResponse(error);
  }
}

export function OPTIONS() {
  return preflight();
}
