import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiUrl } from './api.ts';

describe('apiUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps the path same-origin when VITE_API_BASE_URL is empty', () => {
    vi.stubEnv('VITE_API_BASE_URL', '');
    expect(apiUrl('/api/health')).toBe('/api/health');
  });

  it('prefixes the configured base URL without doubling the slash', () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.com/');
    expect(apiUrl('/api/health')).toBe('https://api.example.com/api/health');
  });
});
