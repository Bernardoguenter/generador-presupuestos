# Conexión del bot de WhatsApp con la calculadora

El bot crea un presupuesto de galpón o tinglado sin entrar a la página. Usa
siempre los precios y el dólar cargados en **Preferencias** de la empresa del
usuario del bot, y las mismas fórmulas que el formulario de la calculadora.

## Pedido

```
POST https://calculadoragalpones.com/api/presupuestos
Authorization: Bearer <BOT_API_KEY>
Content-Type: application/json
```

```json
{
  "cliente": "Juan Pérez",
  "material": "torsionado",
  "tipo": "galpon",
  "ancho": 15,
  "largo": 25,
  "alto": 5,
  "aguas": 2,
  "chapa_techo": "Cincalum n°25 acanalada",
  "chapa_lateral": "Cincalum n°25 acanalada",
  "chapa_color_techo": false,
  "chapa_color_lateral": false,
  "membrana_techo": false,
  "membrana_lateral": false,
  "cerramiento": 4.5,
  "portones": [{ "ancho": 4.5, "alto": 5 }],
  "canaletas": 0,
  "flete_localidad": "Catriló, La Pampa",
  "iva": true
}
```

| Campo | Obligatorio | Qué es | Si no se manda |
|---|---|---|---|
| `cliente` | sí | Nombre del cliente | — |
| `material` | sí | `torsionado`, `perfil_u` o `alma_llena` | — |
| `tipo` | sí | `galpon` o `tinglado` | — |
| `ancho`, `largo` | sí | Metros | — |
| `alto` | no | Altura libre en metros | 4,5 m hasta 12 m de ancho; 5 m si es más ancho |
| `aguas` | no | `1` (un agua) o `2` (dos aguas). Solo cambia las fotos 3D, no el precio | 2 |
| `chapa_techo`, `chapa_lateral` | no | Nombre de la chapa como está en Preferencias (no importan mayúsculas ni acentos). Si no existe, el error trae la lista de opciones | Cincalum n°25 acanalada |
| `chapa_color` | no | `true` = chapa color en techo y laterales. También se puede separar con `chapa_color_techo` y `chapa_color_lateral` | no |
| `membrana` | no | `true` = membrana en techo y laterales. También `membrana_techo` y `membrana_lateral` | no |
| `cerramiento` | no | Metros de chapa en los laterales (desde arriba). Un número para los 4 lados, o `{ "izquierdo": 4, "derecho": 4, "frente": 5, "fondo": 5 }` | 4 m hasta 12 m de ancho; 4,5 m si es más ancho |
| `portones` | no | Lista de portones `{ "ancho", "alto" }`. `[]` = sin portones | 1 portón: 4,5 × 4,5 (hasta 12 m de ancho) o 4,5 de ancho × 5 de alto |
| `canaletas` | no | Metros de canaleta. 0 = sin canaletas | 0 |
| `flete_localidad` | no | Localidad de la obra. Conviene "Localidad, Provincia" | sin flete |
| `flete_km` | no | Km del flete (solo ida), en lugar de la localidad | sin flete |
| `iva` | no | `true` = precio con IVA; `false` = resta el % de IVA | `true` |
| `margen_extra` | no | % extra solo para este presupuesto (como en el formulario) | 0 |
| `fotos_3d` | no | Agregar la hoja de fotos 3D al PDF | `true` |

En un tinglado no se usan cerramiento, chapa lateral ni portones.

## Respuesta (201)

Ejemplo con precios inventados, para un galpón 15 × 25 con flete a Catriló:

```json
{
  "ok": true,
  "id": "3f2c…",
  "numero": 640,
  "numero_texto": "0640",
  "fecha": "2026-12-26T16:00:00.000Z",
  "cliente": "Juan Pérez",
  "descripcion": "Galpón de 15mts x 25mts x 5mts de altura libre con 4.5mts de cerramiento de chapa en los laterales.",
  "total_ars": 43022000,
  "total_texto": "$ 43.022.000",
  "total_usd": 28681.4,
  "dolar": 1500,
  "iva": {
    "incluido": true,
    "porcentaje": 10.5
  },
  "detalle": [
    {
      "clave": "estructura",
      "concepto": "Estructura y techo",
      "calculo": "375 m² × U$D 50/m² (Hierro torsionado, alto base 5 m)",
      "importe_ars": 30937500
    },
    {
      "clave": "cerramiento",
      "concepto": "Cerramiento lateral",
      "calculo": "360 m² × U$D 20/m² (portones sin descontar)",
      "importe_ars": 11880000
    },
    {
      "clave": "flete",
      "concepto": "Flete",
      "calculo": "62 km (solo ida) × U$D 2/km",
      "importe_ars": 204600
    }
  ],
  "redondeo_ars": -100,
  "flete": {
    "km": 62,
    "tramo": "solo ida",
    "desde": "Colonia Menonita, La Pampa",
    "hasta": "Catriló, La Pampa, Argentina",
    "precio_km_usd": 2,
    "importe_ars": 204600
  },
  "datos_usados": {
    "tipo": "Galpón",
    "material": "Hierro torsionado",
    "ancho": 15,
    "largo": 25,
    "alto": 5,
    "aguas": 2,
    "chapa_techo": "Cincalum n°25 acanalada",
    "chapa_lateral": "Cincalum n°25 acanalada",
    "membrana_techo": false,
    "membrana_lateral": false,
    "cerramiento": {
      "izquierdo": 4.5,
      "derecho": 4.5,
      "frente": 4.5,
      "fondo": 4.5
    },
    "portones": [
      {
        "ancho": 4.5,
        "alto": 5
      }
    ],
    "canaletas": 0,
    "margen_extra": 0
  },
  "plazo_entrega": "50 a 60 días",
  "pdf_url": "https://calculadoragalpones.com/presupuesto/3f2c…/pdf?d=1500&a=2&f=1&t=0iT3KM43F_dBPGCFtNbrzIIvMLFVLzLR"
}
```

