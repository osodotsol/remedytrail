/**
 * Read-only Jira REST client (v3), called as the current user.
 *
 * Endpoints (classic `read:jira-work` scope, per the Jira OpenAPI spec):
 *   GET  /rest/api/3/issue/{issueIdOrKey}?fields=...   the opened work item, its links and subtasks
 *   POST /rest/api/3/search/jql                         owner/due/dates for related items, plus children
 *   GET  /rest/api/3/field                              field ids, to find the PIR "Primary incident" field
 * All three need only `read:jira-work`. Attachment metadata, resolution and time spent are read
 * through the `fields` list of the same calls (no extra request, no attachment download).
 * Issue data is returned only when the user may browse it
 * (project permission + issue security level).
 *
 * The transport is injected (see src/index.js for the Forge implementation using
 * api.asUser().requestJira + route) so this module is unit-testable with fixtures.
 */
import { buildDiagnostics, isPlatformAuthError } from './graph.js';

/**
 * Evidence-coverage fields (M1.5), added to the existing requests so no extra call is made:
 * `resolution` (name as recorded), `attachment` (metadata only; contents are never downloaded and
 * URLs are dropped during normalisation) and `timespent` (total logged seconds). All are covered by
 * read:jira-work. See docs/EVIDENCE_MODEL.md.
 */
export const EVIDENCE_FIELDS = ['resolution', 'attachment', 'timespent'];
/** Fields requested for the opened work item (and linked incidents). */
export const ISSUE_FIELDS = ['summary', 'issuetype', 'status', 'assignee', 'duedate', 'created', 'resolutiondate', 'issuelinks', 'subtasks', ...EVIDENCE_FIELDS];
/** Fields requested for related work items (no links/subtasks: they are never traversed further). */
export const RELATED_FIELDS = ['summary', 'issuetype', 'status', 'assignee', 'duedate', 'created', 'resolutiondate', 'parent', ...EVIDENCE_FIELDS];

/** Page size and page cap for the related-items search: at most 100 related items per panel load. */
export const SEARCH_PAGE_SIZE = 50;
export const MAX_SEARCH_PAGES = 2;
/** JQL `id in (...)` list cap; keeps the query well under JQL clause limits. */
export const MAX_LINKED_IDS = 100;

/**
 * @typedef {'NOT_PERMITTED'|'MISSING_SCOPE'|'UNAUTHENTICATED'|'NOT_FOUND'|'RATE_LIMITED'|'BAD_REQUEST'|'HTTP'|'NO_DATA'|'TRANSPORT'} JiraErrorKind
 * @typedef {{ kind: 'getIssue', issueId: string, fields: string[] } | { kind: 'search', body: Record<string, unknown> } | { kind: 'fields' }} JiraRequest
 * @typedef {{ status: number, body: any, requestId?: string|null }} JiraResponse
 * @typedef {(req: JiraRequest) => Promise<JiraResponse>} JiraTransport
 */

export class JiraError extends Error {
  /**
   * @param {JiraErrorKind} kind
   * @param {string} message
   * @param {{ status?: number, requestId?: string, retryable?: boolean, diagnostics?: import('./graph.js').GraphDiagnostics }} [details]
   */
  constructor(kind, message, details = {}) {
    super(message);
    this.name = 'JiraError';
    this.source = 'JIRA';
    this.kind = kind;
    this.status = details.status;
    this.requestId = details.requestId;
    this.retryable = details.retryable ?? false;
    this.diagnostics = details.diagnostics;
  }
}

const NUMERIC_ID = /^\d+$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const FIELD_ID = /^[a-z][a-z0-9_]*$/i;

/** Jira error bodies: { errorMessages: string[], errors: { field: message } } or { message }. */
function jiraErrorList(/** @type {any} */ body) {
  const list = [];
  for (const m of Array.isArray(body?.errorMessages) ? body.errorMessages : []) list.push({ message: m });
  if (body?.errors && typeof body.errors === 'object') {
    for (const [field, m] of Object.entries(body.errors)) list.push({ message: `${field}: ${m}` });
  }
  if (typeof body?.message === 'string') list.push({ message: body.message });
  return list;
}

/**
 * @param {number} status
 * @param {any} body
 * @returns {{ kind: JiraErrorKind, retryable: boolean }}
 */
function classifyJiraStatus(status, body) {
  const text = jiraErrorList(body).map((e) => e.message).join(' ');
  // Forge/Jira answer a call made without the needed OAuth scope with 401/403 "scope does not match".
  if ((status === 401 || status === 403) && /scope/i.test(text)) return { kind: 'MISSING_SCOPE', retryable: false };
  if (status === 401) return { kind: 'UNAUTHENTICATED', retryable: false };
  if (status === 403) return { kind: 'NOT_PERMITTED', retryable: false };
  // Jira returns 404 both for a missing issue and for one the user may not browse.
  if (status === 404) return { kind: 'NOT_FOUND', retryable: false };
  if (status === 429) return { kind: 'RATE_LIMITED', retryable: true };
  if (status === 400) return { kind: 'BAD_REQUEST', retryable: false };
  return { kind: 'HTTP', retryable: status >= 500 };
}

