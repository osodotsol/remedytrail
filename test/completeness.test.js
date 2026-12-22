// M1.2 PIR completeness tests over SYNTHETIC Jira fixtures (see test/fixtures/synthetic-jira.js).
// They prove RemedyTrail's handling logic, not live behaviour. Field ids/types in the fixtures are
// placeholders: RemedyTrail locates the fields by name at runtime, never by a hard-coded id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient } from '../src/backend/graph.js';
import { createJiraClient } from '../src/backend/jira.js';
import { createGetTrail } from '../src/backend/get-trail.js';
import { buildTrail } from '../src/backend/trail.js';
import {
  DEFAULT_COMPLETENESS_CONFIG, MAX_VALUE_CHARS, describeFieldValue, findCompletenessFieldIds,
} from '../src/backend/completeness.js';
import { DEFAULT_DISCOVERY_CONFIG } from '../src/backend/discovery.js';
import {
  COMPLETENESS_CAVEAT, COMPLETENESS_HEALTH_UI, COMPLETENESS_STATE_UI, completenessFieldView, completenessHealthView,
} from '../src/frontend/present.js';
import { CLOUD_ID, fakeTransport } from './fixtures/synthetic-graph.js';
import { INCIDENT, PIR, PIR_FIELDS, PIR_FIELD_IDS, PRIMARY_FIELD, fakeJiraTransport } from './fixtures/synthetic-jira.js';

const NOW = new Date('2026-12-20T10:00:00Z');
const ID = PIR_FIELD_IDS;

/** @param {Record<string, unknown>} [overrides] */
const documented = (overrides = {}) => ({
  [ID.investigationReason]: 'Alert fired at 03:10 after a config change; pool exhausted within minutes.',
  [ID.rootCause]: 'Connection pool size too small for peak load.',
  [ID.workaround]: 'Restart the service and raise the pool size.',
  [ID.primaryIncident]: { id: '1000', key: 'FIXTURE-0' },
  ...overrides,
});

/** @param {{ fieldValues?: Record<string, unknown>, fields?: any[], override?: any, issue?: any }} [opts] */
async function run(opts = {}) {
  const { fieldValues, fields = PIR_FIELDS, issue = PIR, override } = opts;
  const j = fakeJiraTransport({ issue, fields, fieldValues, search: [], override });
  const g = fakeTransport();
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(g.transport) };
  const t = /** @type {any} */ (await buildTrail(clients, { cloudId: CLOUD_ID, issueId: PIR.id, now: NOW }));
  return { t, jiraCalls: j.calls };
}
const field = (/** @type {any} */ t, /** @type {string} */ key) => t.completeness.fields.find((/** @type {any} */ f) => f.key === key);
const states = (/** @type {any} */ t) => Object.fromEntries(t.completeness.fields.map((/** @type {any} */ f) => [f.key, f.state]));

// --- backend: locating fields by name (no invented ids) ------------------------------------

test('findCompletenessFieldIds locates custom fields by name, in configured order, with Jira schema type', () => {
  const found = findCompletenessFieldIds([
    { id: 'summary', name: 'Root cause', schemaType: 'string' }, // standard field: not these custom fields
    { id: 'customfield_900', name: '  ROOT CAUSE ', schemaType: 'textarea' },
    { id: 'customfield_901', name: '[System] Workaround', schemaType: 'any' },
    { id: 'customfield_902', name: 'Investigation reason', schemaType: null },
    { id: 'customfield_903', name: 'Unrelated', schemaType: 'string' },
  ]);
  assert.deepEqual(found, [
    { key: 'investigationReason', label: 'Investigation reason', id: 'customfield_902', name: 'Investigation reason', type: null },
    { key: 'rootCause', label: 'Root cause', id: 'customfield_900', name: '  ROOT CAUSE ', type: 'textarea' },
    { key: 'workaround', label: 'Workaround', id: 'customfield_901', name: '[System] Workaround', type: 'any' },
  ]);
  assert.deepEqual(findCompletenessFieldIds([]), []);
});

