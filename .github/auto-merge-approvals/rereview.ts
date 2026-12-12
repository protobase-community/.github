// Which of CodeRabbit's change requests a comment asking it for a new review dismisses. CodeRabbit keeps an earlier
// change request standing after a later review finds only minor issues, so asking it again starts from a clean slate:
// its next review requests changes again for any finding that still blocks. Pure: the caller fetches what it reads.
import { reviewBot, type Review } from './decision'

export const rereviewCommands = ['@coderabbitai review', '@coderabbitai full review']

// user is null for a deleted account.
export type Comment = { body: string; created_at: string; html_url: string; user: { login: string } | null }
export type ReviewWithId = Review & { id: number }

export const asksRereview = (comment: Comment) => comment.user !== null && rereviewCommands.includes(comment.body.trim())

// Only write access counts, as GitHub's collaborator permission reports it (maintain reads as write): anyone else could
// otherwise lift a change request by posting the command.
export const trusted = (permission: string) => permission === 'admin' || permission === 'write'

// CodeRabbit's change requests from before the comment. One it submitted after the comment answers the comment itself.
export const changeRequestsToDismiss = (comment: Comment, reviews: ReviewWithId[]) =>
  reviews
    .filter((review) => review.user?.login === reviewBot && review.state === 'CHANGES_REQUESTED')
    .filter((review) => Date.parse(review.submitted_at) < Date.parse(comment.created_at))
    .map((review) => review.id)

export const dismissalMessage = (comment: Comment) =>
  `Dismissed as ${comment.user?.login} asked CodeRabbit for a new review in ${comment.html_url}; that review decides afresh.`