- `total_ars` es el mismo importe que sale en el PDF (en pesos, redondeado a miles para abajo).
- Cada línea de `detalle` ya incluye el margen general y el ajuste de IVA, en proporción. `detalle` + `redondeo_ars` = `total_ars`.
- Claves posibles en `detalle`: `estructura`, `columnas_altura`, `chapa_techo`, `color_techo`, `membrana_techo`, `cerramiento`, `membrana_lateral`, `color_lateral`, `portones`, `canaletas`, `flete`. Solo aparecen las que suman algo.
- `pdf_url` abre una página de la calculadora que arma y baja el mismo PDF de siempre, con las fotos 3D. No pide iniciar sesión. El link lleva el dólar del momento, así el PDF da el mismo importe que dijo el bot aunque después cambie el dólar.
- El presupuesto queda guardado en la calculadora, en el historial del usuario del bot.

## Errores

Siempre vienen con `ok: false`, un `codigo` y un `error` en castellano para mostrar.

| HTTP | `codigo` | Cuándo |
|---|---|---|
| 400 | `datos_invalidos` | Falta un dato o está mal. `errores` trae la lista `{ campo, mensaje }` |
| 401 | `clave_invalida` | Falta la clave privada o no es correcta |
| 422 | `localidad_no_encontrada` | Google no encontró la localidad (`campo: "flete_localidad"`) |
| 422 | `sin_ruta` | No hay camino por ruta hasta la localidad |
| 502 | `error_mapas` | Google Maps no respondió. Se puede reintentar o mandar `flete_km` |
| 503 | `sin_configurar` | Falta una clave en Vercel o algo en Preferencias |
| 500 | `error_interno` | Otro error |

## Cómo hace la cuenta (igual que el formulario)

- **Estructura y techo:** ancho × largo × precio por m² del material (alma llena según el ancho). El precio es para 5 m de alto.
- **Columnas:** si el alto no es 5 m, suma o resta (largo ÷ 5, sin decimales, + 1) × 2 columnas × metros de diferencia × precio de columna.
- **Chapa de techo:** Cincalum n°25 no suma. Las otras suman su valor por m² de planta. Color suma la diferencia por m².
- **Membrana:** precio por m² sobre la planta (techo, sin contar la pendiente) y sobre los m² de cerramiento (laterales).
- **Cerramiento:** perímetro × metros de chapa (o cada lado con su altura) × (costo de cerramiento + valor de la chapa elegida). **Los portones no se descuentan.**
- **Portones:** los primeros 22,5 m² (sumando todos los portones) están incluidos. Se cobra por m² lo que pasa de 22,5.
- **Canaletas:** metros × precio por metro.
- **Flete:** km por ruta (Google Maps) desde la dirección de la empresa hasta la localidad, **solo ida**, redondeado para arriba, × precio por km.
- **Total:** suma de todo. Si es sin IVA, se resta el % de IVA. Después se aplica el margen general de Preferencias y, si hay, el margen extra. Se pasa a pesos con el dólar de Preferencias.

## Configuración en Vercel (una sola vez)

En Vercel → proyecto → Settings → Environment Variables (sin el prefijo `VITE_`, así no llegan al navegador):

| Variable | Qué poner |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API → `service_role` |
| `BOT_API_KEY` | Una clave larga al azar (por ejemplo `openssl rand -hex 32`). La misma se carga en el bot |
| `BOT_USER_EMAIL` | Mail de un usuario de la calculadora de la empresa (conviene crear uno "Bot WhatsApp"). Los presupuestos quedan a su nombre y usan las Preferencias de su empresa |
| `GOOGLE_MAPS_SERVER_KEY` | Clave de Google Cloud con **Geocoding API** y **Routes API** activadas, sin restricción por sitio web (se puede restringir por API) |
| `PDF_LINK_SECRET` | Opcional. Si no está, los links del PDF se firman con `BOT_API_KEY` (si se cambia esa clave, los links viejos dejan de andar) |

## Ojo

- El N° de presupuesto se calcula contando los presupuestos de la empresa desde el 9/11/2026 (igual que en la calculadora). Si se borra un presupuesto, los siguientes cambian de número. Para que sea fijo hace falta una columna nueva en la base.
- El PDF se arma en el navegador de quien abre el link (tarda unos segundos por las fotos 3D). Para que el bot mande el PDF como archivo adjunto haría falta armarlo en un servidor.

## Probarlo

```bash
curl -X POST https://calculadoragalpones.com/api/presupuestos \
  -H "Authorization: Bearer $BOT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"cliente":"Prueba","material":"torsionado","tipo":"galpon","ancho":15,"largo":25,"flete_localidad":"Catriló, La Pampa"}'
```
