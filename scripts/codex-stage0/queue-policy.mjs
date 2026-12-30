// The Windows agent supplies a trusted local binding and fresh
// observations. A browser request must never supply either of these objects.
import { win32 as path } from 'node:path';

const review = reason => ({ action: 'review', reason });
const present = value => typeof value === 'string' && value.trim().length > 0;
const same = (left, right) => present(left) && left === right;

export function matchesUserConfig(binding, files) {
  if (same(binding.userHash,files.userHash) || same(binding.userAccessHash,files.userAccessHash)) return true;
  if (binding.trustAreas?.length && (same(binding.userGroupInvariantHash,files.userGroupInvariantHash) ||
      same(binding.userGroupAccessHash,files.userGroupAccessHash)) &&
      Array.isArray(binding.trustedGroups) && Array.isArray(files.trustedGroups) &&
      files.trustedGroups.length>binding.trustedGroups.length &&
      binding.trustedGroups.every(entry=>files.trustedGroups.includes(entry))) return true;
  return [binding.userHash,files.userHash,binding.userPipeInvariantHash]
    .every(value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)) &&
    same(binding.userPipeInvariantHash,files.userPipeInvariantHash);
}

// Both filesystem checks must resolve the actual task directory first.
// The pilot uses a plain UNC path to a directory below the NAS share.
function sameDirectory(left, right) {
  if (!present(left) || !present(right) || left.toLowerCase() !== right.toLowerCase()) return false;
  const root = path.parse(left).root;
  return root.startsWith('\\\\') && !root.startsWith('\\\\?\\') &&
    !root.startsWith('\\\\.\\') && root.length < left.length && path.normalize(left) === left;
}

function approvedRights(binding, snapshot) {
  if (!snapshot || snapshot.profile !== 'wo_stage0' || snapshot.approval !== 'never' ||
      snapshot.network !== 'restricted' || !sameDirectory(binding.root, snapshot.cwd) ||
      snapshot.restrictedReads !== true) return false;
  const writes = snapshot.writes;
  return Array.isArray(writes) && writes.length === 1 && sameDirectory(binding.root, writes[0]);
}

/** Decide before handing a new local request to the native Codex queue.
 * The caller persists review decisions until a new full check succeeds.
 * An uncertain prior submission must be reconciled, even after a restart.
 */
export function checkLocalPolicy(binding, observation, request) {
  if (request?.state !== 'unsent') return { action: 'reconcile' };
  if (!binding || binding.mode !== 'pilot' || binding.toolsVerified !== true ||
      binding.reviewRequired !== false) return review('verification');
  if (!same(binding.threadId, request.threadId) || !same(binding.taskId, request.taskId) ||
      !same(binding.deviceId, request.deviceId)) return review('binding');
  if (!observation) return review('missing');
  if (observation.codex === 'offline') return { action: 'wait', reason: 'codex' };
  if (observation.codex !== 'ready' || observation.archived !== false ||
      !same(binding.threadId, observation.threadId) ||
      !sameDirectory(binding.root, observation.root)) return review('thread');
  if (!same(binding.cliVersion, observation.cliVersion) ||
      !same(binding.desktopVersion, observation.desktopVersion)) return review('version');
  if (!same(binding.projectHash, observation.projectHash) ||
      !matchesUserConfig(binding, observation) ||
      observation.effectiveConfigMatches !== true) return review('configuration');
  if (!approvedRights(binding, observation.lastSettings) ||
      !approvedRights(binding, observation.lastTurn) ||
      observation.driftSinceVerification !== false) return review('permissions');

  if (observation.windows === 'offline') return { action: 'wait', reason: 'storage' };
  if (observation.windows !== 'clean') return review('filesystem');
  return { action: 'checkServer' };
}

export function decideQueueAction(binding, observation, request) {
  const local = checkLocalPolicy(binding, observation, request);
  if (local.action !== 'checkServer' && local.reason !== 'storage') return local;
  if (!['clean', 'offline'].includes(observation.server)) return review('filesystem');
  if (observation.server === 'offline' || local.reason === 'storage') return { action: 'wait', reason: 'storage' };
  return { action: 'enqueue', threadId: binding.threadId };
}
