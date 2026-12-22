// M1.3 corrective-action classification configuration tests, over SYNTHETIC Jira/Graph fixtures.
// They prove RemedyTrail's handling logic, not live behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient } from '../src/backend/graph.js';
import { createJiraClient } from '../src/backend/jira.js';
import { createGetTrail } from '../src/backend/get-trail.js';
import { buildTrail } from '../src/backend/trail.js';
import { DEFAULT_CLASSIFIER_CONFIG, isCorrectiveAction } from '../src/backend/classify.js';
import {
  CLASSIFIER_CONFIG_STATE, CLASSIFIER_FALLBACK, MAX_ACTION_ISSUE_TYPES, MAX_ISSUE_TYPE_NAME,
  loadClassifierConfig, resolveClassifierConfig,
} from '../src/backend/classifier-config.js';
import {
  CLASSIFIER_FALLBACK_TEXT, CLASSIFIER_SOURCE_LABEL, classifierInfo, unclassifiedReason,
} from '../src/frontend/present.js';
import { foundText } from '../src/frontend/present.js';
import { CLOUD_ID, ari, fakeTransport } from './fixtures/synthetic-graph.js';
import { FULL, INCIDENT, PIR, fakeJiraTransport } from './fixtures/synthetic-jira.js';

const NOW = new Date('2026-12-18T10:00:00Z');
const DEFAULTS = [...DEFAULT_CLASSIFIER_CONFIG.actionIssueTypes];

/** @param {{ jira?: Parameters<typeof fakeJiraTransport>[0], graph?: Parameters<typeof fakeTransport>[0] }} [opts] */
async function run(opts = {}, trailInput = {}) {
  const j = fakeJiraTransport(opts.jira);
  const g = fakeTransport(opts.graph);
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(g.transport) };
  const t = /** @type {any} */ (await buildTrail(clients, { cloudId: CLOUD_ID, issueId: '1000', now: NOW, ...trailInput }));
  return { t, jiraCalls: j.calls, graphCalls: g.calls };
}
const keysOf = (/** @type {any[]} */ rows) => rows.map((r) => r.key).sort();
const all = (/** @type {any} */ t) => [...t.actions, ...t.related];

/** A generic subtask (work type "Subtask", not in the defaults) under FIXTURE-0. */
function issueWithSubtask(typeName) {
  const sub = {
    id: '3001', key: 'FIXTURE-31',
    fields: {
      summary: 'Generic subtask', issuetype: { name: typeName, subtask: true }, status: { name: 'To Do', statusCategory: { key: 'new' } },
      assignee: null, duedate: null, created: '2026-12-01T09:00:00.000+0000', resolutiondate: null, parent: { id: '1000', key: 'FIXTURE-0' },
    },
  };
  const issue = {
    ...INCIDENT,
    fields: {
      ...INCIDENT.fields, issuelinks: [],
      subtasks: [{ id: sub.id, key: sub.key, fields: { summary: sub.fields.summary, issuetype: sub.fields.issuetype, status: sub.fields.status } }],
    },
  };
  return { issue, sub };
}

// --- 1. Default corrective-action classification -------------------------------------------

test('1. defaults: documented work types are active when no configuration is supplied', async () => {
  assert.deepEqual(DEFAULTS, ['Priority action', 'Improvement action', 'Corrective action']);
  const { t } = await run();
  assert.deepEqual(t.classifier, {
    source: 'DEFAULT', state: 'DEFAULT', actionIssueTypes: DEFAULTS, defaults: DEFAULTS, fallbackReason: null, warnings: [],
  });
  assert.deepEqual(keysOf(t.actions), ['FIXTURE-1', 'FIXTURE-2', 'FIXTURE-3', 'FIXTURE-4']);
  assert.deepEqual(keysOf(t.related), ['FIXTURE-9']); // Bug: unclassified related work, never counted
  // isCorrectiveAction is robust to case, whitespace and Jira's "[System]" display marker.
  for (const name of ['Priority action', '  priority   ACTION ', '[System] Priority action', '[system] corrective action']) {
    assert.equal(isCorrectiveAction({ issueType: { name } }), true, name);
  }
  for (const name of ['Bug', 'Task', 'Incident', '[System] Post-incident review', '', null]) {
    assert.equal(isCorrectiveAction({ issueType: { name } }), false, String(name));
  }
  // A missing/odd config passed directly to the predicate falls back to defaults, never throws.
  assert.equal(isCorrectiveAction({ issueType: { name: 'Bug' } }, /** @type {any} */ ({ actionIssueTypes: 'Bug' })), false);
  assert.equal(isCorrectiveAction({ issueType: { name: 'Corrective action' } }, /** @type {any} */ (null)), true);
});

