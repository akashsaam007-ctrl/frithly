/** At server start: load the keys set in admin → Keys, then refresh them every minute. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { applySecrets } = await import('@frithly/core');
  const { appSecrets, db } = await import('@frithly/db');
  const load = async () => {
    try { applySecrets(await db.select({ name: appSecrets.name, valueEnc: appSecrets.valueEnc }).from(appSecrets)); }
    catch (e) { console.error('[keys] could not load keys:', (e as Error).message); } // server settings still apply
  };
  await load();
  setInterval(load, 60_000).unref();
}
