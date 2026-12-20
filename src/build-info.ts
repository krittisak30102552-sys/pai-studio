declare const __PAI_APP_VERSION__: string
declare const __PAI_BUILD_SHA__: string

export const APP_VERSION =
  typeof __PAI_APP_VERSION__ !== 'undefined'
    ? __PAI_APP_VERSION__
    : 'unknown'

export const BUILD_SHA =
  typeof __PAI_BUILD_SHA__ !== 'undefined'
    ? __PAI_BUILD_SHA__
    : 'unknown'

export const BUILD_ID =
  BUILD_SHA === 'local' || BUILD_SHA === 'unknown'
    ? BUILD_SHA
    : BUILD_SHA.slice(0, 7)
