/**
 * Small, transport-agnostic Teamwork Graph client.
 *
 * The transport is injected so the client can be unit-tested with fixtures.
 * In Forge it wraps `api.asUser().requestTeamworkGraph(...)` (see src/index.js).
 *
 * Why so defensive: Teamwork Graph reports most failures as HTTP 200 with an
 * `errors` array, and a missing scope produces *no error at all*: rows are
 * silently omitted. Callers must therefore never read "empty" as "nothing exists".
 */

export const MAX_PAGE_SIZE = 25; // documented cap for curated queries
export const DEFAULT_MAX_PAGES = 8; // safety cap: at most 200 rows per connection

/**
 * @typedef {'NOT_PERMITTED'|'RATE_LIMITED'|'OPERATION_NAME'|'UNAUTHENTICATED'|'GRAPHQL'|'HTTP'|'NO_DATA'|'TRANSPORT'} GraphErrorKind
 */

/**
 * Sanitised, log-safe description of one failed Teamwork Graph request. It never holds
 * variables, response data, headers or tokens: only the fields listed here, each one sanitised.
 * @typedef {{
 *   operation: string|null,
 *   status: number|null,
 *   requestId: string|null,
 *   traceId: string|null,
 *   partialData: boolean,
 *   errorCount: number,
 *   errors: Array<{ message: string, code: string|null, classification: string|null, path: Array<string|number>|null, locations: Array<{ line: number, column: number }>|null }>,
 *   exception: { name: string, message: string }|null,
 * }} GraphDiagnostics
 */

export class GraphError extends Error {
  /**
   * @param {GraphErrorKind} kind
   * @param {string} message
   * @param {{ requestId?: string, status?: number, retryable?: boolean, diagnostics?: GraphDiagnostics }} [details]
   */
  constructor(kind, message, details = {}) {
    super(message);
    this.name = 'GraphError';
    this.kind = kind;
    this.requestId = details.requestId;
    this.status = details.status;
    this.retryable = details.retryable ?? false;
    /** @type {GraphDiagnostics|undefined} */
    this.diagnostics = details.diagnostics;
  }
}

/**
 * @typedef {{ status: number, body: any, traceId?: string|null }} TransportResponse
 * @typedef {(query: string, variables: Record<string, unknown>, operationName: string) => Promise<TransportResponse>} Transport
 */

// ---------------------------------------------------------------------------
// Diagnostics: sanitised error details for logs only (never returned to the UI).
// ---------------------------------------------------------------------------

const MAX_DIAG_ERRORS = 5;
const MAX_MESSAGE_LENGTH = 300;
const MAX_TOKEN_LENGTH = 64;
const MAX_PATH_LENGTH = 10;

/**
 * Remove values that must never reach logs (credentials, ARIs, emails, UUIDs such as cloud
 * and account IDs, long opaque tokens such as cursors) and cap the length. GraphQL validation
 * and execution messages stay readable, because they name schema types and fields, not data.
 * @param {unknown} value
 * @param {number} [maxLength]
 */