// --- 2. Custom classification sets ---------------------------------------------------------

test('2. custom set: only the configured work types are counted; everything else stays unclassified', async () => {
  const { t, graphCalls } = await run({}, { config: { actionIssueTypes: ['Bug'] } });
  assert.equal(t.classifier.state, 'CONFIGURED');
  assert.equal(t.classifier.source, 'CONFIGURED');
  assert.deepEqual(t.classifier.actionIssueTypes, ['Bug']);
  assert.deepEqual(keysOf(t.actions), ['FIXTURE-9']);
  assert.deepEqual(keysOf(t.related), ['FIXTURE-1', 'FIXTURE-2', 'FIXTURE-3', 'FIXTURE-4']);
  assert.equal(t.overview.actionCount, 1);
  // M1.5: development evidence is checked for every related item, corrective actions first.
  // Being checked does not make an unclassified item a candidate.
  assert.equal(graphCalls[0].vars.id, ari(2001));
  assert.deepEqual(graphCalls.map((c) => c.vars.id).sort(), [ari(1001), ari(1002), ari(1003), ari(1004), ari(2001)]);
  assert.ok(t.related.every((/** @type {any} */ r) => r.evidence.state === 'LOADED' && !('followThrough' in r)));
});

test('2b. configured matching ignores case, surrounding whitespace and a leading [System] marker', async () => {
  const { t } = await run({}, { config: { actionIssueTypes: ['  bug  ', '[System] TASK'] } });
  assert.deepEqual(t.classifier.actionIssueTypes, ['bug', '[System] TASK']); // trimmed display names kept as configured
  assert.deepEqual(keysOf(t.actions), ['FIXTURE-9']);
});

// --- 3 & 4. Subtasks: never automatic; only when deliberately configured -------------------

test('3. subtasks excluded by default: a generic "Subtask" work type is not a corrective action', async () => {
  const { issue, sub } = issueWithSubtask('Subtask');
  const { t } = await run({ jira: { issue, search: [sub] } });
  assert.equal(t.classifier.state, 'DEFAULT');
  assert.deepEqual(t.actions, []);
  assert.deepEqual(keysOf(t.related), ['FIXTURE-31']);
  const row = t.related[0];
  assert.deepEqual(row.relations, [{ kind: 'SUBTASK', label: 'Subtask', linkType: null, direction: null }]);
  assert.equal(unclassifiedReason(row, t.classifier), 'Not counted: work type "Subtask" is not in the active list.');
});

test('3b. a subtask whose work type IS in the active list is counted by work type, not by being a subtask', async () => {
  // FIXTURE-3 is a subtask of work type "Corrective action" (a default) -> counted, as before M1.3.
  const { t } = await run();
  assert.ok(t.actions.some((/** @type {any} */ a) => a.key === 'FIXTURE-3'));
  assert.deepEqual(t.actions.find((/** @type {any} */ a) => a.key === 'FIXTURE-3').relations.map((/** @type {any} */ r) => r.kind), ['SUBTASK']);
});

test('4. explicit inclusion: a subtask type counts only when deliberately configured', async () => {
  const { issue, sub } = issueWithSubtask('Subtask');
  const { t } = await run({ jira: { issue, search: [sub] } }, { config: { actionIssueTypes: ['Subtask'] } });
  assert.equal(t.classifier.state, 'CONFIGURED');
  assert.deepEqual(keysOf(t.actions), ['FIXTURE-31']);
  assert.deepEqual(t.related, []);
  assert.equal(t.overview.actionCount, 1);
  // A subtask of another work type is not counted just because it is a subtask.
  const other = issueWithSubtask('Task');
  const r2 = await run({ jira: { issue: other.issue, search: [other.sub] } }, { config: { actionIssueTypes: ['Subtask'] } });
  assert.deepEqual(r2.t.actions, []);
  assert.deepEqual(keysOf(r2.t.related), ['FIXTURE-31']);
});

