// Tries once to merge the pull requests a workflow event is about and never waits: a check still running leaves the
// merge to the event of the one that finishes last. A comment asking CodeRabbit for a new review instead dismisses its
// change requests (rereview.ts). The shared auto-merge-approvals workflow runs it through action.yml.
//
//   GITHUB_REPOSITORY=owner/name GITHUB_EVENT_NAME=status GITHUB_EVENT_PATH=event.json GITHUB_RUN_ID=1 GITHUB_TOKEN=... \
//   DEFAULT_BRANCH=main DISPATCH_AFTER_MERGE='release.yml docs.yml' bun .github/auto-merge-approvals/main.ts
import { readFileSync } from 'node:fs'
import { checksState, reviewBotFinished } from './checks'
import { botApprovedHead, pullRefusal, refusal, workflowRefusal } from './decision'
import { gitHub } from './github'
import { land } from './land'
import { asksRereview, changeRequestsToDismiss, dismissalMessage, trusted, type Comment } from './rereview'
import { eventTarget, pullsOfCommit } from './target'
import { noticed, workflowNotice } from './workflow-notice'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

const repository = required('GITHUB_REPOSITORY')
const after = { defaultBranch: required('DEFAULT_BRANCH'), dispatch: (process.env.DISPATCH_AFTER_MERGE ?? '').split(/\s+/).filter((name) => name !== '') }
const github = gitHub(required('GITHUB_TOKEN'), repository)
const eventName = required('GITHUB_EVENT_NAME')
const event = JSON.parse(readFileSync(required('GITHUB_EVENT_PATH'), 'utf8'))

async function pullNumbers() {
  const target = eventTarget(eventName, event)
  if (target.sha === undefined) return [target.number]
  return pullsOfCommit(await github.commitPulls(target.sha), target.sha, repository)
}

async function checksOf(sha: string) {
  const [runs, checkRuns, statuses, ownWorkflowId] = await Promise.all([
    github.workflowRuns(sha),
    github.checkRuns(sha),
    github.statuses(sha),
    github.workflowId(required('GITHUB_RUN_ID')),
  ])
  return { checks: checksState(runs, checkRuns, statuses, ownWorkflowId), checkRuns }
}

// Why the pull request may not merge now, or null. It reads no more of GitHub than the pull request itself needs.
async function whyNot(pull: Awaited<ReturnType<typeof github.pullRequest>>) {
  const refused = pullRefusal(pull, repository)
  if (refused) return refused

  const [reviews, files, head] = await Promise.all([github.reviews(pull.number), github.files(pull.number), checksOf(pull.head.sha)])
  const botFinished = reviewBotFinished(head.checkRuns, botApprovedHead(reviews, pull.head.sha))
  return refusal({ repository, pull, reviews, files, checks: head.checks, reviewBotFinished: botFinished })
}

async function mergeAll() {
  for (const number of await pullNumbers()) {
    const pull = await github.pullRequest(number)
    const reason = await whyNot(pull)
    if (reason) {
      console.log(`Not merging #${number}: ${reason}.`)
      if (reason === workflowRefusal && !noticed(await github.comments(number))) await github.comment(number, workflowNotice)
      continue
    }

    await land(github, pull, after)
  }
}

// The workflow runs this only for a comment on a pull request.
async function dismissForRereview(number: number, comment: Comment) {
  if (!asksRereview(comment)) {
    console.log(`Dismissing nothing on #${number}: the comment is no review command.`)
    return
  }
  const permission = await github.permission(comment.user!.login)
  if (!trusted(permission)) {
    console.log(`Dismissing nothing on #${number}: ${comment.user!.login} has ${permission} access.`)
    return
  }

  const ids = changeRequestsToDismiss(comment, await github.reviews(number))
  for (const id of ids) await github.dismissReview(number, id, dismissalMessage(comment))
  console.log(`Dismissed ${ids.length} change request(s) of CodeRabbit on #${number}.`)
}

if (eventName === 'issue_comment') await dismissForRereview(event.issue.number, event.comment)
else await mergeAll()
