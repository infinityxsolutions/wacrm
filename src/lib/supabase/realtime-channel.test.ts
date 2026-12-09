import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { uniqueChannelName } from './realtime-channel';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)
      ? [full]
      : [];
  });
}

describe('uniqueChannelName', () => {
  it('never returns the same name twice for the same base', () => {
    expect(uniqueChannelName('inbox')).not.toBe(uniqueChannelName('inbox'));
  });

  it('keeps the base so channels stay recognisable', () => {
    expect(uniqueChannelName('presence:abc').startsWith('presence:abc:')).toBe(
      true
    );
  });
});

describe('realtime channel guard', () => {
  it('every supabase.channel() call goes through uniqueChannelName', () => {
    // A fixed channel name crashes the page when a component remounts quickly
    // ("cannot add postgres_changes callbacks after subscribe()").
    const offenders = sourceFiles(join(process.cwd(), 'src'))
      .filter((file) => !file.endsWith('realtime-channel.ts'))
      .filter((file) =>
        /\.channel\(\s*(?!uniqueChannelName\()/.test(readFileSync(file, 'utf8'))
      );
    expect(offenders).toEqual([]);
  });
});
