import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/** Emite /lazy-chunks.json com todos os chunks lazy-* para o cache offline determinístico. */
function lazyChunksManifestPlugin() {
  return {
    name: 'digitalizar-lazy-chunks-manifest',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle)
        .filter((f) => /^assets\/lazy-.*\.js$/.test(f))
        .map((f) => '/' + f)
        .sort();
      this.emitFile({ type: 'asset', fileName: 'lazy-chunks.json', source: JSON.stringify({ files }) });
    }
  };
}

export default defineConfig({
  base: '/',
  plugins: [
    lazyChunksManifestPlugin(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: [
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-maskable-512.png',
        'icons/apple-touch-icon.png',
        'icons/favicon.svg'
      ],
      manifest: {
        name: 'Digitalizar',
        short_name: 'Digitalizar',
        description: 'Scanner pessoal 100% mobile e local. Digitalize documentos com privacidade absoluta, sem cadastro e sem nuvem.',
        lang: 'pt-BR',
        dir: 'ltr',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        theme_color: '#0B0F14',
        background_color: '#0B0F14',
        categories: ['productivity', 'utilities'],
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 15 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        globIgnores: [
          '**/opencv/**',
          '**/tesseract/**',
          '**/models/**',
          '**/fonts/**',
          '**/assets/lazy-*.js'
        ],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: false,
        navigateFallback: '/index.html',
        runtimeCaching: [
          {
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/opencv/') ||
              url.pathname.startsWith('/tesseract/') ||
              url.pathname.startsWith('/assets/lazy-'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'digitalizar-offline-engines',
              matchOptions: {
                ignoreVary: true
              },
              expiration: {
                maxEntries: 20,
                maxAgeSeconds: 60 * 60 * 24 * 365
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/models/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'digitalizar-offline-models',
              matchOptions: {
                ignoreVary: true
              },
              expiration: {
                maxEntries: 6,
                maxAgeSeconds: 60 * 60 * 24 * 365
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/fonts/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'digitalizar-offline-fonts',
              matchOptions: {
                ignoreVary: true
              },
              expiration: {
                maxEntries: 6,
                maxAgeSeconds: 60 * 60 * 24 * 365
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          }
        ]
      },
      devOptions: {
        enabled: false
      }
    })
  ],
  build: {
    target: ['es2022', 'safari16', 'chrome109'],
    sourcemap: false,
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'lazy-fontkit',
              test: /node_modules[\\/]@pdf-lib[\\/]fontkit/
            },
            {
              name: 'lazy-pdflib',
              test: /node_modules[\\/](pdf-lib|@pdf-lib[\\/]standard-fonts|@pdf-lib[\\/]upng|pako)/
            },
            {
              name: 'lazy-fflate',
              test: /node_modules[\\/]fflate/
            },
            {
              name: 'lazy-tesseract',
              test: /node_modules[\\/]tesseract\.js/
            }
          ]
        }
      }
    }
  }
});
