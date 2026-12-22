/**
 * SYNTHETIC TEST FIXTURES. NOT REAL JIRA DATA.
 *
 * Shapes follow the Jira Cloud REST v3 OpenAPI spec for GET /rest/api/3/issue/{id} and
 * POST /rest/api/3/search/jql (issuelinks with type.inward/outward + inwardIssue/outwardIssue,
 * subtasks, nextPageToken/isLast). They were NOT captured from a live site, so they prove our
 * handling logic, not live behaviour. Keys use the reserved prefix "FIXTURE-" and account ids
 * are obviously fake.
 *
 * Scenario: incident FIXTURE-0 (id 1000)
 *   FIXTURE-1 (1001) Priority action      linked: "FIXTURE-0 is blocked by FIXTURE-1"   overdue, open PR
 *   FIXTURE-2 (1002) Improvement action   linked twice: "relates to" + "is caused by"    done, merged PR + build + prod deploy
 *   FIXTURE-3 (1003) Corrective action    subtask                                         to do, no owner, no evidence
 *   FIXTURE-4 (1004) Corrective action    child (found only by JQL parent = 1000)         in progress, owned, due later
 *   FIXTURE-9 (2001) Bug                  linked: "FIXTURE-0 relates to FIXTURE-9"         NOT a corrective action
 */

const status = (/** @type {string} */ name, /** @type {string} */ key) => ({ name, statusCategory: { key, name: { new: 'To Do', indeterminate: 'In Progress', done: 'Done' }[key] } });
const type = (/** @type {string} */ name, subtask = false) => ({ name, subtask });

/** Abbreviated issue as embedded in issuelinks / subtasks (no assignee, no dates). */
const brief = (/** @type {string} */ id, /** @type {string} */ key, /** @type {Record<string, any>} */ fields) => ({ id, key, self: `https://example.invalid/rest/api/3/issue/${id}`, fields });

/** @type {Record<string, any>} */
export const FULL = {
  '1001': { id: '1001', key: 'FIXTURE-1', fields: { summary: 'Add connection-pool saturation alert', issuetype: type('Priority action'), status: status('In Progress', 'indeterminate'), assignee: { accountId: 'fixture-account-1', displayName: 'Fixture Owner One' }, duedate: '2026-12-01', created: '2026-11-20T09:00:00.000+0000', resolutiondate: null } },
  '1002': { id: '1002', key: 'FIXTURE-2', fields: { summary: 'Raise pool size limit', issuetype: type('Improvement action'), status: status('Done', 'done'), assignee: { accountId: 'fixture-account-2', displayName: 'Fixture Owner Two' }, duedate: '2026-11-20', created: '2026-11-10T09:00:00.000+0000', resolutiondate: '2026-11-18T12:00:00.000+0000' } },
  '1003': { id: '1003', key: 'FIXTURE-3', fields: { summary: 'Document failover runbook', issuetype: type('Corrective action', true), status: status('To Do', 'new'), assignee: null, duedate: null, created: '2026-12-01T09:00:00.000+0000', resolutiondate: null, parent: { id: '1000', key: 'FIXTURE-0' } } },
  '1004': { id: '1004', key: 'FIXTURE-4', fields: { summary: 'Add pool metrics dashboard', issuetype: type('Corrective action'), status: status('In Review', 'indeterminate'), assignee: { accountId: 'fixture-account-1', displayName: 'Fixture Owner One' }, duedate: '2027-01-15', created: '2026-12-05T09:00:00.000+0000', resolutiondate: null, parent: { id: '1000', key: 'FIXTURE-0' } } },
  '2001': { id: '2001', key: 'FIXTURE-9', fields: { summary: 'Unrelated UI bug', issuetype: type('Bug'), status: status('Open', 'new'), assignee: null, duedate: null, created: '2026-12-02T09:00:00.000+0000', resolutiondate: null } },
};

const briefOf = (/** @type {string} */ id) => brief(id, FULL[id].key, { summary: FULL[id].fields.summary, status: FULL[id].fields.status, issuetype: FULL[id].fields.issuetype, priority: { name: 'Medium' } });

