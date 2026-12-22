import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, DynamicTable, EmptyState, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, User, useProductContext, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import {
  ARTIFACT_LABEL, COMPLETENESS_CAVEAT, COPY, COVERAGE_SCOPE_NOTE, FOLLOW_THROUGH_UI, STATUS_APPEARANCE, artifactAppearance, classifierInfo,
  completenessFieldView, completenessHealthView, coverageGaps, coverageLines, coverageSummary, discoveryNotice, errorCopy, evidenceCell,
  flowView, fmtAge, fmtDate, fmtRefreshed, foundText, isQuietAction, issueUrl, remediationHealth, signalChips, unclassifiedReason,
} from './present.js';

const frame = xcss({ borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'radius.medium' });

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

function IssueRef({ siteUrl, itemKey, summary }) {
  const href = issueUrl(siteUrl, itemKey);
  const label = itemKey ?? 'Work item';
  return (
    <Stack space="space.025">
      {href ? <Link href={href}>{label}</Link> : <Text weight="medium">{label}</Text>}
      <Text maxLines={2}>{summary ?? '(no summary)'}</Text>
    </Stack>
  );
}

function StatusLozenge({ status, category }) {
  return <Lozenge appearance={STATUS_APPEARANCE[category] ?? 'default'}>{status ?? 'Unknown'}</Lozenge>;
}

function Owner({ row }) {
  if (!row.detailsLoaded) return <Text color="color.text.subtlest">Unknown</Text>;
  if (!row.owner?.accountId) return <Text color="color.text.subtle">Unassigned</Text>;
  return <User accountId={row.owner.accountId} />;
}

function Due({ row }) {
  if (!row.detailsLoaded) return <Text color="color.text.subtlest">Unknown</Text>;
  return (
    <Stack space="space.025">
      <Text color={row.dueState === 'OVERDUE' ? 'color.text.danger' : undefined}>{fmtDate(row.dueAt)}</Text>
      {row.dueState === 'DUE_TODAY' ? <Lozenge appearance="moved">Due today</Lozenge> : null}
    </Stack>
  );
}

