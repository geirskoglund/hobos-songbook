/**
 * The saved Dropbox connection over the localStorage stand-in a test installs, under the keys older
 * versions used. A change the test makes there is seen at once, as if another tab saved it and told this
 * one. The real saved connection is tested in dropbox-saved.test.mjs.
 */
export function storageSaved(environment) {
  const namespace = typeof environment === 'string' ? environment : environment.namespace,
    key = name => `${namespace}:dropbox-${name}-v1`,
    get = name => globalThis.localStorage.getItem(key(name));
  return {
    get,
    read: async name => get(name),
    async set(name, value) {
      if (value === null) globalThis.localStorage.removeItem(key(name));
      else globalThis.localStorage.setItem(key(name), value);
    },
    async replace(name, expected, value) {
      if (get(name) !== expected) return false;
      globalThis.localStorage.setItem(key(name), value);
      return true;
    },
    changed() {},
  };
}
