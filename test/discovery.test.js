// One-hop PIR discovery tests over SYNTHETIC Jira fixtures (see test/fixtures/synthetic-jira.js).
// They prove RemedyTrail's handling logic, not live behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient } from '../src/backend/graph.js';
import { createJiraClient } from '../src/backend/jira.js';
import { buildTrail } from '../src/backend/trail.js';
import {
  DEFAULT_DISCOVERY_CONFIG, MAX_DISCOVERED_PER_INCIDENT, MAX_INCIDENTS_TO_TRAVERSE, MAX_RELATED_RECORDS,
  canonicalWorkType, findIncidentCandidates, findPrimaryIncidentFieldIds, isIncident, isPir, parsePrimaryIncidentValue,
} from '../src/backend/discovery.js';
import { addDiscovered, collectDirectRelations } from '../src/backend/relations.js';
import { discoveryNotice, foundText } from '../src/frontend/present.js';
import { CLOUD_ID, ari, fakeTransport } from './fixtures/synthetic-graph.js';
import { FULL, INCIDENT, INCIDENT_FROM_PIR, PIR, PRIMARY_FIELD, fakeJiraTransport } from './fixtures/synthetic-jira.js';

const NOW = new Date('2026-12-18T10:00:00Z');

/**
 * @param {Parameters<typeof fakeJiraTransport>[0]} [jiraOpts]
 * @param {Partial<import('../src/backend/discovery.js').DiscoveryConfig>} [discovery]
 */
async function runPir(jiraOpts = {}, discovery = {}) {
  const j = fakeJiraTransport({ issue: PIR, ...jiraOpts });
  const g = fakeTransport();
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(g.transport) };
  const t = /** @type {any} */ (await buildTrail(clients, { cloudId: CLOUD_ID, issueId: '5000', now: NOW, discoveryConfig: { ...DEFAULT_DISCOVERY_CONFIG, ...discovery } }));
  return { t, jiraCalls: j.calls, graphCalls: g.calls };
}
const all = (/** @type {any} */ t) => [...t.actions, ...t.related];
const row = (/** @type {any} */ t, /** @type {string} */ key) => all(t).find((r) => r.key === key);
const keys = (/** @type {any[]} */ rows) => rows.map((r) => r.key).sort();
// The first full GET is the opened issue; later full GETs are incident hops.
const incidentCalls = (/** @type {any[]} */ calls) => calls.filter((c) => c.kind === 'getIssue' && c.fields.includes('issuelinks')).slice(1).map((c) => c.issueId);

test('direct PIR -> incident: actual link type + direction decide eligibility', () => {
  const { eligible, ineligible } = findIncidentCandidates(collectDirectRelations(PIR));
  assert.deepEqual(eligible.map((e) => [e.entry.item.key, e.relation.linkType, e.relation.direction]), [['FIXTURE-0', 'Relates', 'OUTWARD']]);
  // FIXTURE-60 is an Incident, but "is blocked by" (Blocks) is not a configured incident relationship.
  assert.deepEqual(ineligible.map((e) => [e.entry.item.key, e.labels]), [['FIXTURE-60', ['is blocked by']]]);
  // A non-incident work type is never a candidate, whatever the link.
  assert.ok(!eligible.concat(/** @type {any} */ (ineligible)).some((e) => e.entry.item.key === 'FIXTURE-2'));
});

