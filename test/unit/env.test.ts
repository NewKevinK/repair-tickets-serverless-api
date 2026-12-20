import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getOptionalEnv, getRequiredEnv } from '../../src/lib/env';

describe('getRequiredEnv', () => {
  it('returns the trimmed value when the variable is defined', () => {
    const env = { TICKETS_TABLE_NAME: '  TicketsTable  ' };

    expect(getRequiredEnv('TICKETS_TABLE_NAME', env)).toBe('TicketsTable');
  });

  it('throws an Error naming the variable when it is missing or only whitespace', () => {
    const missingEnv: NodeJS.ProcessEnv = {};
    const blankEnv: NodeJS.ProcessEnv = { TICKETS_TABLE_NAME: '   ' };

    expect(() => getRequiredEnv('TICKETS_TABLE_NAME', missingEnv)).toThrow(
      'Missing required environment variable: TICKETS_TABLE_NAME',
    );
    expect(() => getRequiredEnv('TICKETS_TABLE_NAME', blankEnv)).toThrow(
      'Missing required environment variable: TICKETS_TABLE_NAME',
    );
  });
});

describe('getOptionalEnv', () => {
  it('returns the trimmed value when defined and the fallback otherwise', () => {
    const env: NodeJS.ProcessEnv = {
      SET_VAR: '  value  ',
      EMPTY_VAR: '',
      BLANK_VAR: '   ',
    };

    expect(getOptionalEnv('SET_VAR', 'fallback', env)).toBe('value');
    expect(getOptionalEnv('EMPTY_VAR', 'fallback', env)).toBe('fallback');
    expect(getOptionalEnv('BLANK_VAR', 'fallback', env)).toBe('fallback');
    expect(getOptionalEnv('MISSING_VAR', 'fallback', env)).toBe('fallback');
  });
});

describe('toolchain pinning', () => {
  it('keeps typescript in the 6.0.x range', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf-8') as string,
    ) as { devDependencies: Record<string, string> };

    expect(packageJson.devDependencies['typescript']).toMatch(/^\^6\.0\./);
  });
});
