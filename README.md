# Repair Tickets Serverless API

API REST **serverless orientada a eventos** para gestionar tickets de diagnóstico y seguimiento de reparaciones de equipos electrónicos (diseñada como microservicio independiente para **Unknown Fix**).

El proyecto aplica prácticas reales de backend en la nube sobre AWS: **DynamoDB Single-Table Design** (cero `Scan`), **bloqueo optimista**, **idempotencia** en API y worker, procesamiento asíncrono con **SQS + Dead Letter Queue (DLQ)**, infraestructura como código con **AWS CDK v2** y pruebas unitarias/de contrato con **Jest**.

## Stack técnico

| Capa                  | Tecnología                                                                                                  |
| :-------------------- | :---------------------------------------------------------------------------------------------------------- |
| Lenguaje / Runtime    | TypeScript 6 (`strict: true`) · Node.js 26 LTS (`nodejs26.x`)                                               |
| Compute / API         | AWS Lambda (handlers nativos, sin Express/NestJS) · Amazon API Gateway (HTTP API)                           |
| Persistencia          | Amazon DynamoDB (`PAY_PER_REQUEST`, Single-Table Design + `GSI1` + TTL)                                     |
| Mensajería asíncrona  | Amazon SQS (Standard) + Dead Letter Queue (`maxReceiveCount: 3`)                                            |
| Validación            | Zod 4                                                                                                       |
| Infraestructura (IaC) | AWS CDK v2 (`NodejsFunction` empaquetado con `esbuild`)                                                     |
| Observabilidad        | Amazon CloudWatch Logs (JSON estructurado + `correlationId`, retención 7 días)                              |
| Calidad y testing     | Jest 30 (`ts-jest`, `aws-sdk-client-mock`, `aws-cdk-lib/assertions`) · ESLint 10 (flat config) · Prettier 3 |

## Arquitectura

```mermaid
flowchart LR
    Client["Cliente (consulta pública)"]
    Admin["Panel técnico (interno)"]
    APIGW["API Gateway\n(HTTP API)"]

    CreateFn["Lambda\ncreate-ticket"]
    PublicFn["Lambda\nget-ticket-by-code"]
    ListFn["Lambda\nlist-tickets-by-status"]
    StatusFn["Lambda\nupdate-ticket-status"]
    EventsFn["Lambda\nget-ticket-events"]

    DDB[("DynamoDB\nTicketsTable + GSI1")]
    SQS[["SQS\nTicketEventsQueue"]]
    DLQ[["SQS\nTicketEventsDLQ\n(maxReceiveCount: 3)"]]
    Worker["Lambda\nnotification-worker"]
    Logs["CloudWatch Logs\n(JSON / 7 días)"]

    Client -->|"GET /tickets/{ticketCode}"| APIGW
    Admin -->|"POST / PATCH / GET"| APIGW

    APIGW --> CreateFn
    APIGW --> PublicFn
    APIGW --> ListFn
    APIGW --> StatusFn
    APIGW --> EventsFn

    CreateFn -->|"TransactWrite + idempotencia"| DDB
    PublicFn -->|"GetItem (proyección pública)"| DDB
    ListFn -->|"Query GSI1 (paginado)"| DDB
    StatusFn -->|"TransactWrite (lock optimista)"| DDB
    EventsFn -->|"Query EVENT#"| DDB

    CreateFn -->|"TicketCreated"| SQS
    StatusFn -->|"TicketStatusChanged"| SQS

    SQS -->|"ReportBatchItemFailures"| Worker
    Worker -->|"PutItem condicional NOTIF#"| DDB
    SQS -.->|"tras 3 fallos"| DLQ

    CreateFn -.-> Logs
    StatusFn -.-> Logs
    Worker -.-> Logs
```

## Contrato de API REST

