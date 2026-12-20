import {
  TICKET_CODE_ALPHABET,
  TICKET_CODE_PREFIX,
  TICKET_CODE_REGEX,
  generateTicketCode,
  isValidTicketCode,
  normalizeTicketCode,
} from '../../src/domain/ticket-code';

describe('ticket code generator and validator', () => {
  it('generates regex-conforming codes without ambiguous characters in 200 runs', () => {
    for (let i = 0; i < 200; i += 1) {
      const code = generateTicketCode();

      expect(code).toMatch(TICKET_CODE_REGEX);
      const suffix = code.slice(TICKET_CODE_PREFIX.length);
      expect(suffix).toHaveLength(4);
      expect(suffix).not.toMatch(/[01IO]/);
      for (const char of suffix) {
        expect(TICKET_CODE_ALPHABET).toContain(char);
      }
    }
  });

  it('is deterministic when randomIndex is injected', () => {
    const indices = [0, 1, 2, 31];
    let calls = 0;
    const nextIndex = (max: number) => {
      expect(max).toBe(TICKET_CODE_ALPHABET.length);
      calls += 1;
      return indices[calls - 1] ?? 0;
    };

    expect(generateTicketCode(nextIndex)).toBe('UF-ABC9');
    expect(calls).toBe(4);
  });

  it('normalizes by trimming and uppercasing', () => {
    expect(normalizeTicketCode('  uf-8k2p ')).toBe('UF-8K2P');
  });

  it('validates exact codes without implicit normalization', () => {
    expect(isValidTicketCode('UF-8K2P')).toBe(true);

    expect(isValidTicketCode('uf-8K2P')).toBe(false);
    expect(isValidTicketCode(' UF-8K2P ')).toBe(false);
    expect(isValidTicketCode('UF-8K2')).toBe(false);
    expect(isValidTicketCode('UF-8K2PP')).toBe(false);
    expect(isValidTicketCode('XX-8K2P')).toBe(false);
    expect(isValidTicketCode('UF-0IO1')).toBe(false);
  });
});
