import { describe, it, expect } from 'vitest';
// @ts-ignore JavaScript build helper
import { normalizeCordova } from '../scripts/normalize-capacitor-native.mjs';
const empty = '// SUB-PROJECT DEPENDENCIES START\n// SUB-PROJECT DEPENDENCIES END\n// PLUGIN GRADLE EXTENSIONS START\n// PLUGIN GRADLE EXTENSIONS END\nfor (def func : cdvPluginPostBuildExtras) {\n func()\n}';
describe('Capacitor generated native compatibility', () => {
  it('guards the empty Cordova hook and is idempotent', () => {
    const result = normalizeCordova(empty);
    expect(result).toContain("project.ext.has('cdvPluginPostBuildExtras')");
    expect(normalizeCordova(result)).toBe(result);
  });
  it('rejects unexpected hooks and nonempty plugin extensions', () => {
    expect(() => normalizeCordova(empty.replace('func : cdvPluginPostBuildExtras','func : unknown'))).toThrow();
    expect(() => normalizeCordova(empty.replace('// PLUGIN GRADLE EXTENSIONS END','apply from: "plugin.gradle"\n// PLUGIN GRADLE EXTENSIONS END'))).toThrow();
  });
});