// --- 5. Unknown and invalid configuration --------------------------------------------------

test('5. resolveClassifierConfig: absent -> DEFAULT; invalid -> FALLBACK to documented defaults', () => {
  for (const raw of [null, undefined]) {
    const r = resolveClassifierConfig(raw);
    assert.deepEqual(r, { state: 'DEFAULT', actionIssueTypes: DEFAULTS, defaults: DEFAULTS, fallbackReason: null, warnings: [] });
  }
  for (const raw of [{}, { actionIssueTypes: 'Task' }, { actionIssueTypes: [] }, [], 'Task', 42, true, { actionIssueTypes: ['', '   ', 42, null] }, { actionIssueTypes: [null] }]) {
    const r = resolveClassifierConfig(raw);
    assert.equal(r.state, 'FALLBACK', JSON.stringify(raw));
    assert.equal(r.fallbackReason, CLASSIFIER_FALLBACK.INVALID_CONFIG, JSON.stringify(raw));
    assert.deepEqual(r.actionIssueTypes, DEFAULTS, JSON.stringify(raw));
    assert.deepEqual(r.defaults, DEFAULTS);
  }
  // Nothing from an invalid configuration is echoed back in warnings.
  const bad = resolveClassifierConfig({ actionIssueTypes: ['<secret-bad-entry>', 42] });
  assert.ok(!JSON.stringify(bad.warnings).includes('<secret-bad-entry>'));
});

test('5b. partially invalid configuration: valid entries are used, invalid/duplicate entries are reported safely', () => {
  const r = resolveClassifierConfig({ actionIssueTypes: ['Task', '', 42, ' task ', '  TASK ', 'Corrective   action', 'x'.repeat(MAX_ISSUE_TYPE_NAME + 1), 'Corrective action'] });
  assert.equal(r.state, 'CONFIGURED');
  assert.deepEqual(r.actionIssueTypes, ['Task', 'Corrective action']); // deduplicated, first spelling kept, whitespace collapsed
  assert.equal(r.fallbackReason, null);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^3 configured work-type entries were ignored because they are not a valid work-type name\.$/);

  const many = Array.from({ length: MAX_ACTION_ISSUE_TYPES + 5 }, (_, i) => `Action type ${i}`);
  const capped = resolveClassifierConfig({ actionIssueTypes: many });
  assert.equal(capped.state, 'CONFIGURED');
  assert.equal(capped.actionIssueTypes.length, MAX_ACTION_ISSUE_TYPES);
  assert.match(capped.warnings.join(' '), /limit of 50 work types was reached/);
});

test('5c. invalid configuration in the trail: defaults stay active and the panel says so, never "configured"', async () => {
  const { t } = await run({}, { config: { actionIssueTypes: [] } });
  assert.equal(t.classifier.state, 'FALLBACK');
  assert.equal(t.classifier.source, 'DEFAULT'); // never misrepresented as configured
  assert.equal(t.classifier.fallbackReason, CLASSIFIER_FALLBACK.INVALID_CONFIG);
  assert.deepEqual(t.classifier.actionIssueTypes, DEFAULTS);
  assert.deepEqual(keysOf(t.actions), ['FIXTURE-1', 'FIXTURE-2', 'FIXTURE-3', 'FIXTURE-4']); // documented defaults still classify
  assert.ok(t.warnings.some((/** @type {string} */ w) => /configuration was not valid; RemedyTrail defaults are active/.test(w)));
  const info = classifierInfo(t.classifier);
  assert.equal(info.state, 'FALLBACK');
  assert.equal(info.sourceLabel, CLASSIFIER_SOURCE_LABEL.FALLBACK);
  assert.equal(info.fallbackNotice, CLASSIFIER_FALLBACK_TEXT.INVALID_CONFIG);
  assert.ok(!/saved|configured list/i.test(info.sourceDescription));
  assert.deepEqual(info.activeTypes, DEFAULTS);
});

