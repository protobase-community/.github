// Whether a pull request with the auto-merge-approvals label may merge now. Pure: the caller fetches what it reads.
import type { ChecksState } from './checks'

export const approvalLabel = 'auto-merge-approvals'
export const holdLabel = 'do-not-merge'
export const reviewBot = 'coderabbitai[bot]'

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

export type Decision = {
  repository: string
  pull: PullRequest
  reviews: Review[]
  files: PullFile[]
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

// Why the pull request may not merge as it is now, or null when its head may. An approval of the head counts from any
// account and whenever it came, as the label is the opt-in, only accounts with triage access can add it, and the head is
// what was approved.
export function refusal({ repository, pull, reviews, files, checks, reviewBotFinished }: Decision) {
  const refused = pullRefusal(pull, repository) ?? workflowChangeRefusal(pull, files)
  if (refused) return refused

  const head = pull.head.sha
  const requesters = standingChangeRequests(reviews, head)
  if (requesters.length > 0) return `changes are requested by ${requesters.join(', ')}`

  const approved = approvers(reviews, head)
  // A comment `@coderabbitai approve` makes the bot approve without a finished review, so its approval counts only with
  // its check on the head finished. An approval after its own change request on the head counts: it takes back that
  // change request, and only organization members can talk to the bot.
  const reviewed = approved.some((login) => login !== reviewBot || reviewBotFinished)
  if (!reviewed) {
    return `no approval of ${head.slice(0, 7)} counts: it has none, or only one from ${reviewBot} with its check on it unfinished`
  }

  if (checks.state === 'red') return `these did not pass: ${checks.names.join(', ')}`
  if (checks.state === 'pending') return `these still run: ${checks.names.join(', ')}`
  return null
}
