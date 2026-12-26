import { useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import {
  canShareRemecoPDF,
  getStructureRenders,
  prepareRemecoPDF,
  type PreparedRemecoPDF,
} from "@/helpers";
import type { Company, StructureBudget } from "@/types";

/**
 * Página pública del PDF de un presupuesto creado por el bot de WhatsApp.
 * El link lo devuelve /api/presupuestos y va firmado, así no hace falta
 * iniciar sesión. Arma en el navegador el mismo PDF de la calculadora
 * (con las fotos 3D) y lo descarga.
 */

type PdfData = {
  ok: boolean;
  error?: string;
  budget: StructureBudget;
  company: Company | null;
  numero: number | null;
  dolar: number;
  iva_porcentaje: number;
  aguas: 1 | 2;
  fotos: boolean;
};

export default function PublicBudgetPDF() {
  const { id = "" } = useParams();
  const [search] = useSearchParams();
  const [status, setStatus] = useState<"cargando" | "listo" | "error">("cargando");
  const [error, setError] = useState("");
  const [pdf, setPdf] = useState<PreparedRemecoPDF | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const q = new URLSearchParams({
          id,
          d: search.get("d") ?? "",
          a: search.get("a") ?? "2",
          f: search.get("f") ?? "1",
          t: search.get("t") ?? "",
        });
        const res = await fetch(`/api/presupuesto-pdf?${q.toString()}`);
        const data = (await res.json()) as PdfData;
        if (!res.ok || !data.ok) throw new Error(data.error || "No se pudo abrir el presupuesto.");

        const renders = data.fotos
          ? await getStructureRenders(data.budget, data.aguas, { soloFotos: true })
          : null;
        const prepared = await prepareRemecoPDF(
          data.budget,
          {
            dollarQuote: data.dolar,
            ivaPercentage: data.iva_porcentaje,
            company: data.company,
            roofSlopes: data.aguas,
            includeRenders: data.fotos,
            budgetNumber: data.numero,
          },
          renders,
        );
        setPdf(prepared);
        setStatus("listo");
        // En la computadora se descarga solo; en el celular se toca el botón
        if (!canShareRemecoPDF(prepared.file)) prepared.doc.save(prepared.fileName);
      } catch (e) {
        setError((e as Error).message || "No se pudo armar el PDF.");
        setStatus("error");
      }
    })();
  }, [id, search]);

  const share = async () => {
    if (!pdf) return;
    if (canShareRemecoPDF(pdf.file)) {
      try {
        await navigator.share({ files: [pdf.file], title: pdf.title, text: pdf.title });
        return;
      } catch (e) {
        if ((e as DOMException)?.name === "AbortError") return;
      }
    }
    pdf.doc.save(pdf.fileName);
  };

  return (
    <div className="min-h-screen bg-gray-900 text-white flex flex-col items-center gap-4 p-6">
      <img
        src="/generador/logo-remeco.png"
        alt="Metalúrgica Remeco"
        className="h-16 bg-white rounded p-2"
      />
      {status === "cargando" && (
        <>
          <span className="loader"></span>
          <p className="text-center">Preparando el PDF del presupuesto con las fotos 3D...</p>
        </>
      )}
      {status === "error" && <p className="text-center text-red-300">{error}</p>}
      {status === "listo" && pdf && (
        <>
          <p className="text-center text-lg">{pdf.title}</p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => pdf.doc.save(pdf.fileName)}
              className="bg-[#FF8303] text-white font-semibold rounded px-4 py-2">
              Descargar PDF
            </button>
            {canShareRemecoPDF(pdf.file) && (
              <button
                type="button"
                onClick={share}
                className="bg-white text-gray-900 font-semibold rounded px-4 py-2">
                Compartir
              </button>
            )}
          </div>
          <p className="text-center text-sm text-gray-300">
            Si no se descargó solo, tocá "Descargar PDF".
          </p>
        </>
      )}
    </div>
  );
}
