import { randomInt } from 'node:crypto';

export const TICKET_CODE_PREFIX = 'UF-';

export const TICKET_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const TICKET_CODE_REGEX = /^UF-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;

const SUFFIX_LENGTH = 4;

export function normalizeTicketCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidTicketCode(code: string): boolean {
  return TICKET_CODE_REGEX.test(code);
}

export function generateTicketCode(
  randomIndex: (max: number) => number = (max) => randomInt(0, max),
): string {
  let suffix = '';
  for (let i = 0; i < SUFFIX_LENGTH; i += 1) {
    suffix += TICKET_CODE_ALPHABET.charAt(randomIndex(TICKET_CODE_ALPHABET.length));
  }
  return `${TICKET_CODE_PREFIX}${suffix}`;
}
