import {
  DEFAULT_PLANNING_SERVICE_PORT,
  resolvePlanningPort,
} from './planning-port.util';

describe('resolvePlanningPort', () => {
  it('uses PORT when only PORT is set (Render)', () => {
    expect(resolvePlanningPort({ PORT: '10000' })).toBe(10000);
  });

  it('prefers PLANNING_SERVICE_PORT over PORT (Docker Compose / local)', () => {
    expect(
      resolvePlanningPort({ PLANNING_SERVICE_PORT: '3003', PORT: '10000' }),
    ).toBe(3003);
  });

  it('defaults to 3003 when neither variable is set', () => {
    expect(resolvePlanningPort({})).toBe(3003);
    expect(DEFAULT_PLANNING_SERVICE_PORT).toBe(3003);
  });

  it('falls back to PORT when PLANNING_SERVICE_PORT is an empty string', () => {
    expect(
      resolvePlanningPort({ PLANNING_SERVICE_PORT: '', PORT: '10000' }),
    ).toBe(10000);
  });

  it('treats whitespace-only values as unset', () => {
    expect(
      resolvePlanningPort({ PLANNING_SERVICE_PORT: '  ', PORT: ' 10000 ' }),
    ).toBe(10000);
    expect(resolvePlanningPort({ PLANNING_SERVICE_PORT: ' ', PORT: '' })).toBe(
      3003,
    );
  });

  it('rejects a non-numeric or out-of-range port with the variable name', () => {
    expect(() => resolvePlanningPort({ PORT: 'abc' })).toThrow(/Invalid PORT/);
    expect(() =>
      resolvePlanningPort({ PLANNING_SERVICE_PORT: '70000' }),
    ).toThrow(/Invalid PLANNING_SERVICE_PORT/);
    expect(() => resolvePlanningPort({ PORT: '0' })).toThrow(/Invalid PORT/);
  });

  it('does not read process.env', () => {
    const original = process.env.PORT;
    process.env.PORT = '12345';
    try {
      expect(resolvePlanningPort({})).toBe(3003);
    } finally {
      if (original === undefined) {
        delete process.env.PORT;
      } else {
        process.env.PORT = original;
      }
    }
  });
});