test('one-hop discovery: incident subtasks and configured links are added with provenance; nothing deeper', async () => {
  const { t, jiraCalls, graphCalls } = await runPir();
  // Bounded calls: issue, field lookup, (no field -> no field read), one incident, one search.
  assert.deepEqual(jiraCalls.map((c) => c.kind), ['getIssue', 'fields', 'getIssue', 'search']);
  assert.deepEqual(incidentCalls(jiraCalls), ['1000']);
  assert.equal(t.discovery.applies, true);
  assert.equal(t.discovery.basis, 'LINKED_CANDIDATE');
  assert.equal(t.discovery.primaryField.state, 'NOT_FOUND');
  assert.deepEqual(t.discovery.incidents.map((/** @type {any} */ i) => [i.key, i.state, i.stats]), [
    ['FIXTURE-0', 'EXPLORED', { added: 2, alreadyRelated: 1, skippedByRule: 2, skippedCycle: 2, limited: 0 }],
  ]);

  // Direct: FIXTURE-0, FIXTURE-60, FIXTURE-2. Discovered: FIXTURE-3 (subtask), FIXTURE-9 (relates).
  assert.deepEqual(keys(all(t)), ['FIXTURE-0', 'FIXTURE-2', 'FIXTURE-3', 'FIXTURE-60', 'FIXTURE-9']);
  assert.equal(t.overview.directCount, 3);
  assert.equal(t.overview.discoveredCount, 2);
  // FIXTURE-1 hangs off the incident by "is blocked by" (Blocks): not a configured hop link.
  assert.equal(row(t, 'FIXTURE-1'), undefined);
  // FIXTURE-4 is a child (not a subtask) of the incident: not traversed.
  assert.equal(row(t, 'FIXTURE-4'), undefined);

  // Classification is still by work type: discovered items are NOT automatically actions.
  assert.deepEqual(keys(t.actions), ['FIXTURE-2', 'FIXTURE-3']);
  assert.equal(row(t, 'FIXTURE-9').discovery, 'LINKED_INCIDENT');
  assert.ok(t.related.some((/** @type {any} */ r) => r.key === 'FIXTURE-9'));
  // M1.5: development evidence for every related row found (candidates first); never for anything
  // not found (FIXTURE-1, FIXTURE-4) and never for the opened review itself.
  assert.deepEqual(graphCalls.slice(0, 2).map((c) => c.vars.id).sort(), [ari(1002), ari(1003)]);
  assert.deepEqual(graphCalls.map((c) => c.vars.id).sort(), [ari(1000), ari(1002), ari(1003), ari(2001), ari(6000)]);
  assert.ok(!graphCalls.some((c) => c.vars.id === ari(5000) || c.vars.id === ari(1001) || c.vars.id === ari(1004)));
  // Discovered records receive full details from the single search.
  assert.equal(row(t, 'FIXTURE-3').detailsLoaded, true);
});

test('provenance: every record keeps its source issue and relationship path', async () => {
  const { t } = await runPir();
  const sub = row(t, 'FIXTURE-3');
  assert.deepEqual(sub.relations, []);
  assert.deepEqual(sub.paths, [[
    { fromId: '5000', fromKey: 'FIXTURE-50', kind: 'LINK', label: 'relates to', linkType: 'Relates', direction: 'OUTWARD' },
    { fromId: '1000', fromKey: 'FIXTURE-0', kind: 'SUBTASK', label: 'Subtask', linkType: null, direction: null },
  ]]);
  assert.equal(foundText(sub), 'Via FIXTURE-0: subtask');
  const direct = row(t, 'FIXTURE-60');
  assert.deepEqual(direct.paths, [[{ fromId: '5000', fromKey: 'FIXTURE-50', kind: 'LINK', label: 'is blocked by', linkType: 'Blocks', direction: 'INWARD' }]]);
  assert.equal(foundText(direct), 'is blocked by');
});

test('duplicates: a record that is direct and also reachable via the incident is listed once with both paths', async () => {
  const { t } = await runPir();
  assert.equal(all(t).filter((r) => r.id === '1002').length, 1);
  const dup = row(t, 'FIXTURE-2');
  assert.equal(dup.discovery, 'DIRECT');
  assert.deepEqual(dup.relations.map((/** @type {any} */ r) => r.label), ['relates to']);
  assert.deepEqual(dup.paths.map((/** @type {any[]} */ p) => p.length), [1, 2]);
  assert.equal(foundText(dup), 'relates to · also via FIXTURE-0');
  // Two incident links to the same record (Relates + Problem/Incident) never create two rows.
  assert.equal(new Set(all(t).map((r) => r.id)).size, all(t).length);
});