| Método  | Ruta                                         | Uso     | Éxito                                          | Errores esperados          | Descripción                                                                                                                                                             |
| :------ | :------------------------------------------- | :------ | :--------------------------------------------- | :------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`  | `/tickets`                                   | Interno | `201 Created` (`200 OK` si replay idempotente) | `400`, `409`, `500`        | Valida entrada con Zod, genera código corto `UF-XXXX`, crea ticket + lookup + historial + registro de idempotencia en una transacción y publica `TicketCreated` en SQS. |
| `GET`   | `/tickets/{ticketCode}`                      | Público | `200 OK`                                       | `400`, `404`, `500`        | Consulta pública por código corto (`UF-XXXX`). Devuelve **solo** `ticketCode`, `deviceModel`, `status` y `updatedAt` (nunca datos de contacto).                         |
| `GET`   | `/tickets?status=...&limit=20&nextToken=...` | Interno | `200 OK`                                       | `400`, `500`               | Lista tickets filtrados por estado usando `GSI1` y paginación por cursor (`nextToken` en base64url sobre `LastEvaluatedKey`).                                           |
| `PATCH` | `/tickets/{ticketId}/status`                 | Interno | `200 OK`                                       | `400`, `404`, `409`, `500` | Valida la transición contra la máquina de estados, ejecuta `TransactWrite` con bloqueo optimista y publica `TicketStatusChanged` en SQS.                                |
| `GET`   | `/tickets/{ticketId}/events`                 | Interno | `200 OK`                                       | `400`, `404`, `500`        | Devuelve el historial cronológico completo del ticket en un solo `Query`.                                                                                               |

### Regla de idempotencia en `POST /tickets`

Cada petición envía `idempotencyKey`. El backend calcula `requestHash` (SHA-256 del payload normalizado) y lo guarda junto al ticket creado en `IDEMP#<idempotencyKey>` con TTL de **24 horas**:

- Misma `idempotencyKey` + mismo `requestHash` → responde **`200 OK`** con el ticket ya creado y `idempotentReplay: true` (sin duplicar ni volver a emitir evento).
- Misma `idempotencyKey` + distinto `requestHash` → responde **`409 Conflict`**.

## Diseño de DynamoDB (Single-Table Design)

Tabla única: **`TicketsTable`**

- **Primary Key:** `PK` (Partition Key, `String`) + `SK` (Sort Key, `String`)
- **GSI1:** `GSI1PK` (Partition Key, `String`) + `GSI1SK` (Sort Key, `String`) — proyección `INCLUDE` o `ALL`
- **TTL Attribute:** `ttl` (epoch en segundos)

### Entidades

| Entidad              | `PK`                     | `SK`                        | `GSI1PK`          | `GSI1SK`                 | Atributos clave                                                                                                                    |
| :------------------- | :----------------------- | :-------------------------- | :---------------- | :----------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| Ticket               | `TICKET#<ticketId>`      | `METADATA`                  | `STATUS#<status>` | `<updatedAt>#<ticketId>` | `ticketId`, `ticketCode`, `status`, `deviceModel`, `issueDescription`, `customerName`, `customerContact`, `createdAt`, `updatedAt` |
| Lookup público       | `CODE#<ticketCode>`      | `LOOKUP`                    | —                 | —                        | `ticketId`, `ticketCode`, `deviceModel`, `status`, `updatedAt`                                                                     |
| Historial            | `TICKET#<ticketId>`      | `EVENT#<isoDate>#<eventId>` | —                 | —                        | `eventId`, `fromStatus` (nullable en creación), `toStatus`, `note`, `actor`, `createdAt`                                           |
| Idempotencia API     | `IDEMP#<idempotencyKey>` | `REQUEST`                   | —                 | —                        | `requestHash`, `ticketId`, `ticketCode`, `createdAt`, `ttl` (+24 h)                                                                |
| Notificación enviada | `TICKET#<ticketId>`      | `NOTIF#<eventId>`           | —                 | —                        | `eventId`, `eventType`, `processedAt`, `ttl` (+30 días)                                                                            |

> **Por qué se duplica `status`/`deviceModel`/`updatedAt` en `LOOKUP`:** permite que `GET /tickets/{ticketCode}` se resuelva con un solo `GetItem` y evita físicamente exponer `customerContact` o `issueDescription` en el endpoint público. Ambos ítems se actualizan juntos dentro del mismo `TransactWriteCommand`.

### Patrones de acceso (cero `Scan`)

