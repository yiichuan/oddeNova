import { EXPLORE_PATH, exploreMetadata, exploreMetaTags, isExplorePath } from './shared/explore'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, existsSync, statSync } from 'fs'
import { createHash } from 'node:crypto'
import { resolve, join, sep } from 'path'
import { homedir } from 'os'
import type { IncomingMessage, ServerResponse } from 'http'
import type { Plugin } from 'vite'
import officialChatHandler from './api/official/v1/chat/completions'
import sessionsHandler, { createSessionsHandler } from './api/sessions'
import onboardingHandler from './api/onboarding'
import asrHandler from './api/official/v1/tools/asr'
import musicUnderstandingHandler from './api/official/v1/tools/music-understanding'
import webReaderHandler from './api/official/v1/tools/web-reader'
import { MUSIC_UNDERSTANDING_PATH } from './shared/music-understanding'
import { WEB_READER_PATH } from './shared/web-reader'
import { privacyRouteMiddleware } from './server/privacy-route'
import { sampleAnnotationEditor } from './server/sample-annotation-editor'
import { localCodex } from './server/codex-proxy'
import { localDevTools } from './server/local-dev-tools'
import { fetchLocalSample } from './server/local-vcsl'
import { vcslProxyHandler } from './server/vcsl-proxy'
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici'

interface AirJellyRuntime {
  port: number
  token: string
}

function loadAirJellyRuntime(): AirJellyRuntime | null {
  // macOS only – AirJelly Desktop does not support Windows/Linux
  const p = join(
    homedir(),
    'Library', 'Application Support', 'AirJelly', 'runtime.json'
  )
  if (!existsSync(p)) return null
  try {
    return JSON.parse(readFileSync(p, 'utf-8')) as AirJellyRuntime
  } catch {
    return null
  }
}

function airjellyProxy(): Plugin {
  return {
    name: 'airjelly-proxy',
    configureServer(server) {
      // GET /api/airjelly-runtime → { available }
      server.middlewares.use(
        '/api/airjelly-runtime',
        (_req: IncomingMessage, res: ServerResponse) => {
          const runtime = loadAirJellyRuntime()
          res.setHeader('Content-Type', 'application/json')
          if (!runtime) {
            res.end(JSON.stringify({ available: false }))
            return
          }
          // Verify the service is actually running, not just the config file exists
          fetch(`http://127.0.0.1:${runtime.port}/rpc`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${runtime.token}`,
            },
            body: JSON.stringify({ method: 'ping', args: [] }),
            signal: AbortSignal.timeout(1000),
          })
            .then(() => {
              res.end(JSON.stringify({ available: true }))
            })
            .catch(() => {
              res.end(JSON.stringify({ available: false }))
            })
        }
      )

      // POST /api/airjelly-rpc → proxy to http://127.0.0.1:{port}/rpc
      server.middlewares.use(
        '/api/airjelly-rpc',
        (req: IncomingMessage, res: ServerResponse) => {
          const runtime = loadAirJellyRuntime()
          if (!runtime) {
            res.statusCode = 503
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ ok: false, error: 'AirJelly not running' }))
            return
          }
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.end()
            return
          }
          let body = ''
          req.on('data', (chunk: Buffer) => { body += chunk.toString() })
          req.on('error', () => {
            res.statusCode = 400
            res.end()
          })
          req.on('end', () => {
            fetch(`http://127.0.0.1:${runtime.port}/rpc`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${runtime.token}`,
              },
              body,
            })
              .then(r => r.text())
              .then(text => {
                res.setHeader('Content-Type', 'application/json')
                res.end(text)
              })
              .catch(() => {
                res.statusCode = 502
                res.setHeader('Content-Type', 'application/json')
                res.end(JSON.stringify({ ok: false, error: 'AirJelly RPC failed' }))
              })
          })
        }
      )
    },
  }
}

