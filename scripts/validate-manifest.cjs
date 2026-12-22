// Offline manifest validation using the official @forge/manifest package (FULL ruleset).
// `forge lint` (CLI 16.2.0) requires an Atlassian login; this covers the local schema and
// manifest rules without one. It does not replace `forge lint`'s code checks.
const { validate } = require('@forge/manifest');
validate(false).then((r) => {
  const errors = r.errors ?? [];
  for (const e of errors) console.log(`${e.level ?? 'error'}: ${e.message}${e.reference ? ` (${e.reference})` : ''}`);
  console.log(r.success ? 'MANIFEST_VALID' : `MANIFEST_INVALID (${errors.length} issue(s))`);
  process.exit(r.success ? 0 : 1);
}).catch((err) => { console.error(err); process.exit(2); });