/**
 * @param {JiraTransport} transport
 * @param {{ onError?: (err: JiraError) => void }} [options]
 */
export function createJiraClient(transport, options = {}) {
  /** @param {JiraError} err */
  function report(err) {
    try {
      options.onError?.(err);
    } catch {
      // Diagnostics must never change behaviour.
    }
    return err;
  }

  /**
   * @param {JiraRequest} req
   * @param {string} operation
   */
  async function send(req, operation) {
    /** @type {JiraResponse} */
    let res;
    try {
      res = await transport(req);
    } catch (err) {
      if (isPlatformAuthError(err)) throw err; // consent prompt handled by Forge
      throw report(new JiraError('TRANSPORT', `Jira request failed: ${/** @type {any} */ (err)?.message ?? err}`, {
        retryable: true,
        diagnostics: buildDiagnostics({ operation, exception: err }),
      }));
    }
    const requestId = res.requestId ?? undefined;
    if (res.status < 200 || res.status >= 300) {
      const { kind, retryable } = classifyJiraStatus(res.status, res.body);
      throw report(new JiraError(kind, `Jira returned HTTP ${res.status}`, {
        status: res.status,
        requestId,
        retryable,
        diagnostics: buildDiagnostics({ operation, status: res.status, requestId, errors: jiraErrorList(res.body) }),
      }));
    }
    if (res.body == null || typeof res.body !== 'object') {
      throw report(new JiraError('NO_DATA', 'Jira returned no data', {
        status: res.status,
        requestId,
        diagnostics: buildDiagnostics({ operation, status: res.status, requestId }),
      }));
    }
    return res.body;
  }

  /**
   * GET one work item. Defaults to the fields RemedyTrail needs for the opened issue; callers may
   * request other validated field ids (e.g. a custom field). Accepts a numeric id or an issue key.
   * @param {string} idOrKey
   * @param {readonly string[]} [fields]
   * @param {string} [operation] diagnostic operation name
   */
  async function getIssue(idOrKey, fields = ISSUE_FIELDS, operation = 'jira.getIssue') {
    const ref = String(idOrKey);
    if (!NUMERIC_ID.test(ref) && !ISSUE_KEY.test(ref)) throw new Error('A numeric Jira issue id or issue key is required');
    if (fields.length === 0 || !fields.every((f) => FIELD_ID.test(f))) throw new Error('Invalid Jira field list');
    return send({ kind: 'getIssue', issueId: ref, fields: [...fields] }, operation);
  }

  /**
   * GET /rest/api/3/field: id, name and schema type of every field the user can see. Used only to
   * locate the PIR fields by name (Primary incident, Investigation reason, Root cause, Workaround).
   * `schemaType` is Jira's own schema.type for the field (e.g. "textarea", "string", "any"), or
   * null when Jira does not report one. No field id is ever hard-coded.
   * @returns {Promise<{ id: string, name: string, custom: boolean, schemaType: string|null }[]>}
   */
  async function getFields() {
    const body = await send({ kind: 'fields' }, 'jira.getFields');
    if (!Array.isArray(body)) throw report(new JiraError('NO_DATA', 'Jira returned no field list', { diagnostics: buildDiagnostics({ operation: 'jira.getFields' }) }));
    return body
      .filter((f) => f && typeof f.id === 'string' && typeof f.name === 'string')
      .map((f) => ({ id: f.id, name: f.name, custom: Boolean(f.custom), schemaType: typeof f.schema?.type === 'string' ? f.schema.type : null }));
  }

  /**
   * Fetch details for the given related issue ids, plus children of `parentId`, in one bounded
   * JQL search. Ids are validated as numeric, so they cannot alter the JQL.
   * @param {{ parentId: string, ids: string[] }} input
   * @returns {Promise<{ issues: any[], truncated: boolean }>}
   */
  async function searchRelated({ parentId, ids }) {
    if (!NUMERIC_ID.test(String(parentId))) throw new Error('A numeric parent issue id is required');
    const safeIds = [...new Set(ids.map(String))].filter((id) => NUMERIC_ID.test(id)).slice(0, MAX_LINKED_IDS);
    const jql = safeIds.length > 0
      ? `parent = ${parentId} OR id in (${safeIds.join(',')}) ORDER BY created ASC`
      : `parent = ${parentId} ORDER BY created ASC`;
    /** @type {any[]} */
    const issues = [];
    /** @type {string|undefined} */
    let nextPageToken;
    for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
      const body = await send({
        kind: 'search',
        body: { jql, fields: RELATED_FIELDS, maxResults: SEARCH_PAGE_SIZE, ...(nextPageToken ? { nextPageToken } : {}) },
      }, 'jira.searchRelated');
      for (const issue of Array.isArray(body.issues) ? body.issues : []) issues.push(issue);
      if (body.isLast !== false || !body.nextPageToken || body.nextPageToken === nextPageToken) {
        return { issues, truncated: false };
      }
      nextPageToken = body.nextPageToken;
    }
    return { issues, truncated: true };
  }

  return { getIssue, getFields, searchRelated };
}