/** @param {{ value: number, label: string, tone?: 'danger'|'success' }} props */
function Metric({ value, label, tone }) {
  const color = tone === 'danger' && value > 0 ? 'color.text.danger' : tone === 'success' && value > 0 ? 'color.text.success' : 'color.text';
  return (
    <Stack space="space.0">
      <Text size="large" weight="bold" color={color}>{String(value)}</Text>
      <Text size="small" color="color.text.subtle">{label}</Text>
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function Header({ trail, siteUrl, onRefresh, refreshing }) {
  const inc = trail.incident;
  const href = issueUrl(siteUrl, inc.key);
  return (
    <Inline spread="space-between" alignBlock="start" space="space.100">
      <Stack space="space.050">
        <Text size="small" weight="semibold" color="color.text.subtle">{COPY.brand} · {COPY.tagline}</Text>
        <Inline space="space.075" alignBlock="center" shouldWrap>
          {href ? <Link href={href}>{inc.key ?? 'Incident'}</Link> : <Text weight="bold">{inc.key ?? 'Incident'}</Text>}
          <Heading size="xsmall" as="h2">{inc.summary ?? '(no summary)'}</Heading>
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <StatusLozenge status={inc.status} category={inc.statusCategory} />
          {inc.issueType ? <Text size="small" color="color.text.subtle">{inc.issueType}</Text> : null}
          <Text size="small" color="color.text.subtlest">Refreshed {fmtRefreshed(trail.generatedAt)}</Text>
        </Inline>
      </Stack>
      <Button spacing="compact" appearance="subtle" onClick={onRefresh} isDisabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh'}</Button>
    </Inline>
  );
}

/** One-line trail: opened work item -> incident explored (reviews only) -> counts. */
function FlowLine({ trail, siteUrl }) {
  const flow = flowView(trail);
  if (!flow) return null;
  return (
    <Inline space="space.075" alignBlock="center" shouldWrap rowSpace="space.050">
      {flow.segments.map((s, i) => (
        <React.Fragment key={`${i}:${s.label}:${s.key ?? ''}`}>
          {i > 0 ? <Text color="color.text.subtlest">→</Text> : null}
          <Text size="small" color="color.text.subtle">{s.label}</Text>
          {s.key ? (() => {
            const href = issueUrl(siteUrl, s.key);
            return href ? <Link href={href}>{s.key}</Link> : <Text size="small" weight="semibold">{s.key}</Text>;
          })() : null}
        </React.Fragment>
      ))}
    </Inline>
  );
}

function Overview({ overview }) {
  const health = remediationHealth(overview);
  return (
    <Box padding="space.150" xcss={frame}>
      <Inline space="space.400" shouldWrap rowSpace="space.150">
        <Stack space="space.0">
          <Lozenge appearance={health.appearance} isBold={health.isBold}>{health.label}</Lozenge>
          <Text size="small" color="color.text.subtle">Remediation health</Text>
        </Stack>
        <Metric value={overview.relatedCount} label="Related work items" />
        {overview.discoveredCount > 0 ? <Metric value={overview.directCount} label="Directly related" /> : null}
        {overview.discoveredCount > 0 ? <Metric value={overview.discoveredCount} label="Via linked incident" /> : null}
        <Metric value={overview.actionCount} label="Action candidates" />
        <Metric value={overview.openCount} label="Open candidates" />
        <Metric value={overview.overdueCount} label="Overdue" tone="danger" />
        <Metric value={overview.withEvidenceCount} label="With delivery evidence" tone="success" />
        {overview.evidenceUnknownCount > 0 ? <Metric value={overview.evidenceUnknownCount} label="Evidence unknown" /> : null}
      </Inline>
    </Box>
  );
}

function ActionsTable({ actions, siteUrl }) {
  const head = {
    cells: [
      { key: 'action', content: 'Candidate' },
      { key: 'owner', content: 'Owner' },
      { key: 'status', content: 'Status' },
      { key: 'due', content: 'Due' },
      { key: 'age', content: 'Age' },
      { key: 'evidence', content: 'Delivery evidence' },
      { key: 'ft', content: 'Follow-through' },
    ],
  };
  const rows = actions.map((a) => {
    const ft = FOLLOW_THROUGH_UI[a.followThrough.classification] ?? FOLLOW_THROUGH_UI.NEEDS_ATTENTION;
    const ev = evidenceCell(a.evidence);
    return {
      key: a.id,
      cells: [
        {
          key: 'action',
          content: (
            <Stack space="space.025">
              <IssueRef siteUrl={siteUrl} itemKey={a.key} summary={a.summary} />
              <Text size="small" color="color.text.subtlest">{[a.issueType, foundText(a)].filter(Boolean).join(' · ')}</Text>
            </Stack>
          ),
        },
        { key: 'owner', content: <Owner row={a} /> },
        { key: 'status', content: <StatusLozenge status={a.status} category={a.statusCategory} /> },
        { key: 'due', content: <Due row={a} /> },
        { key: 'age', content: <Text>{fmtAge(a.ageDays)}</Text> },
        { key: 'evidence', content: <Text color={ev.tone === 'warning' ? 'color.text.warning' : ev.tone === 'subtle' ? 'color.text.subtle' : 'color.text'}>{ev.text}</Text> },
        {
          key: 'ft',
          content: (
            <Stack space="space.050">
              <Lozenge appearance={ft.appearance} isBold={a.followThrough.classification === 'OVERDUE'}>{ft.label}</Lozenge>
              {a.followThrough.reasons.length > 0 ? <Text size="small" color="color.text.subtle">{a.followThrough.reasons.join('; ')}</Text> : null}
            </Stack>
          ),
        },
      ],
    };
  });
  return <DynamicTable label="Corrective-action candidates" head={head} rows={rows} rowsPerPage={10} />;
}

/** One row per evidence category (workflow, attachments, time, development, verification). */
function CoverageList({ coverage }) {
  if (!coverage) return null;
  const gaps = coverageGaps(coverage);
  return (
    <Stack space="space.050">
      {coverageLines(coverage).map((l) => (
        <Inline key={l.key} space="space.075" alignBlock="center" shouldWrap>
          <Text size="small" weight="semibold" color="color.text.subtle">{l.label}</Text>
          <Lozenge appearance={l.appearance}>{l.value}</Lozenge>
          {l.note ? <Text size="small" color="color.text.subtlest">{l.note}</Text> : null}
        </Inline>
      ))}
      {gaps.map((g) => <Text key={g} size="small" color="color.text.warning">{g}</Text>)}
    </Stack>
  );
}

function EvidenceDetail({ action, siteUrl }) {
  const ev = action.evidence;
  const loaded = ev.state === 'LOADED';
  const href = issueUrl(siteUrl, action.key);
  return (
    <Box padding="space.100" xcss={frame}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {href ? <Link href={href}>{action.key ?? 'Work item'}</Link> : <Text weight="medium">{action.key ?? 'Work item'}</Text>}
          <Text maxLines={1}>{action.summary ?? ''}</Text>
        </Inline>
        <CoverageList coverage={action.coverage} />
        <Inline space="space.075" shouldWrap rowSpace="space.050">
          {signalChips(ev.signals, loaded).map((c) => (
            <Lozenge key={c.label} appearance={c.met === true ? 'success' : 'default'}>
              {c.met === null ? `${c.label}: unknown` : c.met ? c.label : `No: ${c.label}`}
            </Lozenge>
          ))}
        </Inline>
        {/* Development unavailable / not checked / none returned is stated by CoverageList above. */}
        {!action.coverage && ev.state === 'ERROR' ? <Text color="color.text.warning">{COPY.evidenceUnavailable}</Text> : null}
        {!action.coverage && ev.state === 'NOT_LOADED' ? <Text color="color.text.subtle">{COPY.evidenceNotLoaded}</Text> : null}
        {!action.coverage && loaded && ev.items.length === 0 ? <Text color="color.text.subtle">{COPY.noEvidence}</Text> : null}
        {loaded && ev.items.length > 0 ? (
          <Stack space="space.050">
            {ev.items.map((i) => (
              <Inline key={`${i.type}:${i.id}`} space="space.075" alignBlock="center" shouldWrap>
                <Text size="small" weight="semibold" color="color.text.subtle">{ARTIFACT_LABEL[i.type] ?? 'Artifact'}</Text>
                {i.url ? <Link href={i.url} openNewTab>{i.title}</Link> : <Text>{i.title}</Text>}
                {i.status ? <Lozenge appearance={artifactAppearance(i.status)}>{i.status}</Lozenge> : null}
                {i.detail ? <Text size="small" color="color.text.subtlest">{i.detail}</Text> : null}
              </Inline>
            ))}
            {ev.hiddenCount > 0 || ev.truncated ? <Text size="small" color="color.text.subtlest">More linked artifacts exist than are shown here.</Text> : null}
          </Stack>
        ) : null}
      </Stack>
    </Box>
  );
}

function RelatedTable({ related, siteUrl, label, classifier }) {
  const head = {
    cells: [
      { key: 'item', content: 'Work item' },
      { key: 'rel', content: 'Found' },
      { key: 'type', content: 'Work type' },
      { key: 'status', content: 'Status' },
      { key: 'evidence', content: 'Evidence' },
      { key: 'why', content: 'Why not counted' },
    ],
  };
  const rows = related.map((r) => ({
    key: r.id,
    cells: [
      { key: 'item', content: <IssueRef siteUrl={siteUrl} itemKey={r.key} summary={r.summary} /> },
      { key: 'rel', content: <Text>{foundText(r)}</Text> },
      { key: 'type', content: <Text>{r.issueType ?? '—'}</Text> },
      { key: 'status', content: <StatusLozenge status={r.status} category={r.statusCategory} /> },
      { key: 'evidence', content: <Text size="small" color="color.text.subtle">{r.coverage ? coverageSummary(r.coverage) : '—'}</Text> },
      { key: 'why', content: <Text size="small" color="color.text.subtle">{unclassifiedReason(r, classifier)}</Text> },
    ],
  }));
  return <DynamicTable label={label} head={head} rows={rows} rowsPerPage={10} />;
}

/** Which work types count as corrective actions, where the list came from, and any fallback. */
function ClassifierInfo({ classifier }) {
  const info = classifierInfo(classifier);
  return (
    <Box padding="space.150" xcss={frame}>
      <Stack space="space.075">
        <Inline space="space.075" alignBlock="center" shouldWrap>
          <Text weight="semibold">Active corrective-action work types</Text>
          <Lozenge appearance={info.state === 'CONFIGURED' ? 'inprogress' : 'default'}>{info.sourceLabel}</Lozenge>
        </Inline>
        <Inline space="space.050" shouldWrap rowSpace="space.050">
          {info.activeTypes.map((t) => <Lozenge key={t}>{t}</Lozenge>)}
        </Inline>
        <Text size="small" color="color.text.subtle">{info.sourceDescription}</Text>
        {info.fallbackNotice ? <Text size="small" color="color.text.warning">{info.fallbackNotice}</Text> : null}
        {info.warnings.map((w) => <Text key={w} size="small" color="color.text.subtle">{w}</Text>)}
        <Text size="small" color="color.text.subtlest">{info.note}</Text>
      </Stack>
    </Box>
  );
}

function DiscoveryNotice({ discovery }) {
  const notice = discoveryNotice(discovery);
  if (!notice) return null;
  return (
    <SectionMessage appearance={notice.appearance} title={notice.title}>
      <Stack space="space.050">
        {notice.lines.map((l) => <Text key={l}>{l}</Text>)}
      </Stack>
    </SectionMessage>
  );
}

/** Compact, read-only checklist of the four PIR fields. PIRs only. */
function CompletenessSection({ completeness }) {
  if (!completeness?.applies) return null;
  const health = completenessHealthView(completeness);
  return (
    <Box padding="space.150" xcss={frame}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Heading size="xsmall" as="h3">POST-INCIDENT REVIEW COMPLETENESS</Heading>
          <Lozenge appearance={health.appearance} isBold={completeness.health !== 'COMPLETE'}>{health.label}</Lozenge>
        </Inline>
        <Text size="small" color="color.text.subtle">{health.explanation}</Text>
        <Stack space="space.075">
          {completeness.fields.map((f) => {
            const v = completenessFieldView(f);
            return (
              <Stack key={f.key} space="space.025">
                <Inline space="space.075" alignBlock="center" shouldWrap>
                  <Text weight="semibold">{v.label}</Text>
                  <Lozenge appearance={v.appearance} isBold={f.state === 'EMPTY'}>{v.statusLabel}</Lozenge>
                  <Text maxLines={2}>{v.valueText}</Text>
                </Inline>
                {v.explanation ? <Text size="small" color="color.text.subtle">{v.explanation}</Text> : null}
              </Stack>
            );
          })}
        </Stack>
        <Text size="small" color="color.text.subtlest">{COMPLETENESS_CAVEAT}</Text>
      </Stack>
    </Box>
  );
}

function Trail({ trail, siteUrl, onRefresh, refreshing }) {
  const { overview, actions, related } = trail;
  const relatedDirect = related.filter((r) => r.discovery !== 'LINKED_INCIDENT');
  const relatedVia = related.filter((r) => r.discovery === 'LINKED_INCIDENT');
  // Quiet = not done and every category was checked and came back empty. Anything unknown, positive
  // or done gets its own evidence box, so an unknown state is never folded into a "none" summary.
  const quietNoEvidence = actions.filter((a) => isQuietAction(a));
  const withEvidenceOrProblem = actions.filter((a) => !quietNoEvidence.includes(a));

  return (
    <Stack space="space.200">
      <Header trail={trail} siteUrl={siteUrl} onRefresh={onRefresh} refreshing={refreshing} />

      <FlowLine trail={trail} siteUrl={siteUrl} />

      {trail.warnings.length > 0 ? (
        <SectionMessage appearance="warning" title={trail.partial.details ? 'Partial results' : 'Some information is incomplete'}>
          <Stack space="space.050">
            {trail.warnings.map((w) => <Text key={w}>{w}</Text>)}
          </Stack>
        </SectionMessage>
      ) : null}

      <DiscoveryNotice discovery={trail.discovery} />

      <CompletenessSection completeness={trail.completeness} />

      {overview.relatedCount === 0 ? (
        <EmptyState header={COPY.noRelatedTitle} description={COPY.noRelatedBody} width="wide" />
      ) : (
        <>
          <Overview overview={overview} />

          <Stack space="space.100">
            <Heading size="xsmall" as="h3">Corrective-action candidates ({actions.length})</Heading>
            <ClassifierInfo classifier={trail.classifier} />
            {actions.length === 0 ? (
              <SectionMessage appearance="information" title={COPY.noActionsTitle}>
                <Text>{COPY.noActionsBody(related.length)}</Text>
              </SectionMessage>
            ) : (
              <ActionsTable actions={actions} siteUrl={siteUrl} />
            )}
          </Stack>

          {actions.length > 0 ? (
            <Stack space="space.100">
              <Heading size="xsmall" as="h3">Evidence breakdown</Heading>
              <Text size="small" color="color.text.subtle">{trail.disclaimer}</Text>
              {withEvidenceOrProblem.map((a) => <EvidenceDetail key={a.id} action={a} siteUrl={siteUrl} />)}
              {quietNoEvidence.length > 0 ? (
                <Text color="color.text.subtle">
                  {COPY.quietNone} ({quietNoEvidence.map((a) => a.key ?? 'work item').join(', ')}). Verification not established.
                </Text>
              ) : null}
              <Text size="small" color="color.text.subtlest">{COVERAGE_SCOPE_NOTE}</Text>
              <Text size="small" color="color.text.subtlest">{COPY.evidenceLabel}</Text>
            </Stack>
          ) : null}

          {related.length > 0 ? (
            <Stack space="space.150">
              <Stack space="space.025">
                <Heading size="xsmall" as="h3">Unclassified related work ({related.length})</Heading>
                <Text size="small" color="color.text.subtle">Work types outside the active corrective-action list above, so not counted as candidates.</Text>
              </Stack>
              {relatedDirect.length > 0 ? (
                <Stack space="space.075">
                  <Text weight="semibold">Directly related ({relatedDirect.length})</Text>
                  <RelatedTable related={relatedDirect} siteUrl={siteUrl} label="Directly related work, unclassified" classifier={trail.classifier} />
                </Stack>
              ) : null}
              {relatedVia.length > 0 ? (
                <Stack space="space.075">
                  <Text weight="semibold">Discovered through linked incident ({relatedVia.length})</Text>
                  <RelatedTable related={relatedVia} siteUrl={siteUrl} label="Work discovered through a linked incident, unclassified" classifier={trail.classifier} />
                </Stack>
              ) : null}
            </Stack>
          ) : null}
        </>
      )}

      <Stack space="space.050">
        <Text size="small" color="color.text.subtlest">{trail.caveat}</Text>
      </Stack>
    </Stack>
  );
}

function ErrorState({ result, onRetry }) {
  const copy = errorCopy(result);
  return (
    <SectionMessage title={copy.title} appearance={copy.appearance}>
      <Stack space="space.100">
        <Text>{copy.body}</Text>
        {result.requestId ? <Text size="small" color="color.text.subtle">Request ID: {result.requestId}</Text> : null}
        <Inline>
          <Button onClick={onRetry}>Try again</Button>
        </Inline>
      </Stack>
    </SectionMessage>
  );
}

function App() {
  const context = useProductContext();
  const siteUrl = context?.siteUrl ?? null;
  const [result, setResult] = useState(/** @type {any} */ (null));
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback((/** @type {boolean} */ keepCurrent) => {
    if (keepCurrent) setRefreshing(true);
    else setResult(null);
    invoke('getTrail')
      .then(setResult)
      // Never turn a failure into an empty "success".
      .catch(() => setResult({ state: 'ERROR', source: null, errorKind: 'UNEXPECTED' }))
      .finally(() => setRefreshing(false));
  }, []);
  useEffect(() => load(false), [load]);

  if (!result) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner label="Loading" size="small" />
        <Text>{COPY.loading}</Text>
      </Inline>
    );
  }
  if (result.state === 'ERROR') return <ErrorState result={result} onRetry={() => load(false)} />;
  return <Trail trail={result} siteUrl={siteUrl} onRefresh={() => load(true)} refreshing={refreshing} />;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