test('cycles and self-links: the PIR and the incident are never added as their own discoveries', async () => {
  const { t } = await runPir();
  assert.ok(!all(t).some((r) => r.id === '5000'), 'the PIR never lists itself');
  assert.equal(all(t).filter((r) => r.id === '1000').length, 1);
  assert.equal(t.discovery.incidents[0].stats.skippedCycle, 2); // self-link + link back to the PIR
  // A discovered record is never traversed further (one hop only): one incident fetch.
  const { jiraCalls } = await runPir();
  assert.equal(incidentCalls(jiraCalls).length, 1);
});

test('multiple linked incidents: each is explored once, results merged and de-duplicated', async () => {
  const sibling = { id: '6000', key: 'FIXTURE-60', fields: { ...FULL['6000'].fields, issuelinks: [{ type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: { id: '2001', key: 'FIXTURE-9', fields: FULL['2001'].fields } }], subtasks: [{ id: '1003', key: 'FIXTURE-3', fields: FULL['1003'].fields }] } };
  const { t, jiraCalls } = await runPir(
    { issues: { '1000': INCIDENT_FROM_PIR, '6000': sibling } },
    { incidentLinkRules: [{ linkType: 'Relates', direction: 'ANY' }, { linkType: 'Blocks', direction: 'INWARD' }] },
  );
  assert.deepEqual(incidentCalls(jiraCalls), ['1000', '6000']);
  assert.deepEqual(t.discovery.incidents.map((/** @type {any} */ i) => i.key), ['FIXTURE-0', 'FIXTURE-60']);
  const sub = row(t, 'FIXTURE-3');
  assert.deepEqual(sub.paths.map((/** @type {any[]} */ p) => p[1].fromKey), ['FIXTURE-0', 'FIXTURE-60']);
  assert.equal(foundText(sub), 'Via FIXTURE-0: subtask; FIXTURE-60: subtask');
  assert.equal(t.discovery.incidents[1].stats.alreadyRelated, 2);
});

test('maximum traversal limits: incidents, records per incident, and total records are capped', async () => {
  // 5 eligible incidents -> only MAX_INCIDENTS_TO_TRAVERSE fetched, the rest reported (not silently dropped).
  const links = [1, 2, 3, 4, 5].map((n) => ({ type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: { id: String(7000 + n), key: `FIXTURE-7${n}`, fields: { issuetype: { name: 'Incident' } } } }));
  const many = { ...PIR, fields: { ...PIR.fields, issuelinks: links } };
  const empty = (/** @type {number} */ n) => ({ id: String(7000 + n), key: `FIXTURE-7${n}`, fields: { issuetype: { name: 'Incident' }, issuelinks: [], subtasks: [] } });
  const { t, jiraCalls } = await runPir({ issue: many, issues: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [String(7000 + n), empty(n)])) });
  assert.equal(incidentCalls(jiraCalls).length, MAX_INCIDENTS_TO_TRAVERSE);
  assert.deepEqual(t.discovery.incidents.map((/** @type {any} */ i) => i.state), ['EXPLORED', 'EXPLORED', 'EXPLORED', 'NOT_EXPLORED_LIMIT', 'NOT_EXPLORED_LIMIT']);
  assert.ok(t.warnings.some((/** @type {string} */ w) => /first 3 linked incidents/.test(w)));
  assert.equal(t.partial.discovery, true);
  // Total Jira calls on a PIR stay bounded: issue + fields + 3 incidents + 1 search.
  assert.equal(jiraCalls.length, 6);

  // Records per incident and in total.
  const subtasks = Array.from({ length: 120 }, (_, i) => ({ id: String(9000 + i), key: `FIXTURE-${9000 + i}`, fields: { issuetype: { name: 'Corrective action', subtask: true } } }));
  const big = { id: '1000', key: 'FIXTURE-0', fields: { subtasks } };
  const related = collectDirectRelations(PIR);
  const viaStep = { fromId: '5000', fromKey: 'FIXTURE-50', relation: /** @type {const} */ ({ kind: 'LINK', label: 'relates to', linkType: 'Relates', direction: 'OUTWARD' }) };
  const stats = addDiscovered(related, { incidentIssue: big, viaStep, rootId: '5000', rules: [], maxPerIncident: MAX_DISCOVERED_PER_INCIDENT, maxTotal: MAX_RELATED_RECORDS });
  assert.equal(stats.added, MAX_DISCOVERED_PER_INCIDENT);
  assert.equal(stats.limited, 120 - MAX_DISCOVERED_PER_INCIDENT);
  const stats2 = addDiscovered(related, { incidentIssue: big, viaStep, rootId: '5000', rules: [], maxPerIncident: 1000, maxTotal: 60 });
  assert.equal(related.size, 60);
  assert.ok(stats2.limited > 0);
});

