import { backgroundJobsEnabled, disableBackgroundJobs } from './background-jobs';

describe('rotinas de fundo', () => {
  it('ligadas na API normal', () => {
    expect(backgroundJobsEnabled({ NODE_ENV: 'production' })).toBe(true);
    expect(backgroundJobsEnabled({})).toBe(true);
  });

  it('desligadas nos testes e nos scripts avulsos', () => {
    expect(backgroundJobsEnabled({ NODE_ENV: 'test' })).toBe(false);
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'production' };
    disableBackgroundJobs(env);
    expect(backgroundJobsEnabled(env)).toBe(false);
  });
});
