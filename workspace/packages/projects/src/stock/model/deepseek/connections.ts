/*!
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Adapted from stock DSH 1f81c047fc48fa190a683e469daa699857e9afe8 packages/llm/llm-deepseek-api-key/src/index.ts and packages/llm/llm-deepseek-account/src/index.ts
*/
/** Credential-scoped native catalog policy over one immutable Projects configuration generation. */
import type { Context } from '@deepseek-ai/cordis'
import { APP_IDENTITY, LlmError, QUOTA_EXCEEDED_CODE, ACCOUNT_QUOTA_EXCEEDED_CODE, type LlmModelBadge } from '@deepseek-ai/dsh-llm'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import {
  catalogModelInfo, ModelListingCache, refuseListedModel, requestModelListing, resolveListedCatalog,
} from '@deepseek-ai/dsh-llm-deepseek'
import type { CatalogRefusal, ListingView, ModelListing } from '@deepseek-ai/dsh-llm-deepseek'
import type { ProjectsProviderSnapshot } from '../../host-ports.ts'
import { assertUsableApiKey } from '../adapters.ts'
import { resolveAdapterOptions as resolveApiKeyOptions, type Options as ApiKeyOptions } from './api-key-config.ts'
import { resolveAccountOptions, type AccountOptions } from './account-config.ts'
import { resolveAdapterOptions } from './config.ts'
import type { DeepSeekAdapterOptions, DeepSeekCatalogModel, DeepSeekConnectionOptions, DeepSeekRequestAuth } from './types.ts'

interface ProjectsDeepSeekConnection extends DeepSeekConnectionOptions {
  readonly offered: readonly DeepSeekCatalogModel[]
  readonly refusals: ReadonlyMap<string, CatalogRefusal>
  readonly badges: ReadonlyMap<string, LlmModelBadge>
}
type ConnectionHooks = Pick<DeepSeekAdapterOptions<ProjectsDeepSeekConnection>, 'options' | 'connect' | 'admit' | 'discoverModels' | 'resolveAuth'>

/**
 * Follow the same listing, fallback, override and admission rules as native rc.3.
 * The root services retain credential storage, token refresh and invalidation;
 * this graph owns only a credential-scoped listing cache and detached DTOs.
 * Catalog loads consume no model inference and are released with this graph.
 */
