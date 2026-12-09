import { describe, expect, it } from 'vitest';
import { parseMmsis } from './mmsis.ts';

describe('parseMmsis', () => {
  it('splits on commas, spaces and newlines and drops duplicates', () => {
    expect(parseMmsis('123456789, 987654321\n123456789  111222333,\n')).toEqual([
      '123456789',
      '987654321',
      '111222333',
    ]);
    expect(parseMmsis('')).toEqual([]);
  });

  it('names a value that is not 9 digits, and a list that is too long', () => {
    expect(parseMmsis('12345678')).toMatch(/Not a 9-digit MMSI: 12345678/);
    expect(parseMmsis('1234567890')).toMatch(/9-digit/);
    const many = Array.from({ length: 2001 }, (_, i) => String(100_000_000 + i)).join(' ');
    expect(parseMmsis(many)).toMatch(/At most 2000/);
  });
});