export const INCIDENT = {
  id: '1000',
  key: 'FIXTURE-0',
  fields: {
    summary: 'Checkout outage: connection pool exhausted',
    issuetype: type('Incident'),
    status: status('Post-incident review', 'indeterminate'),
    assignee: { accountId: 'fixture-account-3', displayName: 'Fixture Incident Lead' },
    duedate: null,
    created: '2026-11-15T03:10:00.000+0000',
    resolutiondate: null,
    issuelinks: [
      { id: 'l1', type: { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: briefOf('1001') },
      { id: 'l2', type: { id: '2', name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: briefOf('1002') },
      { id: 'l3', type: { id: '3', name: 'Problem/Incident', inward: 'is caused by', outward: 'causes' }, inwardIssue: briefOf('1002') },
      { id: 'l4', type: { id: '2', name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: briefOf('2001') },
      // A link back to the incident itself must be ignored.
      { id: 'l5', type: { id: '2', name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: brief('1000', 'FIXTURE-0', {}) },
    ],
    subtasks: [briefOf('1003')],
  },
};

/** What `parent = 1000 OR id in (...)` returns for the scenario: every related item + the child. */
export const SEARCH_ALL = Object.values(FULL);

const relates = { id: '2', name: 'Relates', inward: 'relates to', outward: 'relates to' };
const blocks = { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' };

/*
 * PIR scenario (SYNTHETIC; modelled on the live SECOPS-157 -> SECOPS-151 shape, not captured from it)
 *   FIXTURE-50 (5000) Post-incident review
 *     relates to     FIXTURE-0  (1000) Incident   -> eligible candidate (Relates)
 *     is blocked by  FIXTURE-60 (6000) Incident   -> NOT eligible by default (Blocks is not an incident relationship)
 *     relates to     FIXTURE-2  (1002)            -> direct, and also reachable through FIXTURE-0 (duplicate)
 *   FIXTURE-0 as seen from the PIR also links back to FIXTURE-50 (cycle) and to itself (self-link).
 *   One hop from FIXTURE-0 with default rules (subtasks + Relates):
 *     FIXTURE-3 (1003) subtask, FIXTURE-2 (1002) relates, FIXTURE-9 (2001) relates
 *     FIXTURE-1 (1001) "is blocked by" is skipped: Blocks is not a configured hop relationship.
 */
FULL['1000'] = { id: '1000', key: 'FIXTURE-0', fields: { summary: INCIDENT.fields.summary, issuetype: type('Incident'), status: status('Resolved', 'done'), assignee: null, duedate: null, created: INCIDENT.fields.created, resolutiondate: '2026-11-16T03:10:00.000+0000' } };
FULL['6000'] = { id: '6000', key: 'FIXTURE-60', fields: { summary: 'Older cache incident', issuetype: type('Incident'), status: status('Resolved', 'done'), assignee: null, duedate: null, created: '2026-10-01T09:00:00.000+0000', resolutiondate: '2026-10-02T09:00:00.000+0000' } };

export const PIR = {
  id: '5000',
  key: 'FIXTURE-50',
  fields: {
    summary: 'PIR: checkout outage',
    issuetype: type('Post-incident review'),
    status: status('In Progress', 'indeterminate'),
    assignee: null, duedate: null, created: '2026-11-17T09:00:00.000+0000', resolutiondate: null,
    issuelinks: [
      { id: 'p1', type: relates, outwardIssue: briefOf('1000') },
      { id: 'p2', type: blocks, inwardIssue: briefOf('6000') },
      { id: 'p3', type: relates, outwardIssue: briefOf('1002') },
    ],
    subtasks: [],
  },
};

/** The incident as fetched during the hop: INCIDENT plus a link back to the PIR (cycle). */
export const INCIDENT_FROM_PIR = {
  ...INCIDENT,
  fields: { ...INCIDENT.fields, issuelinks: [...INCIDENT.fields.issuelinks, { id: 'l6', type: relates, inwardIssue: brief('5000', 'FIXTURE-50', { summary: 'PIR', issuetype: type('Post-incident review'), status: status('In Progress', 'indeterminate') }) }] },
};

export const PRIMARY_FIELD = { id: 'customfield_10050', name: 'Primary incident', custom: true, schema: { type: 'any' } };

/**
 * SYNTHETIC placeholders for the three text PIR fields. The ids and schema types are NOT captured
 * from a live site; RemedyTrail locates these fields by name at runtime, never by id.
 */
export const PIR_TEXT_FIELDS = [
  { id: 'customfield_10061', name: 'Investigation reason', custom: true, schema: { type: 'textarea' } },
  { id: 'customfield_10062', name: 'Root cause', custom: true, schema: { type: 'textarea' } },
  { id: 'customfield_10063', name: 'Workaround', custom: true, schema: { type: 'textarea' } },
];
/** All four PIR field definitions, for the GET /field fixture. */
export const PIR_FIELDS = [PRIMARY_FIELD, ...PIR_TEXT_FIELDS];
/** Synthetic field ids, by role, for building `fieldValues` maps in tests. */
export const PIR_FIELD_IDS = { primaryIncident: PRIMARY_FIELD.id, investigationReason: 'customfield_10061', rootCause: 'customfield_10062', workaround: 'customfield_10063' };

const STANDARD_FIELDS = [{ id: 'summary', name: 'Summary', custom: false }, { id: 'customfield_10001', name: 'Team', custom: true }];

/** Search that honours `parent = X` and `id in (...)` in our JQL, over FULL. */
function catalogSearch(/** @type {any} */ body) {
  const jql = String(body?.jql ?? '');
  const parent = /parent = (\d+)/.exec(jql)?.[1];
  const ids = new Set((/id in \(([\d,]+)\)/.exec(jql)?.[1] ?? '').split(',').filter(Boolean));
  const issues = Object.values(FULL).filter((i) => ids.has(i.id) || (parent && String(/** @type {any} */ (i.fields).parent?.id ?? '') === parent));
  return { status: 200, body: { issues, isLast: true }, requestId: 'jira-req-search' };
}

/**
 * Fake Jira transport. Records every call. `override` may return a response or an Error to throw.
 *  - first plain getIssue -> `issue` (the opened issue, default INCIDENT)
 *  - later getIssue -> `issues[idOrKey]` (default: FIXTURE-0 -> INCIDENT_FROM_PIR)
 *  - getIssue for custom fields -> one key per requested id: `fieldValues[id]` when given
 *    (a value of `undefined` omits the key, simulating a field not returned to this user),
 *    otherwise `primaryIncidentValue ?? null`
 *  - fields -> STANDARD_FIELDS + `fields`
 * @param {{ issue?: any, issues?: Record<string, any>, fields?: any[], primaryIncidentValue?: unknown, fieldValues?: Record<string, unknown>, search?: any[] | ((body: any, call: number) => any), override?: (req: any, call: number) => any }} [opts]
 */
export function fakeJiraTransport(opts = {}) {
  /** @type {any[]} */
  const calls = [];
  let rootServed = false;
  const issues = opts.issues ?? { '1000': INCIDENT_FROM_PIR, 'FIXTURE-0': INCIDENT_FROM_PIR, '6000': { ...FULL['6000'], fields: { ...FULL['6000'].fields, issuelinks: [], subtasks: [] } } };
  /** @type {import('../../src/backend/jira.js').JiraTransport} */
  const transport = async (req) => {
    calls.push(req);
    const o = opts.override?.(req, calls.length);
    if (o instanceof Error) throw o;
    if (o) return o;
    if (req.kind === 'fields') return { status: 200, body: [...STANDARD_FIELDS, ...(opts.fields ?? [])], requestId: 'jira-req-fields' };
    if (req.kind === 'getIssue') {
      const custom = req.fields.filter((f) => f.startsWith('customfield_'));
      if (custom.length > 0) {
        const fields = {};
        for (const f of custom) {
          if (opts.fieldValues && Object.prototype.hasOwnProperty.call(opts.fieldValues, f)) {
            if (opts.fieldValues[f] !== undefined) fields[f] = opts.fieldValues[f];
          } else {
            fields[f] = opts.primaryIncidentValue ?? null;
          }
        }
        return { status: 200, body: { id: req.issueId, fields }, requestId: 'jira-req-field' };
      }
      if (!rootServed) {
        rootServed = true;
        return { status: 200, body: opts.issue ?? INCIDENT, requestId: 'jira-req-issue' };
      }
      const hit = issues[req.issueId];
      if (hit instanceof Error) throw hit;
      if (hit?.status) return hit;
      if (hit) return { status: 200, body: hit, requestId: 'jira-req-incident' };
      return { status: 404, body: { errorMessages: ['Issue does not exist or you do not have permission to see it.'] }, requestId: 'jira-req-404' };
    }
    const search = opts.search ?? catalogSearch;
    if (typeof search === 'function') return search(req.body, calls.length);
    return { status: 200, body: { issues: search, isLast: true }, requestId: 'jira-req-search' };
  };
  return { transport, calls };
}