| ID      | Caso de uso                                         | Índice     | Operación DynamoDB   | Condición / Claves                                                                   |
| :------ | :-------------------------------------------------- | :--------- | :------------------- | :----------------------------------------------------------------------------------- |
| `AP-01` | Crear ticket + lookup + evento + idempotencia       | Tabla base | `TransactWriteItems` | `attribute_not_exists(PK)` en las 4 escrituras                                       |
| `AP-02` | Consulta pública por código corto                   | Tabla base | `GetItem`            | `PK = CODE#<ticketCode>`, `SK = LOOKUP`                                              |
| `AP-03` | Listar tickets por estado (más recientes primero)   | `GSI1`     | `Query`              | `GSI1PK = STATUS#<status>`, `ScanIndexForward: false`, `Limit` + `ExclusiveStartKey` |
| `AP-04` | Leer estado actual antes de validar transición      | Tabla base | `GetItem`            | `PK = TICKET#<ticketId>`, `SK = METADATA`                                            |
| `AP-05` | Cambiar estado + actualizar lookup + agregar evento | Tabla base | `TransactWriteItems` | `ConditionExpression: #status = :expectedStatus` en `METADATA`                       |
| `AP-06` | Consultar historial cronológico de un ticket        | Tabla base | `Query`              | `PK = TICKET#<ticketId>`, `begins_with(SK, "EVENT#")`, `ScanIndexForward: true`      |
| `AP-07` | Registrar notificación idempotente en worker        | Tabla base | `PutItem`            | `PK = TICKET#<ticketId>`, `SK = NOTIF#<eventId>`, `attribute_not_exists(PK)`         |

## Reglas de transición de estados

### Diagrama de estados

```mermaid
stateDiagram-v2
    [*] --> RECEIVED : POST /tickets
    RECEIVED --> IN_DIAGNOSIS
    RECEIVED --> CANCELLED

    IN_DIAGNOSIS --> WAITING_APPROVAL
    IN_DIAGNOSIS --> WAITING_PARTS
    IN_DIAGNOSIS --> IN_REPAIR
    IN_DIAGNOSIS --> CANCELLED

    WAITING_APPROVAL --> IN_REPAIR
    WAITING_APPROVAL --> WAITING_PARTS
    WAITING_APPROVAL --> CANCELLED

    WAITING_PARTS --> IN_REPAIR
    WAITING_PARTS --> WAITING_APPROVAL
    WAITING_PARTS --> CANCELLED

    IN_REPAIR --> READY
    IN_REPAIR --> WAITING_PARTS
    IN_REPAIR --> WAITING_APPROVAL
    IN_REPAIR --> CANCELLED

    READY --> DELIVERED
    READY --> CANCELLED

    DELIVERED --> [*]
    CANCELLED --> [*]
```

### Matriz de transiciones permitidas

| Estado actual      | Transiciones válidas                                          | ¿Terminal? |
| :----------------- | :------------------------------------------------------------ | :--------- |
| `RECEIVED`         | `IN_DIAGNOSIS`, `CANCELLED`                                   | No         |
| `IN_DIAGNOSIS`     | `WAITING_APPROVAL`, `WAITING_PARTS`, `IN_REPAIR`, `CANCELLED` | No         |
| `WAITING_APPROVAL` | `IN_REPAIR`, `WAITING_PARTS`, `CANCELLED`                     | No         |
| `WAITING_PARTS`    | `IN_REPAIR`, `WAITING_APPROVAL`, `CANCELLED`                  | No         |
| `IN_REPAIR`        | `READY`, `WAITING_PARTS`, `WAITING_APPROVAL`, `CANCELLED`     | No         |
| `READY`            | `DELIVERED`, `CANCELLED`                                      | No         |
| `DELIVERED`        | _(ninguna)_                                                   | Sí         |
| `CANCELLED`        | _(ninguna)_                                                   | Sí         |

### Invariantes de dominio

- No se permite transición hacia el mismo estado (ej. `IN_REPAIR` → `IN_REPAIR`).
- Cualquier transición no listada en la matriz o desde un estado terminal (`DELIVERED`, `CANCELLED`) responde **`409 Conflict`** con código `INVALID_STATUS_TRANSITION`.
- Si dos peticiones concurrentes intentan cambiar el estado del mismo ticket, la segunda falla el `ConditionExpression` (`#status = :expectedStatus`) y responde **`409 Conflict`** con código `CONCURRENT_UPDATE`.
- Al pasar a `CANCELLED`, el campo `note` es obligatorio (motivo de cancelación).

## Decisiones técnicas y compromisos

