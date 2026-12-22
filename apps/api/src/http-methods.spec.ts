import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname);

/** Walked rather than globbed: `fs.globSync` needs Node 22, and the API image runs Node 20. */
function controllerFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return controllerFiles(path);
    return entry.name.endsWith('.controller.ts') ? [relative(SRC, path)] : [];
  });
}

/**
 * This API speaks only GET and POST.
 *
 * Not a style preference: the proxies and gateways this service sits behind are configured to pass
 * those two through, and a route that answers only to PUT, PATCH or DELETE works on a developer's
 * machine and then quietly 405s in front of a customer. Writes therefore say what they do in the
 * path — `:id/update`, `:id/delete` — which the PIC registry already did before this rule was
 * written down.
 *
 * The check is a file scan rather than a running Nest app: it covers every controller, including
 * any added later by someone who never reads this comment.
 */
describe('HTTP methods', () => {
  const controllers = controllerFiles(SRC).map((file) => ({
    file,
    source: readFileSync(resolve(SRC, file), 'utf8'),
  }));

  it('has controllers to check, so a broken glob cannot pass silently', () => {
    expect(controllers.length).toBeGreaterThan(4);
  });

  it.each(['Put', 'Patch', 'Delete'])('declares no @%s() route anywhere', (method) => {
    const offenders = controllers
      .filter((entry) => new RegExp(`@${method}\\s*\\(`).test(entry.source))
      .map((entry) => entry.file);
    expect(offenders).toEqual([]);
  });

  it('does not even import the decorators, so reaching for one is a deliberate act', () => {
    const offenders = controllers
      .filter((entry) => {
        const imports = entry.source.match(/import\s*\{([^}]*)\}\s*from\s*'@nestjs\/common'/)?.[1] ?? '';
        return /\b(Put|Patch|Delete)\b/.test(imports);
      })
      .map((entry) => entry.file);
    expect(offenders).toEqual([]);
  });
});
