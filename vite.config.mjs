import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';
import {contentSecurity} from './scripts/content-security.mjs';
import {appLog} from './scripts/whats-new.mjs';
import {environment} from './src/environment.ts';

const sha = process.env.APP_SHA || execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
const env = environment(process.env.APP_CHANNEL || 'test', sha, process.env.APP_PR || '');
const workerBuildFile = `worker-build-${createHash('sha256').update(JSON.stringify(env)).digest('hex').slice(0, 16)}.js`;
export default defineConfig({
  base: env.base,
  publicDir: `assets/icons/${env.channel}`,
  define: {__APP_ENV__: JSON.stringify(env), __APP_LOG__: JSON.stringify(await appLog(import.meta.dirname))},
  // Filer i appen blir aldri `data:`-adresser, så vernet (scripts/content-security.mjs) slipper å tillate dem.
  build: {target: 'es2022', assetsInlineLimit: 0},
  plugins: [
    contentSecurity,
    {
      // Registeret over sangfiler skal være med i appen og virke uten nett, også før noe i appen bruker det.
      name: 'song-register',
      apply: 'build',
      buildStart() {
        this.emitFile({type: 'chunk', id: 'src/domain/song-register.ts', preserveSignature: 'strict'});
      },
    },
    {
      name: 'environment-identity',
      generateBundle() {
        this.emitFile({type: 'asset', fileName: 'build-info.json', source: JSON.stringify(env)});
        this.emitFile({
          type: 'asset',
          fileName: workerBuildFile,
          source: `self.addEventListener('message', event => {
  if (event.data?.type === 'GET_BUILD_INFO') event.ports[0]?.postMessage(${JSON.stringify(env)});
  if (event.data?.type === 'CLAIM') event.waitUntil(self.clients.claim());
});`,
        });
      },
      transformIndexHtml(html) {
        return (
          html
            .replaceAll('__APP_NAMESPACE__', env.namespace)
            .replaceAll('__APP_NAME__', env.name)
            // #253: bare testappen har miljømerke.
            .replaceAll('__APP_LABEL__', env.channel === 'test' ? '<span class="environment">Testversjon</span>' : '')
            .replaceAll('__APP_SOURCE__', env.pr ? `PR #${env.pr}` : 'master')
            .replaceAll('__APP_SHA__', env.sha.slice(0, 7))
        );
      },
    },
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      scope: env.base,
      manifest: {
        name: env.name,
        short_name: env.name,
        lang: 'nb',
        id: './',
        start_url: './',
        scope: './',
        display: 'standalone',
        theme_color: '#272421',
        background_color: '#272421',
        icons: [
          {src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any'},
          {src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable'},
        ],
      },
      workbox: {
        importScripts: [workerBuildFile],
        cacheId: env.namespace,
        cleanupOutdatedCaches: false,
        clientsClaim: true,
        skipWaiting: false,
        globPatterns: ['**/*.{html,js,css,png,json,webmanifest,woff2,svg}'],
        navigateFallback: 'index.html',
        navigateFallbackAllowlist: [new RegExp(`^${env.base}`)],
      },
    }),
  ],
});