test('5d. dropped entries are surfaced as trail warnings while the valid configured entries stay active', async () => {
  const { t } = await run({}, { config: { actionIssueTypes: ['Bug', '', 7] } });
  assert.equal(t.classifier.state, 'CONFIGURED');
  assert.deepEqual(t.classifier.actionIssueTypes, ['Bug']);
  assert.ok(t.classifier.warnings.some((/** @type {string} */ w) => /2 configured work-type entries were ignored/.test(w)));
  assert.ok(t.warnings.some((/** @type {string} */ w) => /2 configured work-type entries were ignored/.test(w)));
  assert.deepEqual(keysOf(t.actions), ['FIXTURE-9']);
});

// --- 6. Duplicate work items ---------------------------------------------------------------

test('6. duplicate links and duplicate search hits never double-count an item', async () => {
  const links = [
    { id: 'd1', type: { id: '2', name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: { id: '2001', key: 'FIXTURE-9', fields: { summary: FULL['2001'].fields.summary, issuetype: { name: 'Bug' }, status: FULL['2001'].fields.status } } },
    { id: 'd2', type: { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { id: '2001', key: 'FIXTURE-9', fields: { summary: FULL['2001'].fields.summary, issuetype: { name: 'Bug' }, status: FULL['2001'].fields.status } } },
  ];
  const issue = { ...INCIDENT, fields: { ...INCIDENT.fields, issuelinks: links, subtasks: [] } };
  const { t } = await run({ jira: { issue, search: [FULL['2001'], FULL['2001']] } }, { config: { actionIssueTypes: ['Bug'] } });
  assert.deepEqual(keysOf(t.actions), ['FIXTURE-9']);
  assert.equal(t.actions.length, 1);
  assert.equal(t.overview.actionCount, 1);
  assert.equal(t.overview.relatedCount, 1);
  assert.equal(new Set(all(t).map((/** @type {any} */ r) => r.id)).size, all(t).length);
});

// --- 7. Discovery provenance preservation --------------------------------------------------

test('7. discovery provenance is preserved when a discovered item becomes a corrective action', async () => {
  const g = fakeTransport();
  const j = fakeJiraTransport({ issue: PIR });
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(g.transport) };
  const t = /** @type {any} */ (await buildTrail(clients, { cloudId: CLOUD_ID, issueId: '5000', now: NOW, config: { actionIssueTypes: ['Bug'] } }));
  // FIXTURE-9 (Bug) is discovered through the linked incident FIXTURE-0 and is now the only action.
  assert.deepEqual(keysOf(t.actions), ['FIXTURE-9']);
  const bug = t.actions[0];
  assert.equal(bug.discovery, 'LINKED_INCIDENT');
  assert.deepEqual(bug.relations, []);
  assert.deepEqual(bug.paths, [[
    { fromId: '5000', fromKey: 'FIXTURE-50', kind: 'LINK', label: 'relates to', linkType: 'Relates', direction: 'OUTWARD' },
    { fromId: '1000', fromKey: 'FIXTURE-0', kind: 'LINK', label: 'relates to', linkType: 'Relates', direction: 'OUTWARD' },
  ]]);
  assert.equal(foundText(bug), 'Via FIXTURE-0: relates to');
  // Former default actions remain listed as unclassified related work, with their provenance intact.
  assert.ok(t.related.some((/** @type {any} */ r) => r.key === 'FIXTURE-3' && r.discovery === 'LINKED_INCIDENT'));
  assert.equal(t.overview.discoveredCount, all(t).filter((r) => r.discovery === 'LINKED_INCIDENT').length);
});

// --- 8. Count consistency ------------------------------------------------------------------

test('8. candidate, open, overdue and related totals stay consistent for default and custom sets', async () => {
  for (const config of [null, { actionIssueTypes: ['Priority action'] }, { actionIssueTypes: ['Bug', 'Improvement action'] }]) {
    const { t } = await run({}, config ? { config } : {});
    const label = JSON.stringify(config);
    assert.equal(t.overview.actionCount, t.actions.length, label);
    assert.equal(t.overview.openCount, t.actions.filter((/** @type {any} */ a) => !a.done).length, label);
    assert.equal(t.overview.overdueCount, t.actions.filter((/** @type {any} */ a) => a.followThrough.classification === 'OVERDUE').length, label);
    assert.equal(t.overview.relatedCount, t.actions.length + t.related.length, label);
    assert.equal(t.overview.directCount + t.overview.discoveredCount, t.overview.relatedCount, label);
    assert.equal(new Set(all(t).map((/** @type {any} */ r) => r.id)).size, all(t).length, label);
    // Every action's work type is in the active list; no related item's work type is.
    const active = t.classifier.actionIssueTypes.map((/** @type {string} */ s) => s.toLowerCase());
    assert.ok(t.actions.every((/** @type {any} */ a) => active.includes(String(a.issueType).toLowerCase())), label);
    assert.ok(t.related.every((/** @type {any} */ r) => !active.includes(String(r.issueType).toLowerCase())), label);
  }
});

// --- 9. Configuration unavailable / inaccessible -------------------------------------------

test('9. configuration provider: absent -> none; value -> passed through; failure -> unavailable, details never leaked', async () => {
  assert.deepEqual(await loadClassifierConfig(null), { raw: null, error: null });
  assert.deepEqual(await loadClassifierConfig(undefined), { raw: null, error: null });
  assert.deepEqual(await loadClassifierConfig(async () => ({ actionIssueTypes: ['Task'] })), { raw: { actionIssueTypes: ['Task'] }, error: null });
  const failed = await loadClassifierConfig(async () => { throw new Error('storage detail: secret-token'); });
  assert.deepEqual(failed, { raw: null, error: { kind: CLASSIFIER_FALLBACK.CONFIGURATION_UNAVAILABLE } });
  assert.ok(!JSON.stringify(failed).includes('secret-token'));

  const r = resolveClassifierConfig(null, { error: { kind: 'CONFIGURATION_UNAVAILABLE' } });
  assert.equal(r.state, 'FALLBACK');
  assert.equal(r.fallbackReason, CLASSIFIER_FALLBACK.CONFIGURATION_UNAVAILABLE);
  assert.deepEqual(r.actionIssueTypes, DEFAULTS);
});

/** Run the resolver body with an injected configuration provider and capture logs. */
async function runResolver(classifierConfigProvider) {
  /** @type {{ message: string, json: string }[]} */
  const logs = [];
  const j = fakeJiraTransport();
  const g = fakeTransport();
  const getTrail = createGetTrail({
    graphTransport: g.transport, jiraTransport: j.transport,
    log: (message, json) => logs.push({ message, json }),
    newCorrelationId: () => 'rt-test', now: () => NOW, classifierConfigProvider,
  });
  const result = /** @type {any} */ (await getTrail({ context: { cloudId: CLOUD_ID, extension: { issue: { id: '1000', key: 'FIXTURE-0' } } } }));
  return { result, logs };
}

test('9b. resolver: default is DEFAULT; valid provider -> CONFIGURED; failing provider -> safe FALLBACK defaults', async () => {
  const none = await runResolver(null);
  assert.equal(none.result.state, 'OK');
  assert.equal(none.result.classifier.state, 'DEFAULT');
  assert.deepEqual(keysOf(none.result.actions), ['FIXTURE-1', 'FIXTURE-2', 'FIXTURE-3', 'FIXTURE-4']);

  const configured = await runResolver(async () => ({ actionIssueTypes: ['Bug'] }));
  assert.equal(configured.result.classifier.state, 'CONFIGURED');
  assert.equal(configured.result.classifier.source, 'CONFIGURED');
  assert.deepEqual(keysOf(configured.result.actions), ['FIXTURE-9']);

  const failing = await runResolver(async () => { throw new Error('provider-secret-detail'); });
  assert.equal(failing.result.state, 'OK');
  assert.equal(failing.result.classifier.state, 'FALLBACK');
  assert.equal(failing.result.classifier.source, 'DEFAULT');
  assert.equal(failing.result.classifier.fallbackReason, CLASSIFIER_FALLBACK.CONFIGURATION_UNAVAILABLE);
  assert.deepEqual(failing.result.classifier.actionIssueTypes, DEFAULTS);
  assert.deepEqual(keysOf(failing.result.actions), ['FIXTURE-1', 'FIXTURE-2', 'FIXTURE-3', 'FIXTURE-4']);
  assert.ok(failing.result.warnings.some((/** @type {string} */ w) => /could not be loaded; RemedyTrail defaults are active/.test(w)));
  assert.ok(!JSON.stringify(failing.logs).includes('provider-secret-detail'), 'provider error detail is not logged');
  assert.ok(!JSON.stringify(failing.result).includes('provider-secret-detail'), 'provider error detail is not in the panel response');
  const info = classifierInfo(failing.result.classifier);
  assert.equal(info.fallbackNotice, CLASSIFIER_FALLBACK_TEXT.CONFIGURATION_UNAVAILABLE);
  assert.equal(info.sourceLabel, 'RemedyTrail defaults (fallback)');

  const invalid = await runResolver(async () => ({ actionIssueTypes: 'not-a-list' }));
  assert.equal(invalid.result.classifier.state, 'FALLBACK');
  assert.equal(invalid.result.classifier.fallbackReason, CLASSIFIER_FALLBACK.INVALID_CONFIG);
});

// --- 10. Existing M1.1.1 and M1.2 behaviour preserved --------------------------------------

test('10. regression: PIR discovery (M1.1.1) and completeness (M1.2) are unchanged by the classification model', async () => {
  const g = fakeTransport();
  const j = fakeJiraTransport({ issue: PIR });
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(g.transport) };
  const t = /** @type {any} */ (await buildTrail(clients, { cloudId: CLOUD_ID, issueId: '5000', now: NOW }));
  assert.equal(t.discovery.applies, true);
  assert.equal(t.discovery.basis, 'LINKED_CANDIDATE');
  assert.equal(t.discovery.incidents[0].key, 'FIXTURE-0');
  assert.equal(t.completeness.applies, true);
  assert.equal(t.completeness.fields.length, 4);
  assert.equal(t.classifier.state, 'DEFAULT');
  assert.deepEqual(keysOf(t.actions), ['FIXTURE-2', 'FIXTURE-3']); // Improvement action + Corrective action subtask
  assert.equal(t.overview.directCount, 3); // FIXTURE-0, FIXTURE-60, FIXTURE-2 — unchanged from M1.1.1
  assert.equal(t.overview.discoveredCount, 2); // FIXTURE-3 (subtask), FIXTURE-9 (relates)
});