test('incorrect relationship direction is not accepted, for both incident and hop rules', async () => {
  // PIR "is blocked by" FIXTURE-60 is INWARD; an OUTWARD-only rule must not match it.
  const wrong = findIncidentCandidates(collectDirectRelations(PIR), { ...DEFAULT_DISCOVERY_CONFIG, incidentLinkRules: [{ linkType: 'Blocks', direction: 'OUTWARD' }] });
  assert.deepEqual(wrong.eligible.map((e) => e.entry.item.key), []);
  const right = findIncidentCandidates(collectDirectRelations(PIR), { ...DEFAULT_DISCOVERY_CONFIG, incidentLinkRules: [{ linkType: 'Blocks', direction: 'INWARD' }] });
  assert.deepEqual(right.eligible.map((e) => e.entry.item.key), ['FIXTURE-60']);

  // Incident "is blocked by" FIXTURE-1 (INWARD): hop rule OUTWARD excludes it, INWARD includes it.
  const out = await runPir({}, { hopLinkRules: [{ linkType: 'Blocks', direction: 'OUTWARD' }] });
  assert.equal(row(out.t, 'FIXTURE-1'), undefined);
  const inw = await runPir({}, { hopLinkRules: [{ linkType: 'Blocks', direction: 'INWARD' }] });
  assert.deepEqual(row(inw.t, 'FIXTURE-1').paths[0][1], { fromId: '1000', fromKey: 'FIXTURE-0', kind: 'LINK', label: 'is blocked by', linkType: 'Blocks', direction: 'INWARD' });
});

test('missing permission on the incident: reported as unavailable (not empty); direct work still shown', async () => {
  for (const status of [403, 404]) {
    const { t } = await runPir({ issues: { '1000': { status, body: { errorMessages: ['You do not have permission'] }, requestId: `arq-${status}` } } });
    assert.equal(t.state, 'OK');
    const inc = t.discovery.incidents[0];
    assert.equal(inc.state, 'UNAVAILABLE');
    assert.equal(inc.errorKind, status === 403 ? 'NOT_PERMITTED' : 'NOT_FOUND');
    assert.equal(inc.stats, null);
    assert.equal(t.partial.discovery, true);
    assert.ok(t.warnings.some((/** @type {string} */ w) => /FIXTURE-0 could not be loaded: it may not exist or you may not have permission/.test(w)));
    assert.deepEqual(keys(all(t)), ['FIXTURE-0', 'FIXTURE-2', 'FIXTURE-60']);
    const n = discoveryNotice(t.discovery);
    assert.ok(n?.lines.some((l) => /could not be loaded .* not the same as having no related work/.test(l)));
  }
});

