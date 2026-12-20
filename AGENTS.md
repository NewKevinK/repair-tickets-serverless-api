# AGENTS.md — Guardrails del repositorio

## Propósito y arquitectura

Microservicio backend serverless en TypeScript para gestión de tickets de diagnóstico y seguimiento de reparaciones (AWS Lambda + API Gateway HTTP API + DynamoDB Single-Table + SQS/DLQ + AWS CDK v2).
La fuente de verdad del contrato de API, modelo DynamoDB y máquina de estados es `README.md`.

## Restricciones de stack y versiones

- **NO** instales `typescript@7` (el compilador nativo carece de la API JS requerida por `ts-jest` y `typescript-eslint`). Mantén `typescript@^6.0.2`.
- **NO** agregues Express, Fastify, NestJS ni ORMs relacionales. Los handlers son funciones nativas de AWS Lambda.
- **Jest 30:** no uses `jest --init` ni alias eliminados (`toBeCalled`, `toBeCalledTimes`, `toBeCalledWith`, `toReturn`, `toThrowError`). Usa los nombres canónicos (`toHaveBeenCalled`, `toThrow`, etc.).
- **ESLint 10 (flat config):** usa `eslint.config.mjs` con `@eslint/js`, `typescript-eslint` y `eslint-config-prettier` al final. **NO** uses `.eslintrc*` ni `eslint-plugin-prettier`.
- **Prettier 3:** usa `.prettierrc` con `"endOfLine": "lf"`.
- **Cero `Scan` en DynamoDB:** toda consulta usa `GetItem`, `Query` o `TransactWriteItems` según `README.md`.
- **Warm starts:** instancia `DynamoDBDocumentClient` y `SQSClient` fuera del `handler`.

## Convenciones de código

- TypeScript estricto (`strict: true`, sin `any`, sin `!` innecesarios).
- Capas separadas: `src/domain` (lógica pura sin SDK de AWS) → `src/services` → `src/repositories` → `src/handlers`.
- Respuestas HTTP y logs estructurados en JSON (`correlationId` cuando aplique).
- Nunca commitees `.env`, credenciales AWS, `cdk.out/`, `dist/` ni `coverage/`.

## Alcance y disciplina por ticket

- Toca únicamente los archivos declarados en el ticket activo.
- No instales dependencias no solicitadas ni hagas refactors oportunistas fuera de alcance.
- Antes de cerrar cualquier ticket, ejecuta y reporta el resultado de:
  ```bash
  npm run typecheck
  npm run lint
  npm run format:check
  npm test
  ```
- Si un comando falla, corrige la causa raíz dentro del alcance del ticket antes de darlo por completado.
