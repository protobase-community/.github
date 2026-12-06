// Whether a pull request with the auto-merge-approvals label may merge now. Pure: the caller fetches what it reads.
import type { ChecksState } from './checks'

export const approvalLabel = 'auto-merge-approvals'
export const holdLabel = 'do-not-merge'
const reviewBot = 'coderabbitai[bot]'
const writeRoles = new Set(['admin', 'maintain', 'write'])

export type PullRequest = {
  number: number
  state: string
  draft: boolean
  // null for a deleted account.
  user: { login: string } | null
  labels: { name: string }[]
  // repo is null for a fork that was deleted.
  head: { sha: string; ref: string; repo: { full_name: string } | null }
  base: { ref: string }
  changed_files: number
}
// previous_filename is set for a rename only.
export type PullFile = { filename: string; previous_filename?: string }
// Listed oldest first, as GitHub lists them. user is null for a deleted account.
export type Review = { user: { login: string } | null; state: string; commit_id: string; submitted_at: string }
export type TimelineEvent = { event: string; created_at?: string; label?: { name: string } }
// A comment on the pull request or on its code. user is null for a deleted account.
export type PostedComment = { user: { login: string } | null; updated_at: string }

export type Decision = {
  repository: string
  pull: PullRequest
  timeline: TimelineEvent[]
  reviews: Review[]
  files: PullFile[]
  // The comments on the pull request and on its code.
  comments: PostedComment[]
  // The author's login and those of speakersSinceBotChangeRequest, with the role_name of GitHub's collaborator
  // permission API.
  roles: Record<string, string>
  // When the follow-up check last found the head clean (follow-up.ts), or null.
  followUpCleanAt: number | null
  checks: ChecksState
  // Whether the review bot's own check on the head finished (reviewBotFinished).
  reviewBotFinished: boolean
}

// Why the pull request is out of the question whatever its reviews and checks say, or null.
export function pullRefusal(pull: PullRequest, repository: string) {
  if (pull.state !== 'open' || pull.draft) return 'it is not an open, ready pull request'
  if (pull.head.repo?.full_name !== repository) return `its head is not in ${repository}`
  const labels = pull.labels.map((label) => label.name)
  if (labels.includes(holdLabel)) return `it has the ${holdLabel} label`
  if (!labels.includes(approvalLabel)) return `it has no ${approvalLabel} label`
  return null
}

export const workflowRefusal = 'it changes a workflow, which waits for a human merge'
const workflowFolder = '.github/workflows/'

// A workflow change could turn off the checks the merge waits for, so it needs a human. Renaming a workflow out of the
// folder or deleting one counts. GitHub lists at most 3,000 files, and a longer list could hide one, so it refuses too.
function workflowChangeRefusal(pull: PullRequest, files: PullFile[]) {
  if (files.length < pull.changed_files) return `GitHub listed only ${files.length} of its ${pull.changed_files} changed files`
  const paths = files.flatMap((file) => [file.filename, file.previous_filename ?? ''])
  return paths.some((path) => path.startsWith(workflowFolder)) ? workflowRefusal : null
}

// When the label was last added, so taking it off and adding it again asks the follow-up check for a new verdict. GitHub
// lists no event when the label's history is gone, and then the follow-up check's verdict does not count.
function labelledAt(timeline: TimelineEvent[]) {
  const added = timeline.filter((item) => item.event === 'labeled' && item.label?.name === approvalLabel)
  return added.length === 0 ? null : Math.max(...added.map((item) => Date.parse(item.created_at ?? '')))
}

const onHead = (reviews: Review[], head: string) => reviews.filter((review) => review.commit_id === head)

// Each reviewer's last verdict on the head. A comment leaves it standing, as it does on GitHub, and dismissing a review
// turns it into DISMISSED, so a later change request or dismissal takes back that reviewer's approval.
function verdicts(reviews: Review[], head: string) {
  const last = new Map<string | undefined, string>()
  for (const review of onHead(reviews, head)) {
    if (review.state === 'APPROVED' || review.state === 'CHANGES_REQUESTED' || review.state === 'DISMISSED')
      last.set(review.user?.login, review.state)
  }
  return [...last]
}

const standingChangeRequests = (reviews: Review[], head: string) =>
  verdicts(reviews, head).filter(([, state]) => state === 'CHANGES_REQUESTED').map(([login]) => login ?? 'a deleted account')