// --- Presentation wording ------------------------------------------------------------------

test('presentation: active list, source and fallback wording never misrepresent defaults as saved configuration', () => {
  const def = classifierInfo({ state: 'DEFAULT', actionIssueTypes: DEFAULTS, defaults: DEFAULTS, fallbackReason: null, warnings: [] });
  assert.equal(def.sourceLabel, 'RemedyTrail defaults');
  assert.match(def.sourceDescription, /documented RemedyTrail default/);
  assert.equal(def.fallbackNotice, null);

  const cfg = classifierInfo({ state: 'CONFIGURED', actionIssueTypes: ['Task'], defaults: DEFAULTS, fallbackReason: null, warnings: [] });
  assert.equal(cfg.sourceLabel, 'Configured list');
  assert.match(cfg.sourceDescription, /configured list/);
  assert.deepEqual(cfg.activeTypes, ['Task']);
  assert.equal(cfg.fallbackNotice, null);

  // Legacy shape (no `state`) is treated as defaults, not as configured.
  assert.equal(classifierInfo({ source: 'DEFAULT', actionIssueTypes: DEFAULTS }).state, 'DEFAULT');
  assert.equal(classifierInfo(undefined).state, 'DEFAULT');

  assert.match(def.note, /Subtasks are not counted automatically/);
  assert.match(def.note, /unclassified related work/);
  assert.equal(unclassifiedReason({ issueType: 'Bug' }, { actionIssueTypes: DEFAULTS }), 'Not counted: work type "Bug" is not in the active list.');
  assert.match(unclassifiedReason({ issueType: null }, { actionIssueTypes: DEFAULTS }), /work type is unknown/);
  assert.equal(CLASSIFIER_CONFIG_STATE.FALLBACK, 'FALLBACK');
});