// Use the same official chat routing and streaming in Vite and on Vercel.
function officialApiDevMiddleware(): Plugin {
  return {
    name: 'official-api-dev-middleware',
    configureServer(server) {
      server.middlewares.use(MUSIC_UNDERSTANDING_PATH, (req, res) => {
        void musicUnderstandingHandler(req, res)
      })
      server.middlewares.use(WEB_READER_PATH, (req, res) => {
        void webReaderHandler(req, res)
      })
      server.middlewares.use('/api/official/v1/tools/asr', (req, res) => {
        void asrHandler(req, res)
      })
      // ?role= picks the model; the console (/api/console) shares the function, as on Vercel.
      const official = (extra: Record<string, string>) => async (req: IncomingMessage, res: ServerResponse) => {
        try {
          const body = req.method === 'POST' || req.method === 'PUT' ? await readJsonBody(req) : undefined
          const query = Object.fromEntries(new URL(req.url ?? '', 'http://localhost').searchParams)
          await runVercelHandler(officialChatHandler, req, res, { ...query, ...extra }, body)
        } catch {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'Invalid JSON body' }))
        }
      }
      server.middlewares.use('/api/official/v1/chat/completions', official({}))
      server.middlewares.use('/api/console', official({ resource: 'console' }))
    },
  }
}

// Same-origin local proxy for user-key Kimi requests. The browser sends the
// user's Bearer token to Vite; Vite forwards it to Moonshot and streams the
// response back, avoiding Moonshot's browser CORS preflight.
function kimiApiDevMiddleware(): Plugin {
  const UPSTREAM = 'https://api.moonshot.cn/v1/chat/completions'

  return {
    name: 'kimi-api-dev-middleware',
    configureServer(server) {
      server.middlewares.use(
        '/api/kimi/v1/chat/completions',
        (req: IncomingMessage, res: ServerResponse) => {
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: 'Method not allowed' }))
            return
          }

          const authorization = req.headers.authorization
          if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
            res.statusCode = 401
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: 'Missing Bearer token' }))
            return
          }

          const chunks: Buffer[] = []
          req.on('data', (chunk: Buffer | string) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          })
          req.on('error', () => {
            if (res.headersSent) {
              res.end()
              return
            }
            res.statusCode = 400
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: 'Invalid request body' }))
          })
          req.on('end', async () => {
            try {
              const upstream = await fetch(UPSTREAM, {
                method: 'POST',
                headers: {
                  Authorization: authorization,
                  'Content-Type': 'application/json',
                },
                body: Buffer.concat(chunks),
              })

              res.statusCode = upstream.status
              res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json')
              res.setHeader('Cache-Control', 'no-cache, no-transform')
              res.setHeader('Connection', 'keep-alive')
              const requestId = upstream.headers.get('x-request-id')
              if (requestId) res.setHeader('x-request-id', requestId)

              if (!upstream.body) {
                res.end()
                return
              }

              const reader = upstream.body.getReader()
              while (true) {
                const { done, value } = await reader.read()
                if (done) break
                res.write(Buffer.from(value))
              }
              res.end()
            } catch {
              if (res.headersSent) {
                res.end()
                return
              }
              res.statusCode = 502
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Kimi provider proxy failed' }))
            }
          })
        },
      )
    },
  }
}

// The VCSL sample passthrough, served by the same handler as the Vercel
// function at api/vcsl.ts — see server/vcsl-proxy.ts for why it exists.
function vcslDevMiddleware(): Plugin {
  return {
    name: 'vcsl-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/vcsl', (req: IncomingMessage & { originalUrl?: string }, res: ServerResponse) => {
        // Connect strips the mount path; the handler reads the query off the full URL.
        req.url = req.originalUrl ?? req.url
        vcslProxyHandler(req, res, fetchLocalSample).catch(() => {
          if (!res.headersSent) res.statusCode = 502
          res.end()
        })
      })
    },
  }
}