- **Clientes SDK fuera del handler:** `DynamoDBDocumentClient` y `SQSClient` se instancian a nivel de módulo para reutilizar conexiones en _warm starts_.
- **Entrega _at-least-once_ en SQS:** `notification-worker` trata `ConditionalCheckFailedException` sobre `NOTIF#<eventId>` como mensaje ya procesado y responde con **`ReportBatchItemFailures`** para reintentar únicamente los ítems fallidos del lote. Tras 3 intentos, SQS envía el mensaje a la DLQ.
- **IAM de mínimo privilegio:** permisos por función con `grantReadWriteData`, `grantReadData` y `grantSendMessages` en CDK.
- **Logs estructurados:** JSON a stdout con `level`, `action`, `correlationId`, `ticketId` y `durationMs`.
- **Nota de consistencia eventual (fuera de alcance v1):** publicar en SQS después del `TransactWrite` deja una ventana mínima de fallo si SQS no responde tras confirmar DynamoDB. En producción se resolvería con **DynamoDB Streams** o patrón _Transactional Outbox_.

## Estructura objetivo del proyecto

```text
repair-tickets-serverless-api/
├── src/
│   ├── domain/          # Máquina de estados, esquemas Zod, errores tipados, generador de códigos
│   ├── services/        # Casos de uso puros (sin detalles de API Gateway)
│   ├── repositories/    # Acceso DynamoDB (Single-Table) y productor SQS
│   ├── handlers/        # Adaptadores Lambda (HTTP API y SQS worker)
│   └── lib/             # Logger estructurado, helpers HTTP y env parser
├── infra/               # AWS CDK v2 (bin/, lib/tickets-stack.ts) — Fase 4
├── test/
│   ├── unit/            # Dominio y servicios
│   ├── handlers/        # Tests con aws-sdk-client-mock
│   └── infra/           # Aserciones CDK (aws-cdk-lib/assertions) — Fase 4
├── AGENTS.md
├── eslint.config.mjs
├── jest.config.cjs
├── tsconfig.json
└── README.md
```

## Comandos locales

```bash
npm run typecheck      # Verifica tipos con TypeScript (tsc --noEmit)
npm run lint           # ESLint (flat config)
npm run format:check   # Verifica formato con Prettier
npm run format         # Formatea archivos con Prettier
npm test               # Ejecuta suite Jest
npm run check          # Ejecuta typecheck + lint + format:check + test
npm run infra:synth    # Sintetiza la infraestructura CDK a cdk.out/ (sin tocar AWS)
npm run infra:diff     # Compara la infraestructura sintetizada contra la desplegada
```

## Infraestructura AWS CDK (Fase 4)

- **Runtime:** las 6 Lambdas usan `Runtime.NODEJS_26_X` (`nodejs26.x`) con `Architecture.ARM_64` y empaquetado local con **esbuild** (`NodejsFunction`), sin Docker.
- **Logs:** cada función crea su `logs.LogGroup` explícito (`RetentionDays.ONE_WEEK`, `RemovalPolicy.DESTROY`) en lugar del `logRetention` deprecado, que generaba un custom resource `Custom::LogRetention` con una Lambda adicional.
- **App CDK:** `cdk.json` ejecuta `infra/bin/app.ts` con `npx tsx` (sin `ts-node`).
- **Limpieza Fase 5:** tabla, colas y LogGroups usan `RemovalPolicy.DESTROY` para que `cdk destroy` no deje recursos huérfanos (en producción la tabla usaría `RETAIN` + PITR).

## Hoja de ruta

- [x] **Fase 1 — Base y contrato:** repo en GitHub, TypeScript, Jest, ESLint/Prettier, `README.md` y `AGENTS.md`.
- [x] **Fase 2 — Dominio puro con TDD:** máquina de estados, esquemas Zod, errores tipados y tests unitarios.
- [x] **Fase 3 — Repositorios, handlers y worker:** DynamoDB, SQS, `batchItemFailures` y tests con `aws-sdk-client-mock`.
- [x] **Fase 4 — Infraestructura AWS CDK:** `TicketsStack`, tests de aserciones y `cdk synth`.
- [ ] **Fase 5 — Despliegue, validación y limpieza:** pruebas reales desde terminal, evidencia en README y `cdk destroy`.
