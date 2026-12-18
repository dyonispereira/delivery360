/**
 * Rotinas de fundo (filas, sincronizações, ajustes ao ligar) rodam só na API de verdade.
 * Ficam desligadas nos testes e nos scripts avulsos (ex.: Pizzaria Simulada no início do Render), que sobem o
 * AppModule só para usar os serviços e fecham logo em seguida: rodar as rotinas ali gerava erro de banco
 * ("Response from the Engine was empty") a cada deploy e segurava o processo até 60 s.
 */
export function backgroundJobsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== 'test' && env.BACKGROUND_JOBS !== 'off';
}

/** Chame antes de criar o contexto do Nest num script avulso. */
export function disableBackgroundJobs(env: NodeJS.ProcessEnv = process.env) {
  env.BACKGROUND_JOBS = 'off';
}
