import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { chooseConfigSource, readConfig } from './runner';

const HERE = path.resolve('websitekit-run.json');
const exists = (present: boolean) => (file: string) => present && file === HERE;

describe('chooseConfigSource', () => {
  it('reads --config’s file, else the environment when WEBSITEKIT_BOT is set, else the file here', () => {
    expect(chooseConfigSource('other.json', {}, exists(true))).toEqual({ file: path.resolve('other.json') });
    expect(chooseConfigSource(undefined, { WEBSITEKIT_BOT: '1' }, exists(false))).toEqual({ env: true });
    expect(chooseConfigSource(undefined, {}, exists(true))).toEqual({ file: HERE });
  });

  it('refuses a file and WEBSITEKIT_BOT together, rather than guess which bot it runs', () => {
    expect(() => chooseConfigSource('other.json', { WEBSITEKIT_BOT: '1' }, exists(false))).toThrow(/use one/);
    expect(() => chooseConfigSource(undefined, { WEBSITEKIT_BOT: '1' }, exists(true))).toThrow(/use one/);
  });

  it('says where it looked when there is neither', () => {
    expect(() => chooseConfigSource(undefined, { WEBSITEKIT_BOT: ' ' }, exists(false))).toThrow('no websitekit-run.json here, and WEBSITEKIT_BOT is not set');
  });
});

describe('readConfig from the environment', () => {
  it('parses the variables, reading relative paths from the working directory', async () => {
    const env = {
      WEBSITEKIT_CHAIN_ID: '4663',
      WEBSITEKIT_BOT: '1',
      WEBSITEKIT_MODEL_ENDPOINT: 'https://openrouter.ai/api/v1',
      WEBSITEKIT_MODEL_PROVIDER: 'openrouter',
      WEBSITEKIT_MODEL: 'small/model',
      WEBSITEKIT_CEILING_USD: '0.01',
    };
    const read = await readConfig({ env: true }, env);
    expect(read.config.bot).toEqual({ chain: 4663, token: 1n, site: null, collection: null });
    expect(read.baseDir).toBe(process.cwd());
  });

  it('lists every problem, by variable', async () => {
    await expect(readConfig({ env: true }, { WEBSITEKIT_BOT: '1', WEBSITEKIT_TYPO: 'x' })).rejects.toThrow(
      /the WEBSITEKIT_ variables are not a runner config:\n {2}- WEBSITEKIT_TYPO is not a setting\n {2}- WEBSITEKIT_CHAIN_ID is required/,
    );
  });
});