export function sanitizeText(value, maxLength = MAX_MESSAGE_LENGTH) {
  const s = String(value ?? '')
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 <redacted>')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g, '<jwt>')
    .replace(/\bari:cloud:[^\s"'`,;)\]}]+/gi, '<ari>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b[0-9a-f]{24,}\b/gi, '<id>')
    .replace(/[A-Za-z0-9_+/=-]{40,}/g, '<redacted>')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > maxLength ? `${s.slice(0, maxLength)}…` : s;
}

/** @param {unknown} v */
const optionalToken = (v) => (v == null || v === '' ? null : sanitizeText(v, MAX_TOKEN_LENGTH));

/**
 * Correlation IDs (request/trace IDs) are kept verbatim so they can be matched with Atlassian,
 * but only if they look like an ID; anything else is dropped.
 * @param {unknown} v
 */
const safeId = (v) => (typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v) ? v : null);

/**
 * Sanitised summary of a GraphQL `errors` array: message, extensions code/classification,
 * path and locations only. Other `extensions` keys are dropped because they can carry data.
 * @param {any[]} errors
 */
export function summarizeGraphErrors(errors) {
  return errors.slice(0, MAX_DIAG_ERRORS).map((e) => {
    const ext = e?.extensions ?? {};
    return {
      message: sanitizeText(e?.message ?? ''),
      code: optionalToken(ext.code ?? ext.errorType ?? ext.statusCode),
      classification: optionalToken(ext.classification),
      path: Array.isArray(e?.path)
        ? e.path.slice(0, MAX_PATH_LENGTH).map((p) => (typeof p === 'number' ? p : sanitizeText(p, MAX_TOKEN_LENGTH)))
        : null,
      locations: Array.isArray(e?.locations)
        ? e.locations.slice(0, 3).map((l) => ({ line: Number(l?.line) || 0, column: Number(l?.column) || 0 }))
        : null,
    };
  });
}

/**
 * @param {{ operation?: string, status?: number, requestId?: string, traceId?: string|null, body?: any, errors?: any[], exception?: unknown }} input
 * @returns {GraphDiagnostics}
 */
export function buildDiagnostics({ operation, status, requestId, traceId, body, errors = [], exception }) {
  const ex = /** @type {any} */ (exception);
  return {
    operation: operation ?? null,
    status: typeof status === 'number' ? status : null,
    requestId: safeId(requestId),
    traceId: safeId(traceId),
    partialData: errors.length > 0 && body?.data != null,
    errorCount: errors.length,
    errors: summarizeGraphErrors(errors),
    exception: exception === undefined ? null : { name: sanitizeText(ex?.name ?? typeof exception, MAX_TOKEN_LENGTH), message: sanitizeText(ex?.message ?? exception) },
  };
}

/**
 * True for @forge/api's NeedsAuthenticationError (user consent required). Matched by name so this
 * module stays free of @forge/api imports. See node_modules/@forge/api/out/api/errors.js.
 * @param {unknown} err
 */
export function isPlatformAuthError(err) {
  return /** @type {any} */ (err)?.name === 'NEEDS_AUTHENTICATION_ERR';
}

/**
 * True when Teamwork Graph rejected the query *document* during GraphQL validation (for example
 * "Validation error (FieldsConflict) …"). Validation does not depend on variables, so the same
 * document will fail identically for every work item; callers may stop re-sending it. Deliberately
 * narrow: requires both the ValidationError classification and the validation message prefix, so
 * execution, permission or per-item errors never match.
 * @param {unknown} err
 */
export function isDocumentValidationError(err) {
  if (!(err instanceof GraphError)) return false;
  const errors = err.diagnostics?.errors ?? [];
  return errors.some((e) => e.classification === 'ValidationError' && /^Validation error \(/.test(e.message));
}

/**
 * Classify a GraphQL error array into a single GraphError.
 * Message matching is based on community-reported messages; anything unknown is
 * treated as a non-retryable GRAPHQL error.
 * @param {any[]} errors
 * @param {string|undefined} requestId
 * @param {number} status
 * @param {GraphDiagnostics} [diagnostics]
 */
export function classifyGraphErrors(errors, requestId, status, diagnostics) {
  const messages = errors.map((e) => String(e?.message ?? '')).join(' | ');
  const codes = errors.map((e) => String(e?.extensions?.errorType ?? e?.extensions?.code ?? e?.extensions?.classification ?? ''));
  const text = `${messages} ${codes.join(' ')}`;
  const details = { requestId, status, diagnostics };

  if (/operation name of the shape/i.test(text)) {
    return new GraphError('OPERATION_NAME', messages, details);
  }
  if (/RATE_LIMIT|rate limit|too many requests/i.test(text)) {
    return new GraphError('RATE_LIMITED', messages, { ...details, retryable: true });
  }
  if (/UNAUTHENTICATED/i.test(text)) {
    return new GraphError('UNAUTHENTICATED', messages, details);
  }
  if (/not permitted|forbidden|permission|unauthori[sz]ed|FORBIDDEN/i.test(text)) {
    return new GraphError('NOT_PERMITTED', messages, details);
  }
  return new GraphError('GRAPHQL', messages || 'Unknown Teamwork Graph error', details);
}

/**
 * @param {Transport} transport
 * @param {{ onError?: (err: GraphError) => void }} [options]
 *   onError is called once for every GraphError this client raises (before it is thrown),
 *   including evidence failures that buildTrail later absorbs. Use it for diagnostic logging.
 */
export function createGraphClient(transport, options = {}) {
  /**
   * @param {GraphError} err
   * @returns {GraphError}
   */
  function report(err) {
    try {
      options.onError?.(err);
    } catch {
      // Diagnostics must never change behaviour.
    }
    return err;
  }

  /**
   * Execute one GraphQL request and return `data`, throwing GraphError on any failure.
   * Partial data with errors is treated as a failure for this request: RemedyTrail
   * must not present incomplete results as complete.
   * @param {string} query
   * @param {Record<string, unknown>} variables
   * @param {string} operationName
   */
  async function execute(query, variables, operationName) {
    return (await request(query, variables, operationName)).data;
  }

  /**
   * Same as execute, but also returns the request's diagnostics (used by paginate so a
   * missing connection can still be traced to its request ID).
   * @param {string} query
   * @param {Record<string, unknown>} variables
   * @param {string} operationName
   * @returns {Promise<{ data: any, diagnostics: GraphDiagnostics }>}
   */
  async function request(query, variables, operationName) {
    /** @type {TransportResponse} */
    let res;
    try {
      res = await transport(query, variables, operationName);
    } catch (err) {
      // The Forge platform turns this into the user's "Allow access" consent prompt; it must propagate untouched.
      if (isPlatformAuthError(err)) throw err;
      throw report(new GraphError('TRANSPORT', `Teamwork Graph request failed: ${/** @type {Error} */ (err)?.message ?? err}`, {
        diagnostics: buildDiagnostics({ operation: operationName, exception: err }),
      }));
    }
    const body = res.body ?? {};
    const requestId = body?.extensions?.request_id ?? body?.extensions?.requestId;
    const status = res.status;
    const errors = Array.isArray(body.errors) ? body.errors : [];
    const diagnostics = buildDiagnostics({ operation: operationName, status, requestId, traceId: res.traceId, body, errors });

    if (errors.length > 0) {
      throw report(classifyGraphErrors(errors, requestId, status, diagnostics));
    }
    if (status === 401 || status === 403) {
      throw report(new GraphError('NOT_PERMITTED', `Teamwork Graph returned HTTP ${status}`, { requestId, status, diagnostics }));
    }
    if (status === 429) {
      throw report(new GraphError('RATE_LIMITED', 'Teamwork Graph rate limit reached', { requestId, status: 429, retryable: true, diagnostics }));
    }
    if (status < 200 || status >= 300) {
      throw report(new GraphError('HTTP', `Teamwork Graph returned HTTP ${status}`, { requestId, status, retryable: status >= 500, diagnostics }));
    }
    if (body.data == null) {
      throw report(new GraphError('NO_DATA', 'Teamwork Graph returned no data', { requestId, status, diagnostics }));
    }
    return { data: body.data, diagnostics };
  }

  /**
   * Follow a Relay connection until hasNextPage is false or maxPages is hit.
   * Note: a short page can still report hasNextPage=true, so we only stop on the flag.
   * @param {string} query
   * @param {string} operationName
   * @param {string} field root field name in `data`
   * @param {Record<string, unknown>} variables
   * @param {{ maxPages?: number }} [opts]
   * @returns {Promise<{ nodes: any[], truncated: boolean, pages: number }>}
   */
  async function paginate(query, operationName, field, variables, opts = {}) {
    const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;
    /** @type {any[]} */
    const nodes = [];
    /** @type {string|null} */
    let after = null;
    let pages = 0;
    while (pages < maxPages) {
      const { data, diagnostics } = await request(query, { ...variables, first: MAX_PAGE_SIZE, after }, operationName);
      pages += 1;
      const conn = data?.[field];
      if (!conn) {
        throw report(new GraphError('NO_DATA', `Teamwork Graph response has no "${field}" connection`, {
          requestId: diagnostics.requestId ?? undefined,
          status: diagnostics.status ?? undefined,
          diagnostics,
        }));
      }
      for (const edge of conn.edges ?? []) {
        if (edge?.node) nodes.push(edge.node);
      }
      const info = conn.pageInfo ?? {};
      if (!info.hasNextPage) return { nodes, truncated: false, pages };
      if (!info.endCursor || info.endCursor === after) {
        // Defensive: a cursor that does not advance would loop forever.
        return { nodes, truncated: true, pages };
      }
      after = info.endCursor;
    }
    return { nodes, truncated: true, pages };
  }

  return { execute, paginate };
}
