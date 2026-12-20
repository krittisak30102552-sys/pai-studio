import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

type BuildEnvironment = {
  GITHUB_SHA?: string
  PAI_BUILD_SHA?: string
}

const buildEnvironment = (
  globalThis as typeof globalThis & {
    process?: {
      env?: BuildEnvironment
    }
  }
).process?.env

const rawBuildSha = (
  buildEnvironment?.PAI_BUILD_SHA ??
  buildEnvironment?.GITHUB_SHA ??
  ''
).trim()

const buildSha = /^[a-f0-9]{7,64}$/i.test(rawBuildSha)
  ? rawBuildSha.toLowerCase()
  : 'local'

const appVersion = '1.3.1'

export default defineConfig({
  plugins: [react()],
  base: '/pai-studio/',
  define: {
    __PAI_APP_VERSION__: JSON.stringify(appVersion),
    __PAI_BUILD_SHA__: JSON.stringify(buildSha),
  },
})