test('partial REST failures: field lookup, rate limits and the details search each degrade honestly', async () => {
  // GET /field fails -> UNAVAILABLE (not EMPTY); the linked candidate is still explored.
  const f = await runPir({ override: (req) => (req.kind === 'fields' ? { status: 500, body: null } : null) });
  assert.equal(f.t.discovery.primaryField.state, 'UNAVAILABLE');
  assert.equal(f.t.discovery.primaryField.errorKind, 'HTTP');
  assert.equal(f.t.discovery.basis, 'LINKED_CANDIDATE');
  assert.ok(f.t.warnings.includes('The Primary incident field could not be read from Jira.'));

  // Rate limited on the first incident -> later incidents are not requested, and are marked unavailable.
  const rl = await runPir(
    { issues: { '1000': { status: 429, body: {} }, '6000': { ...FULL['6000'], fields: { ...FULL['6000'].fields, issuelinks: [], subtasks: [] } } } },
    { incidentLinkRules: [{ linkType: 'Relates', direction: 'ANY' }, { linkType: 'Blocks', direction: 'INWARD' }] },
  );
  assert.deepEqual(incidentCalls(rl.jiraCalls), ['1000']);
  assert.deepEqual(rl.t.discovery.incidents.map((/** @type {any} */ i) => [i.state, i.errorKind]), [['UNAVAILABLE', 'RATE_LIMITED'], ['UNAVAILABLE', 'RATE_LIMITED']]);

  // Details search fails after discovery -> discovered records kept with unknown owner/due, flagged partial.
  const s = await runPir({ search: () => ({ status: 503, body: null }) });
  assert.equal(row(s.t, 'FIXTURE-3').detailsLoaded, false);
  assert.equal(row(s.t, 'FIXTURE-3').owner, null);
  assert.equal(s.t.partial.details, true);
});

test('Primary incident field: authoritative when populated; empty or unreadable values fall back to a cautious candidate', async () => {
  // Populated with a key for an incident the PIR does not link to: fetched by key, added via FIELD.
  const p = await runPir({ fields: [PRIMARY_FIELD], primaryIncidentValue: [{ key: 'FIXTURE-0' }], issue: { ...PIR, fields: { ...PIR.fields, issuelinks: [] } } });
  assert.equal(p.t.discovery.primaryField.state, 'PRESENT');
  assert.equal(p.t.discovery.basis, 'PRIMARY_INCIDENT_FIELD');
  assert.deepEqual(incidentCalls(p.jiraCalls), ['FIXTURE-0']);
  assert.deepEqual(row(p.t, 'FIXTURE-0').relations, [{ kind: 'FIELD', label: 'Primary incident', linkType: null, direction: null }]);
  assert.equal(row(p.t, 'FIXTURE-3').paths[0][0].kind, 'FIELD');
  const pn = discoveryNotice(p.t.discovery);
  assert.equal(pn?.title, 'Primary incident');
  assert.ok(!JSON.stringify(pn).includes('candidate'));

  // Populated field wins over link candidates: the field's incident only.
  const both = await runPir({ fields: [PRIMARY_FIELD], primaryIncidentValue: { id: '6000', key: 'FIXTURE-60' } });
  assert.deepEqual(incidentCalls(both.jiraCalls), ['6000']);
  assert.deepEqual(both.t.discovery.ineligibleIncidentLinks, []);

  // Empty field + eligible link -> candidate notice that names the field state.
  const e = await runPir({ fields: [PRIMARY_FIELD], primaryIncidentValue: null });
  assert.equal(e.t.discovery.primaryField.state, 'EMPTY');
  const en = discoveryNotice(e.t.discovery);
  assert.equal(en?.title, 'Candidate incident, not confirmed as primary');
  assert.match(en?.lines[0] ?? '', /^The Primary incident field on this review is empty\. RemedyTrail found FIXTURE-0 \("relates to"\) linked as an incident .* candidate, not as the authoritative primary incident\.$/);

  // Unreadable value is never treated as empty.
  const u = await runPir({ fields: [PRIMARY_FIELD], primaryIncidentValue: { weird: true } });
  assert.equal(u.t.discovery.primaryField.state, 'UNREADABLE');
  assert.equal(u.t.discovery.basis, 'LINKED_CANDIDATE');
});

