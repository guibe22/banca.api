# Banca RD API (`banca.api`)

Backend multi-tenant en **Node.js 22 + Express 4 + TypeScript ESM + Prisma 7 (`@prisma/adapter-pg`) + PostgreSQL + Socket.IO** para operación de bancas de lotería en República Dominicana (offline-first, Device Binding estricto por plan SaaS, motor de evaluación instantánea y worker de resultados en tiempo real RD/US con DST).

## Requisitos

- Node.js `>= 22.0.0`
- PostgreSQL `>= 15`
- npm `>= 10`

## Configuración inicial

1. Instala dependencias:

```bash
npm install
```

2. Crea tu archivo `.env` a partir de `.env.example` y ajusta credenciales/secretos (`DATABASE_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `TICKET_QR_SECRET`, etc.):

```bash
cp .env.example .env
```

3. Genera el cliente de Prisma, aplica migraciones y ejecuta el seed idempotente (roles, planes SaaS, `SystemConfig` y catálogo completo de loterías RD + US):

```bash
npm run db:generate
npm run db:migrate
npm run db:seed
```

> Nota: Para los índices únicos parciales y constraints financieros positivos adicionales, aplica también `prisma/migrations/0001_init_constraints.sql`.

## Comandos principales

```bash
npm run dev        # Servidor en desarrollo con recarga automática (tsx watch)
npm run typecheck  # Verificación estricta de TypeScript (tsc --noEmit)
npm run build      # Genera Prisma Client y compila a dist/
npm start          # Ejecuta build compilado (node dist/server.js)
npm test           # Ejecuta la suite de pruebas Vitest (sin requerir PostgreSQL)
```

Variables opcionales del worker:
- `RESULTS_WORKER_ENABLED=false` desactiva el scheduler cron de resultados (útil en réplicas secundarias o entornos locales).

## Estructura del proyecto

```text
prisma/
  schema.prisma                   # Modelo multi-tenant (21 enums, 25 modelos)
  migrations/                     # Constraints SQL adicionales
  seed.ts                         # Seed idempotente (roles, planes, catálogo RD/US)
src/
  app.ts                          # Express app, seguridad, middlewares y routers /api/v1
  server.ts                       # HTTP server, Socket.IO (/ws), scheduler y shutdown
  config/                         # zona-horaria (AST UTC-4), env, database, logger, socket
  middlewares/                    # auth, device-binding, subscription, permission, validate, rate-limit, error
  shared/                         # AppError + códigos de dominio, api.response, permisos
  routes/                         # core.routes.ts y lottery-tickets.routes.ts
  modules/
    auth/                         # Registro, login con Device Binding, refresh, logout, invitaciones
    devices/                      # Vinculación estricta por plan, revocación y bloqueo
    plans/ subscriptions/ admin/  # Planes SaaS, RevenueCat webhooks y overrides SUPER_ADMIN
    bancas/                       # Bancas, tablas de pagos (PayoutConfig) y topes (BetLimitConfig)
    capital/                      # Libro mayor append-only (CapitalMovement) y cierres diarios
    customers/                    # Clientes, fiado, importación contactos RD y abonos
    lotteries/                    # Catálogo, sorteos del día (DST-safe), resultados y override manual
    tickets/                      # Emisión, sync offline, evaluador puro, QR HMAC, reclamo atómico y anulación
    sync/                         # Pull incremental multi-tenant (/api/v1/sync/pull)
  workers/                        # time-utils (DST), circuit-breaker, providers RD/US, push, results-worker
tests/                            # Suite Vitest (ticket-evaluator, results-worker, claim-ticket, device-binding)
```

## Endpoints clave (`/api/v1`)

| Dominio | Endpoints |
|---|---|
| **Salud** | `GET /health` |
| **Auth & Dispositivos** | `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/invitations/accept`, `GET /devices`, `PATCH /devices/push-token`, `POST /devices/:id/revoke`, `POST /devices/:id/block` |
| **Planes & Suscripciones** | `GET /plans`, `GET /subscriptions/current`, `POST /subscriptions/webhooks/revenuecat`, `CRUD /admin/plans`, `PATCH /admin/organizations/:orgId/subscription`, `GET/PATCH /admin/system-config` |
| **Bancas, Pagos y Topes** | `CRUD /bancas`, `GET/PUT /bancas/:bancaId/payout-configs`, `GET /bancas/:bancaId/payout-configs/effective`, `CRUD /bancas/:bancaId/bet-limits`, `GET /bancas/:bancaId/exposure` |
| **Capital & Cuadre** | `GET/POST /bancas/:bancaId/capital/movements`, `GET /bancas/:bancaId/cash-closes/preview`, `POST /bancas/:bancaId/cash-closes`, `POST /bancas/:bancaId/cash-closes/:id/reopen` |
| **Clientes & Fiado** | `CRUD /customers`, `POST /customers/import-contacts`, `POST /customers/:id/payments`, `GET /customers/:id/statement`, `PATCH /customers/:id/payments/:paymentId/receipt-shared` |
| **Loterías & Resultados** | `GET /lotteries/companies`, `GET /lotteries/draws/today`, `GET /results`, `POST /admin/results/manual`, `PATCH /admin/results/:id/correct` |
| **Tickets & Sync** | `POST /tickets`, `POST /tickets/sync`, `GET /tickets`, `GET /tickets/:id`, `POST /tickets/validate`, `POST /tickets/:id/claim`, `POST /tickets/:id/void`, `GET /sync/pull` |
| **WebSockets** | Socket.IO en `/ws` (salas `lotteries:feed`, `org:*`, `banca:*`, `user:*`, `device:*`) |
