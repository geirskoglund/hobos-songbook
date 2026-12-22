/**
 * Vernet nettleseren håndhever for hele appen (#314). GitHub Pages kan ikke sende egne headere, så det står i siden.
 * Alt som ikke er nevnt, er stengt. Det legges bare inn i bygget; utviklingsserveren setter inn egne skript og stiler.
 */
const policy = {
  'default-src': ["'none'"],
  'script-src': ["'self'"],
  'style-src': ["'self'"],
  'img-src': ["'self'"],
  'font-src': ["'self'"],
  'manifest-src': ["'self'"],
  'connect-src': [
    "'self'",
    'https://api.dropboxapi.com',
    'https://content.dropboxapi.com',
    'https://raw.githubusercontent.com',
    'https://lrclib.net',
  ],
  // Appens offline-del er en egen fil. Unntaket `blob:` er for arbeidstråden for synk: den startes fra kode som ligger
  // i appen, for bare da arver den dette vernet. Bare skript som alt er sluppet inn, kan starte en slik.
  'worker-src': ["'self'", 'blob:'],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
};

export const contentSecurity = {
  name: 'content-security',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: Object.entries(policy)
          .map(([directive, sources]) => [directive, ...sources].join(' '))
          .join('; '),
      },
      // Vernet gjelder bare det som kommer etter det i siden.
      injectTo: 'head-prepend',
    },
  ],
};