test('field value parsing and field lookup accept only unambiguous shapes', () => {
  assert.deepEqual(parsePrimaryIncidentValue(null), { state: 'EMPTY', refs: [] });
  assert.deepEqual(parsePrimaryIncidentValue([]), { state: 'EMPTY', refs: [] });
  assert.deepEqual(parsePrimaryIncidentValue('FIXTURE-0'), { state: 'PRESENT', refs: [{ id: null, key: 'FIXTURE-0' }] });
  assert.deepEqual(parsePrimaryIncidentValue([{ id: '1000', key: 'FIXTURE-0' }]), { state: 'PRESENT', refs: [{ id: '1000', key: 'FIXTURE-0' }] });
  assert.equal(parsePrimaryIncidentValue('not a key; DROP').state, 'UNREADABLE');
  assert.equal(parsePrimaryIncidentValue({ id: '../1' }).state, 'UNREADABLE');
  assert.equal(parsePrimaryIncidentValue(42).state, 'UNREADABLE');
  assert.deepEqual(findPrimaryIncidentFieldIds([{ id: 'summary', name: 'Primary incident' }, PRIMARY_FIELD, { id: 'customfield_1', name: 'Team' }], ['primary incident']), ['customfield_10050']);
});

test('not a PIR: no discovery calls, behaviour unchanged, with a hint when an incident is linked', async () => {
  const j = fakeJiraTransport();
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(fakeTransport().transport) };
  const t = /** @type {any} */ (await buildTrail(clients, { cloudId: CLOUD_ID, issueId: '1000', now: NOW }));
  assert.deepEqual(j.calls.map((c) => c.kind), ['getIssue', 'search']);
  assert.equal(t.discovery.applies, false);
  assert.equal(t.overview.discoveredCount, 0);
  assert.equal(discoveryNotice(t.discovery), null); // INCIDENT links to no incident-type item

  const task = { ...PIR, fields: { ...PIR.fields, issuetype: { name: 'Task' } } };
  const r = await runPir({ issue: task });
  assert.deepEqual(r.jiraCalls.map((c) => c.kind), ['getIssue', 'search']);
  assert.match(discoveryNotice(r.t.discovery)?.lines[0] ?? '', /only from these work types: Post-incident review/);
  assert.equal(INCIDENT.key, 'FIXTURE-0');
});

test('PIR with only an ineligible incident link: explains why, explores nothing, invents nothing', async () => {
  const onlyBlocked = { ...PIR, fields: { ...PIR.fields, issuelinks: [PIR.fields.issuelinks[1]] } };
  const { t, jiraCalls } = await runPir({ issue: onlyBlocked });
  assert.deepEqual(incidentCalls(jiraCalls), []);
  assert.equal(t.discovery.basis, null);
  const n = discoveryNotice(t.discovery);
  assert.equal(n?.title, 'No linked incident explored');
  assert.ok(n?.lines.some((l) => /FIXTURE-60 is linked by "is blocked by", which is not a configured incident relationship \(Problem\/Incident \(inward\), Relates\)/.test(l)));
});

test('read-only: discovery issues only GET issue, GET field and the JQL search', async () => {
  const { jiraCalls } = await runPir({ fields: [PRIMARY_FIELD], primaryIncidentValue: null });
  assert.ok(jiraCalls.every((c) => ['getIssue', 'fields', 'search'].includes(c.kind)));
  assert.ok(jiraCalls.filter((c) => c.kind === 'getIssue').every((c) => !c.fields.includes('description')));
});

