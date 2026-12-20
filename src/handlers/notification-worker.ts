import type { SQSEvent, SQSBatchItemFailure, SQSBatchResponse } from 'aws-lambda';
import { z } from 'zod';
import { computeTtlEpoch, TICKET_STATUSES } from '../domain';
import { docClient } from '../lib/aws-clients';
import { getRequiredEnv } from '../lib/env';
import { createLogger } from '../lib/logger';
import { NOTIFICATION_TTL_SECONDS, notificationKey } from '../repositories/keys';
import { TicketWriteRepository } from '../repositories/ticket-write-repository';
import type { NotificationRecord } from '../repositories/types';

const logger = createLogger();

export const ticketDomainEventSchema = z.discriminatedUnion('eventType', [
  z.strictObject({
    eventId: z.uuid({ error: 'eventId must be a UUID' }),
    eventType: z.literal('TicketCreated'),
    ticketId: z.uuid({ error: 'ticketId must be a UUID' }),
    ticketCode: z.string({ error: 'ticketCode is required' }).trim().min(1).max(20),
    deviceModel: z.string({ error: 'deviceModel is required' }).trim().min(1).max(120),
    status: z.literal('RECEIVED'),
    occurredAt: z.string({ error: 'occurredAt is required' }).trim().min(1),
    correlationId: z.string({ error: 'correlationId is required' }).trim().min(1).max(200),
  }),
  z.strictObject({
    eventId: z.uuid({ error: 'eventId must be a UUID' }),
    eventType: z.literal('TicketStatusChanged'),
    ticketId: z.uuid({ error: 'ticketId must be a UUID' }),
    ticketCode: z.string({ error: 'ticketCode is required' }).trim().min(1).max(20),
    fromStatus: z.enum(TICKET_STATUSES, { error: 'fromStatus must be a known ticket status' }),
    toStatus: z.enum(TICKET_STATUSES, { error: 'toStatus must be a known ticket status' }),
    note: z.string().trim().max(500).optional(),
    occurredAt: z.string({ error: 'occurredAt is required' }).trim().min(1),
    correlationId: z.string({ error: 'correlationId is required' }).trim().min(1).max(200),
  }),
]);

export type TicketDomainEventPayload = z.infer<typeof ticketDomainEventSchema>;

export interface NotificationWorkerOverrides {
  writeRepo?: Pick<TicketWriteRepository, 'recordNotificationSent'>;
  now?: () => Date;
}

export function buildNotificationWorkerHandler(overrides: NotificationWorkerOverrides = {}) {
  return async (event: SQSEvent): Promise<SQSBatchResponse> => {
    const tableName = getRequiredEnv('TICKETS_TABLE_NAME');
    const writeRepo = overrides.writeRepo ?? new TicketWriteRepository(docClient, tableName);
    const now = overrides.now?.() ?? new Date();
    const nowSeconds = Math.floor(now.getTime() / 1000);
    const processedAt = now.toISOString();
    const batchItemFailures: SQSBatchItemFailure[] = [];

    for (const record of event.Records) {
      try {
        const parsed: unknown = JSON.parse(record.body);
        const payload = ticketDomainEventSchema.parse(parsed);

        const notification: NotificationRecord = {
          ...notificationKey(payload.ticketId, payload.eventId),
          eventId: payload.eventId,
          eventType: payload.eventType,
          processedAt,
          ttl: computeTtlEpoch(nowSeconds, NOTIFICATION_TTL_SECONDS),
        };

        const result = await writeRepo.recordNotificationSent(notification);

        const context = {
          messageId: record.messageId,
          ticketId: payload.ticketId,
          eventId: payload.eventId,
          eventType: payload.eventType,
          correlationId: payload.correlationId,
        };

        if (result === 'recorded') {
          logger.info('notification_dispatched', {
            ...context,
            action: 'notification_dispatched',
          });
        } else {
          logger.info('notification_duplicate_skipped', {
            ...context,
            action: 'notification_duplicate_skipped',
          });
        }
      } catch (error) {
        logger.error('notification_processing_failed', {
          action: 'notification_processing_failed',
          messageId: record.messageId,
          error,
        });
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    }

    return { batchItemFailures };
  };
}

export const handler = buildNotificationWorkerHandler();