export function createDeepSeekConnectionHooks(ctx: Context, snapshot: ProjectsProviderSnapshot, isCurrent: () => boolean): ConnectionHooks {
  const configuration = structuredClone(snapshot.configuration)
  const environment = launchEnvironmentOf(ctx)
  const diagnostics = {
    now: () => Date.now(),
    info: (message: string) => ctx.logger.info(`[projects-${snapshot.family}] ${message}`),
    warn: (message: string) => ctx.logger.warn(`[projects-${snapshot.family}] ${message}`),
  }
  let reportedListing: ModelListing | undefined
  const catalogOf = (connection: DeepSeekConnectionOptions, view: ListingView | undefined, overrides = {}) => {
    if (view === undefined) return { ...connection, offered: connection.models, refusals: new Map<string, CatalogRefusal>(), badges: new Map<string, LlmModelBadge>() }
    const catalog = resolveListedCatalog({ listing: view.listing?.entries, supported: connection.models,
      overrides, routeMaxTokens: connection.maxTokens, clientVersion: APP_IDENTITY.version })
    if (view.listing !== reportedListing) {
      reportedListing = view.listing
      for (const problem of catalog.problems) diagnostics.warn(problem)
    }
    return { ...connection, models: catalog.resolution, offered: catalog.offered, refusals: catalog.refusals, badges: catalog.badges }
  }
  const admit = (connection: ProjectsDeepSeekConnection, model: string) => { refuseListedModel(model, connection.refusals.get(model)) }

  if (snapshot.family === 'deepseek-account') {
    const settings = resolveAccountOptions(configuration as AccountOptions, environment)
    const protocol = { ...settings.protocol, models: resolveAdapterOptions({}).models }
    const account = () => ctx.get('deepseekAccount')
    const resolveAuth = async (connection: DeepSeekConnectionOptions, endpoint = connection.baseURL): Promise<DeepSeekRequestAuth> => {
      const credential = await account()?.resolveRequestCredential(endpoint)
      if (credential === undefined) throw new LlmError('Sign in to DeepSeek to use the account provider. The request destination must allow account authentication.', 'ACCOUNT_SIGN_IN_REQUIRED')
      return {
        ...credential,
        onRequestError: async error => {
          if (credential.revoked.aborted) {
            return new LlmError(
              'The DeepSeek account signed out before this request finished. Sign in to DeepSeek to use the account provider.',
              'ACCOUNT_SIGN_IN_REQUIRED',
              { cause: error },
            )
          }
          if (!(error instanceof LlmError)) return error
          if (error.code === QUOTA_EXCEEDED_CODE) return new LlmError(error.message, ACCOUNT_QUOTA_EXCEEDED_CODE, { ...error.failure, cause: error })
          if (error.failure.status !== 401) return error
          const rejected = new LlmError(error.message, 'ACCOUNT_TOKEN_INVALID', { ...error.failure, cause: error })
          try { await credential.reject() } catch (_rejectionPersistenceFailed) { /* Inference failure remains authoritative. */ }
          return rejected
        },
      }
    }
    const listings = new ModelListingCache({ ...diagnostics, settings: () => isCurrent() ? settings.catalog : undefined,
      changed: () => ctx.emit('llm/models-updated', snapshot.route),
      credential: async url => account()?.resolveRequestCredential(url),
      load: (url, headers, signal) => requestModelListing(url, headers, signal) })
    ctx.effect(() => () => listings.dispose(), 'projects.deepseek-account-model-listing')
    const connectionOf = (view: ListingView) => catalogOf(protocol, view, settings.modelOverrides)
    return {
      options: () => connectionOf(listings.current()), connect: async signal => connectionOf(await listings.view(settings.catalog, signal)),
      admit, resolveAuth,
      discoverModels: async provider => {
        const view = await listings.view(settings.catalog)
        if (!view.authenticated) return []
        const { offered, badges } = connectionOf(view)
        return offered.map(model => catalogModelInfo(provider, model, badges.get(model.id)))
      },
    }
  }

  const connection = resolveApiKeyOptions(configuration as ApiKeyOptions, environment)
  const resolveApiKey = async (): Promise<string> => {
    const credentials = ctx.get('credentials')
    const hit = credentials === undefined ? environment.get(connection.apiKeyEnv) : await credentials.resolve(connection.apiKeyEnv)
    if (hit === undefined) throw new LlmError('Projects configured DeepSeek credential is unavailable', 'MISSING_CREDENTIAL')
    return assertUsableApiKey(hit.value, 'projects-llm-deepseek', connection.apiKeyEnv)
  }
  const presentApiKey = async () => {
    try { return await resolveApiKey() }
    catch (error) { if (error instanceof LlmError && error.code === 'MISSING_CREDENTIAL') return undefined; throw error }
  }
  const listings = new ModelListingCache({ ...diagnostics, settings: () => isCurrent() ? connection.listing : undefined,
    changed: () => ctx.emit('llm/models-updated', snapshot.route),
    credential: async () => {
      const apiKey = await presentApiKey()
      return apiKey === undefined ? undefined : { 'x-api-key': apiKey }
    },
    load: (url, headers, signal) => requestModelListing(url, headers, signal) })
  ctx.effect(() => () => listings.dispose(), 'projects.deepseek-api-key-model-listing')
  const connectionOf = (view?: ListingView) => catalogOf(connection, view)
  return {
    options: () => connectionOf(connection.listing === undefined ? undefined : listings.current()),
    connect: async signal => {
      if (connection.listing === undefined) return connectionOf()
      try { return connectionOf(await listings.view(connection.listing, signal)) }
      catch (error) { if (signal?.aborted) throw error; return connectionOf() }
    },
    admit,
    resolveAuth: async () => ({ headers: { 'x-api-key': await resolveApiKey() } }),
    discoverModels: async provider => {
      if (connection.listing === undefined) return await presentApiKey() === undefined ? [] : connection.models.map(model => catalogModelInfo(provider, model))
      const view = await listings.view(connection.listing)
      if (!view.authenticated) return []
      const { offered, badges } = connectionOf(view)
      return offered.map(model => catalogModelInfo(provider, model, badges.get(model.id)))
    },
  }
}
