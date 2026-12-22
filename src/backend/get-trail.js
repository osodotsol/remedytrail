/**
 * The `getTrail` resolver body, with its transport and logger injected so the error path
 * (including what gets logged) can be unit-tested. src/index.js wires in the real Forge transport.
 *
 * Diagnostics policy:
 *  - Each Jira REST or Teamwork Graph failure is logged once, as sanitised JSON (see GraphDiagnostics in
 *    graph.js): operation, HTTP status, GraphQL message / code / path, request and trace IDs.
 *    Variables, response data, headers and tokens are never logged.
 *  - Every log line from one invocation carries the same `correlationId`.
 *  - The panel receives only the safe error shape { state, source, errorKind, retryable, requestId }.
 *    Its `requestId` is Jira's or Teamwork Graph's request ID when one exists, otherwise the
 *    correlation ID, so the ID a user reports always appears in the logs.
 *  - @forge/api's NeedsAuthenticationError is re-thrown untouched so Forge can prompt for consent.
 */
import { createGraphClient, GraphError, isPlatformAuthError, sanitizeText } from './graph.js';
import { createJiraClient, JiraError } from './jira.js';
import { loadClassifierConfig } from './classifier-config.js';
import { buildTrail, toErrorResult } from './trail.js';

/** Cap on detailed API-error log lines per invocation (evidence failures can repeat per action). */
export const MAX_GRAPH_ERROR_LOGS = 5;

/**
 * @param {{
 *   graphTransport: import('./graph.js').Transport,
 *   jiraTransport: import('./jira.js').JiraTransport,
 *   log?: (message: string, json: string) => void,
 *   newCorrelationId?: () => string,
 *   now?: () => Date,
 *   classifierConfigProvider?: (() => unknown | Promise<unknown>)|null,
 * }} deps
 *   `classifierConfigProvider` is the optional seam for a future, separately-approved saved
 *   configuration source. It is absent by default: no storage is read and the documented
 *   classification defaults are active. A failing provider yields safe defaults, never an error.
 */
export function createGetTrail({ graphTransport, jiraTransport, log = console.error, newCorrelationId = () => `rt-${globalThis.crypto.randomUUID()}`, now = () => new Date(), classifierConfigProvider = null }) {
  /** @param {{ context: any }} request */
  return async ({ context }) => {
    const cloudId = context?.cloudId;
    const issue = context?.extension?.issue;
    if (!cloudId || !issue?.id) {
      return { state: 'ERROR', errorKind: 'NO_CONTEXT', retryable: false, requestId: null };
    }

    const correlationId = newCorrelationId();
    let logged = 0;
    let suppressed = 0;
    /** @param {GraphError|JiraError} err */
    const onError = (err) => {
      if (logged >= MAX_GRAPH_ERROR_LOGS) {
        suppressed += 1;
        return;
      }
      logged += 1;
      const source = err instanceof JiraError ? 'JIRA' : 'TEAMWORK_GRAPH';
      log(source === 'JIRA' ? 'RemedyTrail jira error' : 'RemedyTrail graph error', JSON.stringify({ correlationId, source, kind: err.kind, ...(err.diagnostics ?? {}) }));
    };

    try {
      const clients = { jira: createJiraClient(jiraTransport, { onError }), graph: createGraphClient(graphTransport, { onError }) };
      // No provider -> no configuration source is consulted; defaults stay active.
      const loadedConfig = await loadClassifierConfig(classifierConfigProvider);
      const result = await buildTrail(clients, { cloudId: String(cloudId), issueId: String(issue.id), now: now(), config: loadedConfig.raw, configError: loadedConfig.error });
      if (suppressed > 0) log('RemedyTrail graph errors suppressed', JSON.stringify({ correlationId, suppressed }));
      return result;
    } catch (err) {
      if (isPlatformAuthError(err)) throw err; // let Forge show the user's consent prompt
      const result = toErrorResult(err);
      const requestId = result.requestId ?? correlationId;
      const e = /** @type {any} */ (err);
      log('RemedyTrail getTrail failed', JSON.stringify({
        correlationId,
        requestId,
        source: result.source,
        kind: result.errorKind,
        operation: e?.diagnostics?.operation ?? null,
        suppressedGraphErrors: suppressed,
        exception: err instanceof GraphError || err instanceof JiraError ? null : { name: sanitizeText(e?.name ?? typeof err, 64), message: sanitizeText(e?.message ?? err) },
      }));
      return { ...result, requestId };
    }
  };
}
