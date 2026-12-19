import { isNewer, parseVersion } from './version.util.js';

describe('version comparison', () => {
  it('reads versions with or without the leading v', () => {
    expect(parseVersion('v2.10.3')).toEqual([2, 10, 3]);
    expect(parseVersion('2.10.3')).toEqual([2, 10, 3]);
  });

  it('compares numerically, not as text', () => {
    expect(isNewer('2.10.0', '2.9.0')).toBe(true);
    expect(isNewer('2.9.0', '2.10.0')).toBe(false);
    expect(isNewer('3.0.0', '2.99.99')).toBe(true);
  });

  it('does not offer the running version or an older one', () => {
    expect(isNewer('2.0.0', '2.0.0')).toBe(false);
    expect(isNewer('1.9.9', '2.0.0')).toBe(false);
  });

  it('ignores tags that are not plain releases', () => {
    expect(isNewer('v3.0.0-beta.1', '2.0.0')).toBe(false);
    expect(isNewer('nightly', '2.0.0')).toBe(false);
  });
});