// Local dev mock for /api/share — uses an in-memory Map instead of Vercel Blob.
// In production, Vercel routes /api/* to real serverless functions.
function shareDevMiddleware(): Plugin {
  const store = new Map<string, string>()

  function randomId(): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    let id = ''
    for (let i = 0; i < 10; i++) id += chars[Math.floor(Math.random() * chars.length)]
    return id
  }

  return {
    name: 'share-dev-middleware',
    configureServer(server) {
      server.middlewares.use(
        '/api/share',
        (req: IncomingMessage, res: ServerResponse) => {
          res.setHeader('Content-Type', 'application/json')

          if (req.method === 'POST') {
            const MAX_BYTES = 256 * 1024
            let body = ''
            req.on('data', (chunk: Buffer) => { body += chunk.toString() })
            req.on('end', () => {
              if (body.length > MAX_BYTES) {
                res.statusCode = 413
                res.end(JSON.stringify({ error: 'Payload too large' }))
                return
              }
              const shareId = randomId()
              store.set(shareId, body)
              res.statusCode = 200
              res.end(JSON.stringify({ shareId }))
            })
            req.on('error', () => {
              res.statusCode = 400
              res.end(JSON.stringify({ error: 'Bad request' }))
            })
            return
          }

          if (req.method === 'GET') {
            const url = new URL(req.url ?? '', 'http://localhost')
            const id = url.searchParams.get('id')
            if (!id) {
              res.statusCode = 400
              res.end(JSON.stringify({ error: 'Missing id' }))
              return
            }
            const payload = store.get(id)
            if (!payload) {
              res.statusCode = 404
              res.end(JSON.stringify({ error: 'Not found' }))
              return
            }
            res.statusCode = 200
            res.end(payload)
            return
          }

          res.statusCode = 405
          res.end(JSON.stringify({ error: 'Method not allowed' }))
        }
      )
    },
  }
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { body += chunk })
    req.on('error', reject)
    req.on('end', () => {
      if (!body) {
        resolve(undefined)
        return
      }
      try {
        resolve(JSON.parse(body))
      } catch (error) {
        reject(error)
      }
    })
  })
}

function runVercelHandler(
  handler: typeof sessionsHandler | typeof onboardingHandler | typeof officialChatHandler,
  req: IncomingMessage,
  res: ServerResponse,
  query: Record<string, string> = {},
  body?: unknown,
): Promise<void> {
  return new Promise((resolve) => {
    const response = {
      get headersSent() { return res.headersSent },
      write(chunk: string) { return res.write(chunk) },
      end(chunk?: string) {
        res.end(chunk)
        resolve()
        return response
      },
      status(code: number) {
        res.statusCode = code
        return response
      },
      setHeader(name: string, value: string) {
        res.setHeader(name, value)
        return response
      },
      json(payload: unknown) {
        if (!res.headersSent) res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(payload))
        resolve()
        return response
      },
    }

    void Promise.resolve(handler({
      method: req.method,
      headers: req.headers,
      query,
      body,
    } as never, response as never)).then(() => {
      if (!res.writableEnded) resolve()
    }).catch((error) => {
      if (!res.writableEnded) {
        res.statusCode = 500
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Internal server error' }))
      }
      resolve()
    })
  })
}

export function parseSessionApiRequest(
  base: '/api/sessions' | '/api/favorites',
  requestUrl: string,
): { resource: 'sessions' | 'favorites'; query: Record<string, string> } {
  const url = new URL(requestUrl, 'http://localhost')
  let pathname = url.pathname
  if (pathname === base) pathname = '/'
  else if (pathname.startsWith(`${base}/`)) pathname = pathname.slice(base.length)

  const resource = base === '/api/favorites' ? 'favorites' : 'sessions'
  const query = Object.fromEntries(url.searchParams.entries())
  query.resource = resource
  const pathParts = pathname.replace(/^\/+/, '').split('/').filter(Boolean)

  if (pathParts.at(-1) === 'continue' && pathParts.length > 1) {
    query.id = decodeURIComponent(pathParts.slice(0, -1).join('/'))
    query.action = 'continue'
  } else if (pathParts.length > 0) {
    query.id = decodeURIComponent(pathParts.join('/'))
  }

  return { resource, query }
}

function sessionsDevMiddleware(localSessions: typeof sessionsHandler): Plugin {
  return {
    name: 'sessions-api-dev-middleware',
    configureServer(server) {
      const handle = (base: '/api/sessions' | '/api/favorites') =>
        async (req: IncomingMessage, res: ServerResponse) => {
          try {
            const { query } = parseSessionApiRequest(base, req.url ?? '')
            const body = req.method === 'PUT' || req.method === 'POST'
              ? await readJsonBody(req)
              : undefined
            await runVercelHandler(localSessions, req, res, query, body)
          } catch (error) {
            res.statusCode = 400
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Bad request' }))
          }
        }

      server.middlewares.use('/api/sessions', handle('/api/sessions'))
      server.middlewares.use('/api/favorites', handle('/api/favorites'))
    },
  }
}