test('describeFieldValue: explicit empties vs populated values, ADF, arrays and truncation', () => {
  for (const empty of [null, undefined, '', '   ', [], {}]) {
    assert.deepEqual(describeFieldValue(empty), { empty: true, text: null, truncated: false }, JSON.stringify(empty));
  }
  assert.deepEqual(describeFieldValue('  Pool too small  '), { empty: false, text: 'Pool too small', truncated: false });
  assert.equal(describeFieldValue(42).text, '42');
  assert.equal(describeFieldValue({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Root' }, { type: 'text', text: 'cause' }] }] }).text, 'Root cause');
  assert.equal(describeFieldValue([{ value: 'A' }, { value: 'B' }]).text, 'A, B');
  assert.equal(describeFieldValue({ name: 'High' }).text, 'High');
  assert.equal(describeFieldValue({ weird: true }).text, 'Structured value recorded');
  const long = describeFieldValue('x'.repeat(MAX_VALUE_CHARS + 50));
  assert.equal(long.truncated, true);
  assert.equal((long.text ?? '').length, MAX_VALUE_CHARS);
  assert.ok((long.text ?? '').endsWith('…'));
});

// --- backend: the four fields, states and health -------------------------------------------

test('all four fields populated: documentation complete; workflow status reported separately', async () => {
  const { t } = await run({ fieldValues: documented() });
  assert.equal(t.completeness.applies, true);
  assert.equal(t.completeness.health, 'COMPLETE');
  assert.equal(t.completeness.workflowOpen, true); // Jira status is In Progress
  assert.deepEqual(t.completeness.missing, []);
  assert.deepEqual(t.completeness.unverified, []);
  assert.deepEqual(t.completeness.fields.map((/** @type {any} */ f) => [f.key, f.state, f.fieldId, f.fieldType, f.value]), [
    ['investigationReason', 'DOCUMENTED', 'customfield_10061', 'textarea', 'Alert fired at 03:10 after a config change; pool exhausted within minutes.'],
    ['rootCause', 'DOCUMENTED', 'customfield_10062', 'textarea', 'Connection pool size too small for peak load.'],
    ['workaround', 'DOCUMENTED', 'customfield_10063', 'textarea', 'Restart the service and raise the pool size.'],
    ['primaryIncident', 'DOCUMENTED', 'customfield_10050', 'any', 'FIXTURE-0'],
  ]);
  assert.deepEqual(t.completeness.candidateIncidents, []);
});

test('all four fields explicitly empty: "Not documented", needs attention, never described as unavailable', async () => {
  const { t } = await run({ fieldValues: documented({ [ID.investigationReason]: null, [ID.rootCause]: '', [ID.workaround]: null, [ID.primaryIncident]: null }) });
  assert.equal(t.completeness.health, 'NEEDS_ATTENTION');
  assert.deepEqual(states(t), { investigationReason: 'EMPTY', rootCause: 'EMPTY', workaround: 'EMPTY', primaryIncident: 'EMPTY' });
  assert.deepEqual(t.completeness.missing, ['investigationReason', 'rootCause', 'workaround', 'primaryIncident']);
  assert.deepEqual(t.completeness.unverified, []);
  for (const f of t.completeness.fields) {
    assert.equal(f.value, null);
    assert.equal(completenessFieldView(f).valueText, 'Not documented');
  }
  const view = completenessHealthView(t.completeness);
  assert.equal(view.label, 'Needs attention');
  assert.match(view.explanation, /^Not documented: Investigation reason, Root cause, Workaround, Primary incident\./);
  assert.match(view.explanation, /Jira still shows this review as open\./);
});

test('partially completed review: only the empty fields are missing', async () => {
  const { t } = await run({ fieldValues: documented({ [ID.investigationReason]: null, [ID.primaryIncident]: null }) });
  assert.equal(t.completeness.health, 'NEEDS_ATTENTION');
  assert.deepEqual(t.completeness.missing, ['investigationReason', 'primaryIncident']);
  assert.deepEqual(states(t), { investigationReason: 'EMPTY', rootCause: 'DOCUMENTED', workaround: 'DOCUMENTED', primaryIncident: 'EMPTY' });
  const view = completenessHealthView(t.completeness);
  assert.match(view.explanation, /Not documented: Investigation reason, Primary incident\./);
});

test('missing field (not configured on the site): NOT_CONFIGURED, distinct from empty', async () => {
  const { t } = await run({ fields: [PRIMARY_FIELD], fieldValues: { [ID.primaryIncident]: { key: 'FIXTURE-0' } } });
  assert.deepEqual(states(t), { investigationReason: 'NOT_CONFIGURED', rootCause: 'NOT_CONFIGURED', workaround: 'NOT_CONFIGURED', primaryIncident: 'DOCUMENTED' });
  assert.equal(t.completeness.health, 'UNVERIFIED');
  assert.deepEqual(t.completeness.missing, []); // not configured is NOT reported as missing
  assert.deepEqual(t.completeness.unverified, ['investigationReason', 'rootCause', 'workaround']);
  const f = field(t, 'rootCause');
  assert.equal(f.fieldId, null);
  assert.equal(completenessFieldView(f).statusLabel, 'Not configured');
  assert.equal(completenessFieldView(f).valueText, 'Field not configured on this site');
  assert.match(completenessHealthView(t.completeness).explanation, /Could not verify: Investigation reason, Root cause, Workaround\./);
});

test('inaccessible field (located but not returned for this user): INACCESSIBLE, never empty', async () => {
  // fieldValues[id] === undefined makes the fake Jira omit the key from the response.
  const { t } = await run({ fieldValues: documented({ [ID.rootCause]: undefined }) });
  assert.equal(field(t, 'rootCause').state, 'INACCESSIBLE');
  assert.equal(t.completeness.health, 'UNVERIFIED');
  assert.deepEqual(t.completeness.missing, []);
  assert.deepEqual(t.completeness.unverified, ['rootCause']);
  const v = completenessFieldView(field(t, 'rootCause'));
  assert.equal(v.statusLabel, 'Not accessible');
  assert.match(v.explanation ?? '', /not the same as empty/);
});

test('API failure reading field values: all located fields UNAVAILABLE (not empty, not missing)', async () => {
  const { t } = await run({
    fieldValues: documented(),
    override: (/** @type {any} */ req) => (req.kind === 'getIssue' && req.fields.length > 0 && req.fields.every((/** @type {string} */ f) => f.startsWith('customfield_')) ? { status: 503, body: null } : null),
  });
  assert.deepEqual(states(t), { investigationReason: 'UNAVAILABLE', rootCause: 'UNAVAILABLE', workaround: 'UNAVAILABLE', primaryIncident: 'UNAVAILABLE' });
  assert.equal(t.completeness.health, 'UNVERIFIED');
  assert.deepEqual(t.completeness.missing, []);
  assert.deepEqual(t.completeness.unverified, ['investigationReason', 'rootCause', 'workaround', 'primaryIncident']);
  const v = completenessFieldView(field(t, 'workaround'));
  assert.equal(v.statusLabel, 'Unavailable');
  assert.match(v.explanation ?? '', /not the same as empty/);
  // Discovery still reports its own failure as UNAVAILABLE, never as empty.
  assert.equal(t.discovery.primaryField.state, 'UNAVAILABLE');
});

test('API failure reading field metadata: all four UNAVAILABLE, never NOT_CONFIGURED', async () => {
  const { t } = await run({
    fieldValues: documented(),
    override: (/** @type {any} */ req) => (req.kind === 'fields' ? { status: 503, body: null } : null),
  });
  assert.deepEqual(states(t), { investigationReason: 'UNAVAILABLE', rootCause: 'UNAVAILABLE', workaround: 'UNAVAILABLE', primaryIncident: 'UNAVAILABLE' });
  assert.equal(t.completeness.health, 'UNVERIFIED');
  assert.equal(t.discovery.primaryField.state, 'UNAVAILABLE');
});

test('explicit no-workaround value is documented, not missing', async () => {
  for (const value of ['None', 'No workaround', 'N/A', 'None.']) {
    const { t } = await run({ fieldValues: documented({ [ID.workaround]: value }) });
    const f = field(t, 'workaround');
    assert.equal(f.state, 'DOCUMENTED', value);
    assert.equal(f.value, value);
    assert.equal(t.completeness.health, 'COMPLETE');
    assert.deepEqual(t.completeness.missing, []);
    const v = completenessFieldView(f);
    assert.equal(v.statusLabel, 'Complete');
    assert.equal(v.valueText, value);
    assert.equal(v.explanation, 'Recorded as having no workaround.');
  }
  // A real workaround text gets no such note.
  assert.equal(completenessFieldView(field(await run({ fieldValues: documented() }).then((r) => r.t), 'workaround')).explanation, null);
});

test('Jira Done with incomplete documentation: Needs attention (health independent of workflow status)', async () => {
  const done = { ...PIR, fields: { ...PIR.fields, status: { name: 'Done', statusCategory: { key: 'done', name: 'Done' } }, resolutiondate: '2026-12-19T10:00:00.000+0000' } };
  const { t } = await run({ issue: done, fieldValues: documented({ [ID.rootCause]: null }) });
  assert.equal(t.incident.statusCategory, 'done');
  assert.equal(t.completeness.workflowOpen, false);
  assert.equal(t.completeness.health, 'NEEDS_ATTENTION');
  assert.deepEqual(t.completeness.missing, ['rootCause']);
  const view = completenessHealthView(t.completeness);
  assert.equal(view.label, 'Needs attention');
  assert.equal(view.appearance, COMPLETENESS_HEALTH_UI.NEEDS_ATTENTION.appearance);
  assert.match(view.explanation, /Jira shows this review as done, but its documentation is incomplete\./);
});

test('Jira Open with complete documentation: "Documentation complete, workflow still open"', async () => {
  const open = { ...PIR, fields: { ...PIR.fields, status: { name: 'Open', statusCategory: { key: 'new', name: 'To Do' } } } };
  const { t } = await run({ issue: open, fieldValues: documented() });
  assert.equal(t.completeness.health, 'COMPLETE');
  assert.equal(t.completeness.workflowOpen, true);
  const view = completenessHealthView(t.completeness);
  assert.equal(view.label, 'Documentation complete, workflow still open');
  assert.equal(view.appearance, 'inprogress');
  assert.match(view.explanation, /All four review fields are documented, but Jira still shows this review as open\./);

  const done = { ...PIR, fields: { ...PIR.fields, status: { name: 'Done', statusCategory: { key: 'done', name: 'Done' } }, resolutiondate: '2026-12-19T10:00:00.000+0000' } };
  const complete = await run({ issue: done, fieldValues: documented() });
  assert.equal(complete.t.completeness.health, 'COMPLETE');
  assert.equal(complete.t.completeness.workflowOpen, false);
  assert.equal(completenessHealthView(complete.t.completeness).label, 'Documentation complete');
});

test('candidate incident is never shown as an authoritative Primary incident; a field value is', async () => {
  // Primary incident explicitly empty; discovery finds the linked candidate FIXTURE-0 ("relates to").
  const candidate = await run({ fieldValues: documented({ [ID.primaryIncident]: null }) });
  const t = candidate.t;
  assert.equal(t.discovery.basis, 'LINKED_CANDIDATE');
  assert.equal(field(t, 'primaryIncident').state, 'EMPTY');
  assert.equal(field(t, 'primaryIncident').value, null);
  assert.deepEqual(field(t, 'primaryIncident').candidates, [{ key: 'FIXTURE-0', label: 'relates to' }]);
  assert.deepEqual(t.completeness.candidateIncidents, [{ key: 'FIXTURE-0', label: 'relates to' }]);
  const v = completenessFieldView(field(t, 'primaryIncident'));
  assert.equal(v.valueText, 'Not documented');
  assert.equal(v.explanation, 'FIXTURE-0 ("relates to") is linked as a candidate incident, not selected in the Primary incident field.');
  assert.equal(t.completeness.health, 'NEEDS_ATTENTION');

  // Authoritative: the Primary incident field itself is populated.
  const authoritative = await run({ fieldValues: documented() });
  assert.equal(authoritative.t.discovery.basis, 'PRIMARY_INCIDENT_FIELD');
  assert.equal(field(authoritative.t, 'primaryIncident').state, 'DOCUMENTED');
  assert.equal(field(authoritative.t, 'primaryIncident').value, 'FIXTURE-0');
  assert.deepEqual(field(authoritative.t, 'primaryIncident').candidates, []);
  assert.equal(completenessFieldView(field(authoritative.t, 'primaryIncident')).explanation, null);
});

// --- call budget and non-PIR behaviour -----------------------------------------------------

test('PIR panel load shares one GET /field and one PIR field-value GET between discovery and completeness', async () => {
  const { jiraCalls } = await run({ fieldValues: documented() });
  const kinds = jiraCalls.map((/** @type {any} */ c) => c.kind);
  assert.equal(kinds.filter((k) => k === 'fields').length, 1, 'field metadata fetched once');
  const valueCalls = jiraCalls.filter((/** @type {any} */ c) => c.kind === 'getIssue' && c.fields.every((/** @type {string} */ f) => f.startsWith('customfield_')));
  assert.equal(valueCalls.length, 1, 'one GET issue for all PIR fields');
  assert.deepEqual(valueCalls[0].fields.slice().sort(), Object.values(ID).slice().sort());
  // Root issue, field list, PIR field values, one incident hop, one search.
  assert.deepEqual(kinds, ['getIssue', 'fields', 'getIssue', 'getIssue', 'search']);
  assert.ok(jiraCalls.every((/** @type {any} */ c) => ['getIssue', 'fields', 'search'].includes(c.kind)), 'read-only');
});

test('non-PIR work item: completeness does not apply and makes no extra Jira calls', async () => {
  const j = fakeJiraTransport({ issue: INCIDENT });
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(fakeTransport().transport) };
  const t = /** @type {any} */ (await buildTrail(clients, { cloudId: CLOUD_ID, issueId: INCIDENT.id, now: NOW }));
  assert.deepEqual(t.completeness, { applies: false, health: null, workflowOpen: true, fields: [], missing: [], unverified: [], candidateIncidents: [] });
  assert.deepEqual(j.calls.map((c) => c.kind), ['getIssue', 'search']);
});

// --- privacy: field values are shown, never logged or put in warnings ----------------------

test('field values are never written to logs or warnings', async () => {
  const SECRET = 'SENSITIVE-FIELD-VALUE-MARKER';
  const values = documented({ [ID.rootCause]: `Person ${SECRET} was paged at 03:12.` });
  /** @type {{ message: string, json: string }[]} */
  const logs = [];
  const { transport: jiraTransport } = fakeJiraTransport({ issue: PIR, fields: PIR_FIELDS, fieldValues: values, search: [] });
  const getTrail = createGetTrail({ graphTransport: fakeTransport().transport, jiraTransport, log: (message, json) => logs.push({ message, json }), newCorrelationId: () => 'rt-test', now: () => NOW });
  const result = /** @type {any} */ (await getTrail({ context: { cloudId: CLOUD_ID, extension: { issue: { id: PIR.id, key: PIR.key } } } }));
  assert.equal(result.state, 'OK');
  assert.equal(field(result, 'rootCause').value, `Person ${SECRET} was paged at 03:12.`); // shown in the panel
  assert.ok(!JSON.stringify(logs).includes(SECRET), 'raw field value never logged');
  assert.ok(!JSON.stringify(result.warnings).includes(SECRET), 'raw field value never in warnings');
});

// --- presentation wording ------------------------------------------------------------------

test('completeness presentation: state/health UI covers backend states and never claims remediation', () => {
  for (const state of ['DOCUMENTED', 'EMPTY', 'NOT_CONFIGURED', 'INACCESSIBLE', 'UNAVAILABLE', 'UNREADABLE']) {
    assert.ok(COMPLETENESS_STATE_UI[state]?.label, state);
    assert.ok(COMPLETENESS_STATE_UI[state]?.appearance, state);
  }
  for (const health of ['COMPLETE', 'NEEDS_ATTENTION', 'UNVERIFIED']) {
    assert.ok(COMPLETENESS_HEALTH_UI[health]?.label, health);
  }
  assert.equal(completenessFieldView({ key: 'x', label: 'X', state: 'UNREADABLE' }).valueText, 'Value could not be interpreted');
  assert.equal(completenessFieldView({ key: 'x', label: 'X', state: 'SOMETHING_NEW' }).statusLabel, 'Unknown');
  assert.match(COMPLETENESS_CAVEAT, /does not show that the incident cause was remediated/);
  // No remediation claim in any state/health copy; the caveat states the opposite.
  const uiCopy = JSON.stringify(COMPLETENESS_STATE_UI) + JSON.stringify(COMPLETENESS_HEALTH_UI);
  assert.doesNotMatch(uiCopy, /\b(fixed|remediated|resolved the incident|verified fix)\b/i);
  assert.match(COMPLETENESS_CAVEAT, /does not show/);
  assert.equal(DEFAULT_COMPLETENESS_CONFIG.fields.length, 3);
  assert.equal(PRIMARY_FIELD.name, 'Primary incident');
  assert.equal(DEFAULT_DISCOVERY_CONFIG.primaryIncidentFieldNames[0], 'Primary incident');
});
