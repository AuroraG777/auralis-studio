# Créditos y roles en Auralis Studio (Beta)

Resumen del funcionamiento actual para gestión por transferencia manual.

## Roles (`public.profiles.role`)

- **`founder`** (`is_admin = true`): exclusivo de `auroragc21@gmail.com` (protegido por constraint `only_owner_can_be_founder` en PostgreSQL). Tiene procesamiento sin descuento de créditos, acceso al panel `Admin` y permiso de importación desde YouTube en backend/worker.
- **`free`** (`is_admin = false`): rol asignado por defecto a toda cuenta nueva al registrarse, con **`credits_songs = 0`**.
- **`pro`** (`is_admin = false`): se activa o revierte manualmente desde el panel `Admin`. En esta etapa beta es una etiqueta de nivel para clientes frecuentes o de estudio: **comparte las mismas herramientas que `free` y sigue consumiendo `credits_songs`** (no otorga créditos ilimitados ni acceso `Admin`).

## Reglas de créditos (`public.profiles.credits_songs`)

- **1 canción procesada = 1 crédito**, sin vencimiento y sin renovación automática.
- El descuento se ejecuta de forma atómica al crear el job mediante la RPC `create_audio_job_with_credit` en Supabase (solo invocable por `service_role` desde FastAPI).
- Si el worker en Modal falla durante el procesamiento, `refund_song_credit` devuelve el crédito automáticamente (de forma idempotente) y lo deja registrado en `credit_transactions`.
- Reabrir proyectos completados, usar el Mixer, EQ, pitch/tempo en vivo y descargar en MP3, WAV o FLAC (individual, mezcla o ZIP) **no vuelve a descontar créditos**.

## Packs de referencia (CLP)

| Pack | Créditos | Precio CLP | Valor aprox. por canción | Botón Admin |
|---|---:|---:|---:|---|
| Pack Inicial | 5 | $3.990 | $798 | `+5` (`pack_5`) |
| Pack Estudio | 10 | $6.990 | $699 | `+10` (`pack_10`) |
| Pack Banda | 25 | $14.990 | $600 | `+25` (`pack_25`) |

## Flujo de recarga manual

1. El usuario abre su saldo en el header (`PricingModal`), elige un pack y envía el comprobante con el correo de su cuenta.
2. En **Admin → Usuarios y saldos**, anotas la referencia de la transferencia y presionas `+5`, `+10`, `+25` (o monto libre `±N`).
3. Cada movimiento queda registrado en `public.credit_transactions` y visible en **Admin → Movimientos**.

## Almacenamiento

- Desde **Admin → Jobs y Storage** puedes limpiar los archivos de audio pesados de un proyecto antiguo (`output_files` y archivo original en el bucket `audio-files`) manteniendo la fila en el historial.