function onboardingDevMiddleware(): Plugin {
  return {
    name: 'onboarding-api-dev-middleware',
    configureServer(server) {
      server.middlewares.use('/api/onboarding', async (req, res) => {
        await runVercelHandler(onboardingHandler, req, res)
      })
      // Mirrors vercel.json's /api/feedback rewrite onto the same function.
      server.middlewares.use('/api/feedback', async (req, res) => {
        let body: unknown
        try {
          body = req.method === 'POST' ? await readJsonBody(req) : undefined
        } catch {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'Invalid report' }))
          return
        }
        await runVercelHandler(onboardingHandler, req, res, { resource: 'feedback' }, body)
      })
    },
  }
}

// Mirrors src/animation/*.html → public/animation/ so the iframe can load them
// as static assets. Runs once on startup and again on every hot-module update.
function syncAnimationHtml(): Plugin {
  const src  = resolve(__dirname, 'src/animation/galaxy.html')
  const dest = resolve(__dirname, 'public/animation/galaxy.html')
  const sync = () => {
    mkdirSync(resolve(__dirname, 'public/animation'), { recursive: true })
    copyFileSync(src, dest)
  }
  return {
    name: 'sync-animation-html',
    buildStart: sync,
    handleHotUpdate({ file }) {
      if (file === src) sync()
    },
  }
}

// The model is fetched only by the transcription worker and is always served
// from this application. Keep the package model as ordinary same-origin
// assets so production never depends on a third-party model CDN.
function basicPitchModelAssets(): Plugin {
  const packageRoot = resolve(__dirname, 'node_modules/@spotify/basic-pitch')
  const modelRoot = resolve(packageRoot, 'model')

  const filesUnder = (directory: string): string[] =>
    readdirSync(directory).flatMap((name) => {
      const path = join(directory, name)
      return statSync(path).isDirectory() ? filesUnder(path) : [path]
    })

  return {
    name: 'basic-pitch-local-model-assets',
    configureServer(server) {
      server.middlewares.use('/models/basic-pitch', (req, res, next) => {
        let requestedPath: string
        try {
          requestedPath = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
        } catch {
          next()
          return
        }
        const path = resolve(modelRoot, requestedPath.replace(/^\/+/, ''))
        if (path !== modelRoot && !path.startsWith(modelRoot + sep)) {
          next()
          return
        }
        if (!existsSync(path) || !statSync(path).isFile()) {
          next()
          return
        }
        res.setHeader(
          'Content-Type',
          path.endsWith('.json') ? 'application/json' : 'application/octet-stream',
        )
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        res.end(readFileSync(path))
      })
    },
    generateBundle() {
      for (const path of filesUnder(modelRoot)) {
        this.emitFile({
          type: 'asset',
          fileName: 'models/basic-pitch/' + path.slice(modelRoot.length + 1).split(sep).join('/'),
          source: readFileSync(path),
        })
      }
      this.emitFile({
        type: 'asset',
        fileName: 'models/basic-pitch/LICENSE',
        source: readFileSync(resolve(packageRoot, 'LICENSE')),
      })
    },
  }
}

