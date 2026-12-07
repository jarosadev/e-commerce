# Guía de Despliegue a Producción — Vendexa SaaS E-Commerce Multi-Tienda

## 1. Arquitectura de Producción Recomendada
- **Proxy Inverso & SSL Automático**: **Caddy** ([Caddyfile](../infra/caddy/Caddyfile)) o **Cloudflare for SaaS (Custom Hostnames)** para emitir certificados HTTPS automáticos tanto para `*.tuapp.com` como para dominios propios (`www.cliente.com`).
- **Backend API + Workers BullMQ**: Contenedor [backend/Dockerfile](../backend/Dockerfile) ejecutando migraciones `prisma migrate deploy` automáticamente al iniciar.
- **Frontend Next.js App Router**: Contenedor [frontend/Dockerfile](../frontend/Dockerfile) o Vercel con wildcard domains habilitados.
- **Base de Datos & Caché**: PostgreSQL 17 gestionado + Redis 7 (`appendonly yes` para colas BullMQ).
- **Almacenamiento S3/R2**: Cloudflare R2 con 2 buckets:
  - `catalog-public` (público vía CDN para fotos de productos y logos)
  - `receipts-private` (estrictamente privado para comprobantes bancarios y lotes CSV/Excel; lectura únicamente vía Presigned URL de 5 min)

---

## 2. Variables de Entorno Obligatorias (Backend)

| Variable | Descripción |
| :--- | :--- |
| `NODE_ENV` | `production` (activa HSTS, `trust proxy`, deshabilita Swagger público y oculta `x-powered-by`) |
| `TRUST_PROXY` | `true` (cuando corre detrás de Caddy / Cloudflare / Nginx) |
| `PLATFORM_BASE_DOMAIN` | Dominio raíz SaaS, ej. `vendexa.app` |
| `PLATFORM_CNAME_TARGET` | Destino CNAME para dominios propios, ej. `shops.vendexa.app` |
| `FRONTEND_URL` / `BACKEND_URL` | URLs HTTPS públicas de plataforma y API |
| `DATABASE_URL` | Cadena PostgreSQL con SSL (`?sslmode=require`) |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` | Redis persistente para caché multi-tenant y colas BullMQ |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` / `OAUTH_STATE_SECRET` | Secretos aleatorios de al menos 32 bytes (`openssl rand -hex 32`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_CALLBACK_URL` | Credenciales del Broker OAuth central |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | Credenciales SMTP de Resend / Postmark |
| `S3_ENDPOINT` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` / `S3_PUBLIC_BASE_URL` | Credenciales Cloudflare R2 / AWS S3 |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | Facturación recurrente Stripe Billing (opcional si usas MercadoPago o pago manual) |
| `MERCADOPAGO_ACCESS_TOKEN` / `MERCADOPAGO_WEBHOOK_SECRET` | Facturación LATAM MercadoPago (opcional) |
| `CLOUDFLARE_ZONE_ID` / `CLOUDFLARE_API_TOKEN` | Opcional: activa sincronización automática con Cloudflare for SaaS |
| `CADDY_TLS_ASK_SECRET` | Secreto compartido para proteger `GET /api/v1/domains/tls/ask` |

---

## 3. Backups Diarios Automáticos (PostgreSQL → S3/R2)
Ejecuta [infra/scripts/backup-postgres-s3.sh](../infra/scripts/backup-postgres-s3.sh) vía cron diario (ej. 03:00 UTC):

```cron
0 3 * * * DATABASE_URL="$DATABASE_URL" S3_BACKUP_BUCKET="s3://vendexa-backups" S3_ENDPOINT="$S3_ENDPOINT" /opt/vendexa/infra/scripts/backup-postgres-s3.sh >> /var/log/vendexa-backup.log 2>&1
```

---

## 4. Checklist Pre-Lanzamiento (OWASP & Confiabilidad)
1. Verificar `GET /api/v1/health` respondiendo `200 OK` (PostgreSQL + Redis saludables).
2. Confirmar cabeceras de seguridad activas (`Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `x-request-id`).
3. Confirmar buckets S3 privados sin acceso público anónimo en `receipts-private`.
4. Confirmar pipelines CI de GitHub Actions ([ci-backend.yml](../.github/workflows/ci-backend.yml) y [ci-frontend.yml](../.github/workflows/ci-frontend.yml)) en verde antes de fusionar a `main`.
