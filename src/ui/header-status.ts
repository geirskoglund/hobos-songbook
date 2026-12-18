/**
 * #292: hva toppfeltet viser i synkroniseringsikonets plass. Uten nett går foran synkroniseringen, som fortsetter
 * bak ikonet; miljømerket skjules mens noe av det vises.
 */
export function headerStatus(online: boolean, cloudSyncing: boolean) {
  const offline = !online,
    syncing = !offline && cloudSyncing;
  return {
    offline,
    syncing,
    hideEnvironment: offline || syncing,
    text: offline ? 'Uten nett' : syncing ? 'Synkroniserer…' : '',
  };
}