// Reuse the transformed application shell, including its hashed assets.
function exploreEntry(): Plugin {
  function render(html: string) {
    // Keep the shell values for client-side navigation away from a direct entry.
    const copy = exploreMetadata.en
    let out = html.replace(/<title>([^<]*)<\/title>/, `<title data-studio="$1">${copy.title}</title>`)
    for (const [tag, field] of Object.entries(exploreMetaTags)) {
      out = out.replace(new RegExp(`(<meta\\s+${tag}\\s+content=")([^"]*)"`), `$1${copy[field]}" data-studio="$2"`)
    }
    return out.replace(
      /((?:rel="canonical" href|property="og:url" content)="https:\/\/www\.oddenova\.com)\/"/g,
      `$1${EXPLORE_PATH}"`,
    )
  }
  return {
    name: 'explore-entry',
    enforce: 'post',
    transformIndexHtml(html, ctx) {
      if (ctx.server && isExplorePath((ctx.originalUrl ?? ctx.path).split('?')[0])) return render(html)
    },
    generateBundle(_, bundle) {
      const entry = bundle['index.html']
      if (entry?.type !== 'asset') this.error('Missing application entry')
      this.emitFile({ type: 'asset', fileName: 'explore.html', source: render(String(entry.source)) })
    },
  }
}

// Exact /privacy paths only — the Vercel rewrite for the same paths is not
// visible to Vite, so dev and preview servers get this small alias instead of
// a copy of the routing table. The rewrite itself lives in
// server/privacy-route.ts so it can be regression-tested directly.
function privacyDevMiddleware(): Plugin {
  return {
    name: 'privacy-dev-middleware',
    configureServer(server) {
      server.middlewares.use(privacyRouteMiddleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(privacyRouteMiddleware)
    },
  }
}

function useEnvProxyForDevFetch(devProxy?: string) {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy
    || process.env.HTTP_PROXY || process.env.http_proxy
  if (!devProxy && !proxy) return

  // A local Vite override can point to the active proxy even when the shell
  // still exports an old port. The override is server-side only.
  const noProxy = [process.env.no_proxy || process.env.NO_PROXY, 'localhost,127.0.0.1,::1']
    .filter(Boolean).join(',')
  setGlobalDispatcher(new EnvHttpProxyAgent({
    noProxy,
    ...(devProxy ? { httpProxy: devProxy, httpsProxy: devProxy } : {}),
  }))
}

export default defineConfig(({ command, isPreview, mode }) => {
  // Vite hashes the patches directory mtime, not the contents of existing
  // patch files. Key the cache by their contents so patched package exports
  // cannot be served from an older prebundle. Keep build-mode caches separate.
  const patchDir = resolve(__dirname, 'patches')
  const patchHash = createHash('sha256')
  for (const name of readdirSync(patchDir).filter(name => name.endsWith('.patch')).sort()) {
    patchHash.update(name).update(readFileSync(join(patchDir, name)))
  }
  // Vite only exposes VITE_-prefixed vars to import.meta.env and does not
  // populate process.env from .env files. The dev API middlewares
  // (officialApiDevMiddleware) read server-side keys from process.env, so
  // load the full .env here and merge any missing keys in (shell env wins).
  const env = loadEnv(mode, process.cwd(), '')
  if (command === 'serve' && !isPreview && !process.env.VITEST) {
    useEnvProxyForDevFetch(env.ODDENOVA_DEV_PROXY?.trim())
  }
  // OFFICIAL_<ROLE>_MODEL / _PROVIDERS, OFFICIAL_AI_GATEWAY_* limits and CONSOLE_* (server/official-model-route.ts, server/model-console.ts).
  const officialRoutes = Object.keys(env).filter(key => /^OFFICIAL_[A-Z]+_(MODEL|PROVIDERS|FALLBACK_MODEL)$|^OFFICIAL_(?:AI_GATEWAY|OPENROUTER)_|^CONSOLE_/.test(key))
  for (const key of ['DEEPSEEK_API_KEY', 'OFFICIAL_API_KEY', 'QWEN_OMNI_API_KEY', 'QWEN_OMNI_BASE_URL', 'AI_GATEWAY_API_KEY', 'VERCEL_OIDC_TOKEN', 'AI_GATEWAY_VISION_MODEL', 'OPENROUTER_VISION_MODEL', 'OFFICIAL_VISION_API_KEY', 'OFFICIAL_VISION_BASE_URL', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', ...officialRoutes]) {
    if (!process.env[key] && env[key]) process.env[key] = env[key]
  }

  const codex = localCodex()
  const localSessions = createSessionsHandler(codex.api.deleteWorkspace)
  return {
    define: {
      'import.meta.env.VITE_APP_BUILD_VERSION': JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA || env.VITE_APP_BUILD_VERSION || 'unknown'),
      'import.meta.env.VITE_APP_ENVIRONMENT': JSON.stringify(process.env.VERCEL_ENV || (command === 'serve' ? 'development' : 'production')),
    },
    cacheDir: `node_modules/.vite/${mode}-${patchHash.digest('hex').slice(0, 12)}`,
    plugins: [codex, localDevTools(), sampleAnnotationEditor(), react(), tailwindcss(), airjellyProxy(), officialApiDevMiddleware(), kimiApiDevMiddleware(), shareDevMiddleware(), sessionsDevMiddleware(localSessions), onboardingDevMiddleware(), vcslDevMiddleware(), syncAnimationHtml(), basicPitchModelAssets(), privacyDevMiddleware(), exploreEntry()],
    build: {
      // Manifest powers scripts/report-bundle-size.mjs (analyze:bundle) so the
      // entry-asset closure can be measured reproducibly. No runtime cost.
      manifest: true,
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'index.html'),
          presentation: resolve(__dirname, 'presentation.html'),
          privacy: resolve(__dirname, 'privacy.html'),
        },
      },
    },
  }
})
