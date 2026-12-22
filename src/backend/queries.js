/**
 * Teamwork Graph GraphQL document used by RemedyTrail (development evidence only).
 *
 * Source of truth: https://developer.atlassian.com/platform/teamwork-graph/curated-queries/
 *   jiraWorkItemDevelopmentArtifacts(id: ID!, first: Int, after: String)
 *   Takes a Jira work item ARI (not an issue key) and returns a Relay connection
 *   (edges { node } + pageInfo { hasNextPage endCursor }); `first` <= 25.
 *
 * Field names come from the documented object-type pages (ExternalPullRequest, ExternalCommit,
 * ExternalBranch, ExternalBuild, ExternalDeployment, ExternalRepository).
 * LIVE (P0.8): the field executes on the development site with minimal inline fragments, but
 * returned no artifacts for the tested work item, so the full field selection below has not yet
 * been observed returning data.
 *
 * Relationship discovery moved to Jira REST in M1: P0.8 showed jiraWorkItemHierarchy's LINKED
 * filter failing on the development site (OperationNotSupported in graphStore/cypherQueryV2),
 * and Jira's own issue links carry the link type and direction that Teamwork Graph omits.
 *
 * Operation names must have the shape <company>_<operation> (community-reported
 * requirement; a missing/short name returns HTTP 200 with a DataFetchingException).
 */

export const OPERATION_PREFIX = 'remedytrail_';

export const ARTIFACTS_OPERATION = `${OPERATION_PREFIX}deliveryEvidence`;

/**
 * Response aliases for fields whose name is shared by artifact types with incompatible types.
 * GraphQL requires same-named fields in sibling fragments to have the same response shape, even on
 * different object types ("FieldsConflict"). Documented types (Teamwork Graph object-type pages):
 *   ExternalBuild.state       String
 *   ExternalDeployment.state  ExternalDeploymentState (enum)
 * 3.6.0 selected both as `state` and every request failed validation (live, development site).
 * classify.groupEvidence maps these aliases back to the internal `state` property.
 */
export const ARTIFACT_ALIASES = Object.freeze({ buildState: 'buildState', deploymentState: 'deploymentState' });

export const ARTIFACTS_QUERY = `query ${ARTIFACTS_OPERATION}($id: ID!, $first: Int, $after: String) {
  jiraWorkItemDevelopmentArtifacts(id: $id, first: $first, after: $after) {
    edges {
      node {
        __typename
        ... on ExternalPullRequest { id displayId title status url lastUpdatedAt containerId }
        ... on ExternalCommit { id displayId message url createdAt containerId }
        ... on ExternalBranch { id name url lastUpdatedAt containerId }
        ... on ExternalBuild { id displayName buildNumber ${ARTIFACT_ALIASES.buildState}: state url lastUpdatedAt }
        ... on ExternalDeployment { id displayName ${ARTIFACT_ALIASES.deploymentState}: state url lastUpdatedAt environment { displayName type } }
        ... on ExternalRepository { id name url }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

/**
 * Build a Jira work item ARI.
 * Format documented at https://developer.atlassian.com/platform/teamwork-graph/understanding-aris/
 *   ari:cloud:jira:{siteId}:issue/{issueId}   (siteId == cloudId)
 * @param {string} cloudId
 * @param {string|number} issueId numeric Jira issue id (not the key)
 */
export function jiraIssueAri(cloudId, issueId) {
  if (!cloudId || !/^[0-9a-f-]{8,}$/i.test(String(cloudId))) {
    throw new Error('A valid cloudId is required to build a work item ARI');
  }
  if (!/^\d+$/.test(String(issueId))) {
    throw new Error('A numeric Jira issue id (not an issue key) is required to build a work item ARI');
  }
  return `ari:cloud:jira:${cloudId}:issue/${issueId}`;
}