// --- Work-type normalisation (M1.1.1): Jira shows system work types as "[System] Post-incident review".

test('canonicalWorkType: trims, strips a leading [System] marker, collapses whitespace, lowercases', () => {
  assert.equal(canonicalWorkType('[System] Post-incident review'), 'post-incident review');
  assert.equal(canonicalWorkType('  [System]   Post-incident   review  '), 'post-incident review');
  assert.equal(canonicalWorkType('[system] POST-INCIDENT REVIEW'), 'post-incident review');
  assert.equal(canonicalWorkType('Post-incident review'), 'post-incident review');
  assert.equal(canonicalWorkType('  Post incident review\t'), 'post incident review');
  assert.equal(canonicalWorkType('PIR'), 'pir');
  // The marker is only stripped when leading: a name that merely contains "[System]" is unchanged.
  assert.equal(canonicalWorkType('Task [System]'), 'task [system]');
  assert.equal(canonicalWorkType('Task'), 'task');
});

test('canonicalWorkType: missing or malformed names become an empty string', () => {
  for (const bad of [null, undefined, '', '   ', '[System]', '[System]   ', 42, {}, [], true]) {
    assert.equal(canonicalWorkType(bad), '', JSON.stringify(bad));
  }
});

test('isPir recognises configured PIR work types with Jira [System] prefix, case and whitespace variations', () => {
  for (const name of [
    '[System] Post-incident review',
    '[system] Post-incident review',
    '[System] POST-INCIDENT REVIEW',
    '  [System] Post-incident review  ',
    'Post-incident review',
    'post-incident REVIEW',
    'Post incident review',
    '  Post incident review ',
    'PIR',
    'pir',
    '  Pir  ',
  ]) {
    assert.equal(isPir({ issueType: { name } }), true, name);
  }
});

test('isPir rejects unrelated and malformed work types (no over-broad matching)', () => {
  for (const name of ['Task', '[System] Task', 'Security Incident', 'Incident', 'Bug', 'Post-incident', 'Review', 'PIR review', 'Post-incident reviews']) {
    assert.equal(isPir({ issueType: { name } }), false, name);
  }
  for (const item of [{ issueType: { name: null } }, { issueType: { name: '' } }, { issueType: { name: '   ' } }, { issueType: { name: '[System]' } }, { issueType: {} }, {}, { issueType: null }, null, undefined]) {
    assert.equal(isPir(item), false, JSON.stringify(item));
  }
});

test('incident matching is unchanged: Incident and Security Incident only, no [System] broadening', () => {
  for (const name of ['Incident', 'incident', ' Security Incident ', 'Security Incident']) {
    assert.equal(isIncident({ issueType: { name } }), true, name);
  }
  for (const name of ['Task', 'Post-incident review', '[System] Post-incident review', '[System] Security Incident', 'Incidents']) {
    assert.equal(isIncident({ issueType: { name } }), false, name);
  }
});

test('[System] Post-incident review runs one-hop discovery and keeps the original name for display', async () => {
  const systemPir = { ...PIR, fields: { ...PIR.fields, issuetype: { name: '[System] Post-incident review' } } };
  const { t, jiraCalls } = await runPir({ issue: systemPir });
  assert.equal(t.incident.issueType, '[System] Post-incident review'); // displayed as Jira reports it
  assert.equal(t.discovery.applies, true);
  assert.equal(t.discovery.basis, 'LINKED_CANDIDATE');
  assert.deepEqual(incidentCalls(jiraCalls), ['1000']);
  assert.deepEqual(t.discovery.incidents.map((/** @type {any} */ i) => [i.key, i.state]), [['FIXTURE-0', 'EXPLORED']]);
  assert.deepEqual(keys(all(t)), ['FIXTURE-0', 'FIXTURE-2', 'FIXTURE-3', 'FIXTURE-60', 'FIXTURE-9']);
  assert.equal(t.overview.discoveredCount, 2);
});