// Who stands by an approval of the head. A deleted account's approval does not count, as nothing tells who gave it.
const approvers = (reviews: Review[], head: string) =>
  verdicts(reviews, head).flatMap(([login, state]) => (login !== undefined && state === 'APPROVED' ? [login] : []))

// Whether the review bot approved the head, before or after the label.
export const botApprovedHead = (reviews: Review[], head: string) =>
  onHead(reviews, head).some((review) => review.user?.login === reviewBot && review.state === 'APPROVED')

// When the review bot first requested changes on the head, or null.
function botChangeRequestAt(reviews: Review[], head: string) {
  const asked = onHead(reviews, head).filter((review) => review.user?.login === reviewBot && review.state === 'CHANGES_REQUESTED')
  return asked.length === 0 ? null : Date.parse(asked[0]!.submitted_at)
}

// Everyone but the review bot who reviewed or commented, or edited a comment, in or after the second of its first
// change request on the head, with undefined for a deleted account. Reviews include those of any head.
export function speakersSinceBotChangeRequest(reviews: Review[], comments: PostedComment[], head: string) {
  const since = botChangeRequestAt(reviews, head)
  if (since === null) return []
  const spoken = [
    ...reviews.map((review) => ({ user: review.user, at: review.submitted_at })),
    ...comments.map((comment) => ({ user: comment.user, at: comment.updated_at })),
  ]
  const logins = spoken.filter((item) => item.user?.login !== reviewBot && Date.parse(item.at) >= since).map((item) => item.user?.login)
  return [...new Set(logins)]
}

// Anyone but the author can comment `@coderabbitai approve` or `resolve`, and the bot then approves without a finished
// review and over its own findings. So its approval counts only with its check on the head finished and, after a change
// request of its own on that head, only when everyone who spoke since has write access; anyone else's word takes
// another approval or that change request dismissed.
function botApprovalCounts(reviews: Review[], comments: PostedComment[], head: string, roles: Record<string, string>, finished: boolean) {
  const outsiders = speakersSinceBotChangeRequest(reviews, comments, head).filter((login) => !writeRoles.has(roles[login ?? ''] ?? ''))
  return { counts: finished && outsiders.length === 0, outsiders: outsiders.map((login) => login ?? 'a deleted account') }
}

// The follow-up check's clean verdict of the head stands in for an approval only on a pull request from a branch of
// this repository by an author with write access, as the author writes everything the check reads. pullRefusal already
// turns away forks; the check itself skips the others, and a comment that says it ran anyway does not count.
function followUpCounts(pull: PullRequest, repository: string, roles: Record<string, string>) {
  return pull.head.repo?.full_name === repository && writeRoles.has(roles[pull.user?.login ?? ''] ?? '')
}

// Why the pull request may not merge as it is now, or null when its head may. An approval of the head counts from any
// account and whenever it came, as the label is the opt-in, only accounts with triage access can add it, and the head is
// what was approved. The follow-up check's verdict must come after the label. Timestamps have whole seconds, and one in
// the same second as the label does not count, as it cannot be shown to have come after it.
export function refusal({ repository, pull, timeline, reviews, files, comments, roles, followUpCleanAt, checks, reviewBotFinished }: Decision) {
  const refused = pullRefusal(pull, repository) ?? workflowChangeRefusal(pull, files)
  if (refused) return refused

  const head = pull.head.sha
  const requesters = standingChangeRequests(reviews, head)
  if (requesters.length > 0) return `changes are requested by ${requesters.join(', ')}`

  const approved = approvers(reviews, head)
  const bot = botApprovalCounts(reviews, comments, head, roles, reviewBotFinished)
  const reviewed = approved.some((login) => login !== reviewBot || bot.counts)
  const labelled = labelledAt(timeline)
  const followedUp =
    followUpCleanAt !== null && labelled !== null && followUpCleanAt > labelled && followUpCounts(pull, repository, roles)
  if (!reviewed && !followedUp) {
    if (approved.includes(reviewBot) && bot.outsiders.length > 0)
      return `${reviewBot} approved ${head.slice(0, 7)} after its own change request on it, and ${bot.outsiders.join(', ')} without write access spoke since, so it needs another approval or that change request dismissed`
    return `no approval of ${head.slice(0, 7)} counts: it has none, or only one from ${reviewBot} with its check on it unfinished`
  }

  if (checks.state === 'red') return `these did not pass: ${checks.names.join(', ')}`
  if (checks.state === 'pending') return `these still run: ${checks.names.join(', ')}`
  return null
}
